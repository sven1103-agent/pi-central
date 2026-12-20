# Constraints

Hard limits Pi Central must design around. These were verified against the installed
environment (Pi `1.4.0`, Agent Safehouse `0.12.0`, macOS, `node v26.12.1`), not assumed.

## C1 — macOS Seatbelt does not nest

A process already running inside `sandbox-exec` cannot apply another Seatbelt profile.
`sandbox_init` returns `EPERM` / `Operation not permitted`.

Verified two ways:

```
$ sandbox-exec -p '(version 1)(allow default)' -- /usr/bin/true
sandbox-exec: sandbox_apply: Operation not permitted

$ safehouse -- /usr/bin/true
sandbox-exec: sandbox_apply: Operation not permitted
```

Safehouse's own `55-integrations-optional/electron.sb` states this is a platform
limitation, not a policy gap:

> Re-initializing Seatbelt from inside an existing Seatbelt sandbox is blocked by the OS
> (sandbox_init returns EPERM / "Operation not permitted"). **This is not fixable with
> additional allow rules in this profile.**

### Consequences

- The component that spawns sandboxed sessions **must not itself be sandboxed**.
- Each session must be a **separate `safehouse` invocation**, not a child of another
  sandboxed process.
- An in-process SDK host (a Pi extension that calls `createAgentSession({ cwd })` for
  other directories) **cannot** give those sessions their own profiles. They would
  inherit the host's single profile — unconfined relative to their own workdir.
- "Sandbox per session" and "one orchestrator" are therefore in tension, and the
  orchestrator wins by staying outside the boundary while holding no untrusted state.

### C1a — Aliasing `pi` to a sandbox is a second way to arrive at the same `EPERM`

This constraint is usually met as a spawning problem — "the orchestrator must not be
sandboxed". It is also met **by habit**, one layer up, and that version is harder to
notice because everything looks correct.

A shell alias such as

```
alias pi=~/.config/sandbox-exec/run-sandboxed.sh
```

means that in an interactive terminal `pi` is already inside Seatbelt. So the ordinary
sequence a person tries when exploring Box —

```console
$ box profile create pi --with @box/pi --policy scoped
$ box run pi -- --version
```

— fails before Box starts a workload at all:

```console
strands-box: error: bind the broker socket: Operation not permitted (os error 1)
```

The message names a **socket**, not Seatbelt, which is why it reads as a Box defect or a
profile mistake. It is C1: the box's containment helper cannot be created inside an
existing sandbox, and the broker socket is the first thing it tries to bind.

Two consequences:

- **`command -v pi` does not reveal this.** In a non-interactive shell it reports
  `/opt/homebrew/bin/pi`, the real entry point, because aliases are a shell feature and
  that shell is not the user's. `type -a pi` or an interactive shell shows the alias; a
  script cannot. Any advice about Box on macOS has to say "from a plain terminal" and mean
  it.
- **Box does not go through the alias anyway.** The `@box/pi` pack invokes
  `${{ tool.pi.root }}/cli.js` with node directly (measured: `pack.toml` line 31), and it
  replaces pi's bash tool with one that runs in `$BOX_SHELL_PATH` inside the box. So the
  alias is irrelevant *to Box* and decisive *to the person testing it*.

## C2 — One RPC process owns one working directory

`switch_session` reopens a session with the **session header's** `cwd`, not the
requested one:

```js
// dist/core/agent-session-runtime.js:138
this.apply(await this.createRuntime({ cwd: sessionManager.getCwd(), ... }))
```

`assertSessionCwdExists()` runs first, so the target directory must exist and be
reachable. There is no `switch_session` field for a cwd override.

### Consequences

- Switching working directory means **switching processes**, not reusing one.
- The UI's "session switcher" is a **focus switcher** over already-running RPC clients.
- Creating work in a new directory means spawning a new `safehouse -- pi` process.
- Sessions for different cwds cannot be multiplexed through a single Pi process.

## C3 — Sessions are files plus private stdio; there is no daemon

- Persisted at `~/.pi/agent/sessions/<encoded-cwd>/<timestamp>_<uuid>.jsonl`.
- The encoding replaces `/` and `:` with `-` and wraps in `--`, e.g.
  `--Users-sven1103-git-idea-factory--`.
- The first line is a header: `{"type":"session","version":3,"id":...,"cwd":...}`.
- RPC stdio is **private to each spawned process**. Pi exposes no attach, port, or
  registry.

### Consequences

- Pi Central **is** the registry and the supervisor. That is the product, not an
  afterthought.
- Pi Central cannot "attach" to a `pi` you started by hand in a terminal. A session is
  visible to Pi Central only if Pi Central spawned it, or if Pi Central reads its file
  (read-only history, no live control).
- Session discovery for history uses Pi Central's own parser over
  `~/.pi/agent/sessions/` (ADR-0009). If `SessionManager.listAll()` is ever used instead,
  note that it is a **runtime** function: it loads Pi's agent core into the calling process.

## C4 — Environment is sanitized by default

`safehouse` runs the wrapped command with a **sanitized env allowlist**, not the
inherited environment (`sandbox-exec -f "$policy" -- /usr/bin/env -i ...`). Additional
variables must be opted in:

- `--env-pass NAMES` — pass named host variables through.
- `--env-pass` / `--env FILE` and `--env=FILE` — richer forms.
- `SAFEHOUSE_ENV_PASS` — env form of `--env-pass`.

### Consequences

- Pi Central must decide **explicitly** what each session's environment contains.
- Provider credentials Pi needs must be passed deliberately, or they will be absent.
- This is a feature: the orchestrator controls leakage per session.

### C4a — Safehouse's sanitized allowlist is not a security boundary

The allowlist is a convenience default, not a control, and it must not be relied on to keep a
secret out of a session. Two verified properties (Safehouse `0.12.0`, `bin/safehouse`):

1. **`SSH_AUTH_SOCK` is in the allowlist** (line 7055). A session launched through Safehouse
   therefore still reaches the host's ssh-agent by default.
2. **`--env-pass` / `--env=FILE` merge append-only.** The merge helper is
   `runtime_append_requested_host_env_entries`: they can *add* a variable but can never
   *remove* one from the sanitized set.

Consequences:

- The **orchestrator** is the sanitization boundary: it builds an explicit environment and
  passes it to `spawn`. `LaunchSpec.env` is required so that omitting it is a type error
  rather than a silent inheritance of `process.env`.
- A leak of `SSH_AUTH_SOCK` cannot be fixed with a Safehouse flag. It needs the spawn
  environment, and for defence in depth the policy layer too.
- See [ADR-0010](decisions/0010-agent-credential-identity.md) and C11.

## C5 — Inbound loopback is allowed; that is not the boundary

Safehouse's `20-network.sb` allows:

```
(allow network-bind    (local ip))
(allow network-inbound (local ip))
(allow network-outbound (remote ip))
```

It explicitly states the threat model is **not** blocking exfiltration:

> Threat-model note: blocking exfiltration/C2 is explicitly NOT a goal for this
> sandbox. The goal here is reliable agent operation.

### Consequences

- A local dashboard server will bind fine, so C1 is the real blocker, not the network.
- Do **not** treat loopback binding as a security control. Bind to `127.0.0.1`, and
  treat the orchestrator's own logic as the access boundary.
- Restricting inbound peers requires macOS Application Firewall or `pf`, per Safehouse.

### What this means for the one thing Pi Central listens on

The orchestrator's socket is reachable by every local process, and by every session. It is not confined by the
sandbox, so it depends on something of its own:

| Listener | What stops a neighbour | What stops a web page |
|---|---|---|
| The orchestrator's socket | **nothing** — a local process can send any header | **the `Origin` check** (`ws-origin.ts`) |

The second column is the one worth stating plainly. `Origin` is a header the **browser** sets and a page cannot
forge, so the check stops `https://evil.example` from calling `new WebSocket("ws://127.0.0.1:8787/ws")` and
sending `prompt`/`readFile`/`delete` — a handshake is not subject to the same-origin policy and has no
preflight. It does **not** stop a compromised local program, which can send any `Origin` it likes or none. A
reader who infers process isolation from that check would be wrong, and closing that gap needs a token on this
socket, which is a separate decision (ADR-0022).

There used to be a second listener: the per-session browser sidecar, which answered with a 24-byte bearer token
and so was the only surface here with a real neighbour boundary. **It was removed**, and with it that token.
Do not read the table above as if a second row still existed.

**A session's dev server is shared by design.** A session binds `48000 + its ordinal`, and the port is
reachable by every local process and by the reader's browser. What the per-session port buys is the absence of
surprising collisions, not secrecy: ADR-0018 §14 records the measured failure where the next session's sidecar
reported `verdict: ok` about a *stale* server left by a previous run — a defect of the removed design, kept
because the lesson outlives it. Do not describe a session's dev server as isolated; a per-session network
namespace would be what makes that true, and
[docs/UI-SIDECAR-DESIGN-OPTIONS.md](UI-SIDECAR-DESIGN-OPTIONS.md) records why that was never built.

## C6 — `~/.pi` is readable and writable inside the `pi.sb` profile

The `60-agents/pi.sb` profile grants:

```
(allow file-read* file-write* (home-subpath "/.pi"))
```

### Consequences

- A sandboxed session can read **every** session transcript under
  `~/.pi/agent/sessions/`, including other projects'.
- Pi Central must not present cross-project transcript access as isolation it does not
  have. If per-project transcript secrecy is required, that needs a policy change, not a
  UI affordance.
- **`~/.pi/agent/auth.json` must NOT be denied**, despite being readable by every session.
  It was denied in the first implementation, and it made **every sandboxed session exit `1`**:
  Pi reads it at startup, and `EPERM` throws where `ENOENT` would have returned `{}` (C12).
  The file also contains **no secret** — it holds `!command` indirections such as
  `!security find-generic-password -ws 'litellm'` — so denying it protected nothing. See
  [ADR-0010 Amendment 1](decisions/0010-agent-credential-identity.md#amendment-1--provider-credentials-are-a-capability-not-an-identity).

## C6a — Ancestor directories are listable by design

Safehouse grants `file-read*` on **literal ancestors** of the workdir, up to
`(literal "/")`. From `bin/safehouse`, the rationale is explicit:

> Agents (notably Claude Code) call readdir() on every ancestor of the working directory
> during startup. If only file-read-metadata (stat) is granted, the agent cannot list
> directory contents, which causes it to blank PATH and break. Using `literal` (not
> `subpath`) keeps this safe: it grants read access to the directory entry itself (i.e.
> listing its immediate children), but does NOT grant recursive read access to files or
> subdirectories under it.

### Consequences

- A session can **list** the directories above its workdir, including `$HOME`.
- It cannot **read the contents** of non-ancestor siblings — verified in
  [Phase 0](../spikes/phase-0/RESULT.md).
- Do not mistake ancestor listing for a leak, and do not write a test asserting the
  parent directory is unlistable: it is listable, and that is intentional. The boundary to
  assert is **sibling contents**, not ancestor names.

## C7 — JSONL framing is LF-only

Pi's framing rules are strict: split on `LF` and strip an optional preceding `CR`.

> Node.js `readline` also splits on `U+2028` and `U+2029`, which are valid inside JSON
> strings.

### Consequences

- Pi Central's line reader must split on bytes/LF, never `readline`.
- Stdout is protocol-only; diagnostics go to stderr and must not be parsed as protocol.

## C8 — `agent_end` is not completion

`agent_end` closes one low-level agent run. Retries, overflow recovery, compaction,
steering, and follow-ups can still follow. **`agent_settled`** means Pi will not continue
automatically.

### Consequences

- Pi Central gates "idle / done" UI state on `agent_settled`.
- "Turn complete" indicators must not be driven by `agent_end`.

## C9 — Session files are unlocked, append-only, and unwatchable

**Verified by execution** against Pi `1.4.0`.

A session file has three properties that together make concurrent writers possible and
undetectable in advance:

1. **No lock.** `core/session-manager.js` contains no `flock`, `O_EXCL`, or lockfile use.
   Writes are a bare `appendFileSync(this.sessionFile, …)` (line 812).
2. **No held descriptor.** `appendFileSync` opens, writes, and closes per append. A live
   `pi` writing a session does **not** appear in `lsof` for that file — checked while a
   session was actively being written.
3. **Append-only, id-linked.** Entries chain by `parentId`. A second writer appends its own
   entries; the file stays **parseable** (no corruption observed: 1,288 entries, 0
   unparseable lines, no duplicate ids) but gains a second child for one parent, i.e. a
   **branch point** Pi did not intend.

### Consequences

- Nothing can reliably answer "is another process using this session right now?" — not a
  lock, not `lsof`, not a registry (C3).
- The one-live-process-per-session rule ([ADR-0004](decisions/0004-session-identity.md))
  is enforceable **only** among processes Pi Central itself spawns.
- Resuming a session that a terminal `pi` is actively using risks a branch in its history.
  This was observed directly: a resume of a live session produced the file's only branch
  point across 50 sampled sessions.
- A file's recent mtime is a **hint**, not evidence — it cannot distinguish a live writer
  from a session that was simply closed a moment ago.

### Why Pi Central does not add its own lock

A Pi-Central-owned lock would not be taken by Pi, so it cannot prevent a foreign writer —
the only case that is not already handled in memory. It would add lock lifecycle, stale
handling, pid reuse, and a new blocking failure mode for no coverage gain. Rejected for the
same reason as the filesystem sidecar ([ADR-0007](decisions/0007-filesystem-access-model.md)).

## C10 — The sandbox backend is macOS-only, and it is not the only half

> **Scope corrected by [ADR-0020](decisions/0020-a-sandbox-is-a-defined-boundary.md).** This constraint was
> read as *"Pi Central is macOS-only"*, and it does not say that. It says one **implementation** of a
> sandbox is macOS-only. The measured reason a second platform is unavailable is the pair (**a
> supported `pi`, a supported sandbox backend**) — of which Safehouse is one half and `pi`'s own
> executable-memory support was the other. The observations below remain true of Safehouse and are
> kept as measured; what changed is their scope, not their truth.

`safehouse` hard-fails off Darwin. `runtime_preflight` (line ~7066):

```
"safehouse requires macOS (Darwin) to execute commands under sandbox-exec."
```

There is **no** Linux backend: no `bubblewrap`, `landlock`, `seccomp`, `nsjail`, or `firejail`
reference exists in the tool (verified by search), and `sandbox-exec` is the only execution
path.

### Consequences

- Pi Central's sandboxed mode is **macOS-only while Safehouse is the only backend**, and that is a
  property of the sandbox backend, not of any credential choice. "Support Linux" is a backend
  decision — a bounded one, sized in ADR-0020.
- macOS-only is an accepted constraint, which makes macOS-native mechanisms (e.g. the
  Keychain) have **zero marginal platform cost**.
- `safehouse --stdout` still renders a policy on any platform; only *execution* is gated.
- Direct (unsandboxed) mode exists for feasibility testing and is labelled `NO ISOLATION`.

## C11 — Environment sanitization is the orchestrator's job

Environment variables are **not a filesystem concept**: no SBPL grant or deny constrains them,
so no policy can keep a variable out of a session. Combined with C4a, this means:

- A variable exported in the user's shell (e.g. `SSH_AUTH_SOCK`, or any `*_TOKEN`) reaches a
  session if the orchestrator spawns it with an inherited environment.
- Subagents inherit the parent's environment, so the exposure multiplies: `pi-subagents`
  builds each subagent's env from `process.env`, stripping only git-routing and
  extension-binding variables — not secrets.

### Consequences

- Sessions are spawned with an **explicit allowlist**, never `process.env`.
- A denylist is not an option: the set of secret-shaped names is unbounded and user-defined.
- This control is independent of, and a prerequisite to, every credential decision in
  [ADR-0010](decisions/0010-agent-credential-identity.md).

## C12 — Denying a file Pi opens at startup kills the session

Pi reads part of its configuration **during boot**, not lazily on first use. Verified against
Pi `1.4.0`: `FileAuthStorageBackend.withLockAsync` reads `<agent-dir>/auth.json` at startup,
and its error handling distinguishes two cases that a sandbox makes easy to confuse:

| Case | Pi's behavior | Sandbox cause |
|---|---|---|
| **ENOENT** — file absent | returns `{}`, boots normally | nothing there |
| **EPERM** — present, denied | **throws**, process exits `1` | a policy deny |

A Safehouse/SBPL deny produces **EPERM**, never ENOENT. So a deny converts "the agent cannot
read this" into "**the agent cannot start**".

### Consequences

- **Never add a deny for a file Pi touches during startup without booting Pi to check.** The
  policy text can be perfectly valid, correctly ordered, and still make every session fail.
- This is invisible to policy-level verification. It was found only by running
  `verify-three.ts`, which is why that harness exists.
- Prefer **relocating** a config file (`PI_CODING_AGENT_DIR`) over denying an existing one:
  redirection produces no error, so there is nothing to trip over.
- Symptom to recognize: `pi exited (code=1)` plus a Node stack trace naming `EPERM` on a
  `~/.pi` path.

## C13 — Provider keys require a reachable keychain; a session can start without one

`auth.json` stores provider credentials as an **indirection**:

```json
"litellm": { "type": "api_key", "key": "!security find-generic-password -ws 'litellm'" }
```

Pi runs that command when the key is first needed. Two verified properties:

- A **fresh** Safehouse policy grants neither the keychain nor `com.apple.SecurityServer`
  (`keychain integration: not included`). `security` needs `SecurityServer` to read **any**
  keychain, so without it the command fails.
- The lookup is **service-only** (no keychain path), so it consults the user-wide **search
  list** in `~/Library/Preferences/com.apple.security.plist`. If that file is unreadable,
  `security` silently falls back to `[login, System]` and every lookup fails **with no useful
  error**.

### Consequences

- A session with no reachable keychain **starts, reports `idle`, and then cannot reach a
  model**. "State is idle" is not evidence that a session works — assert a completed model
  call (C12 has the same lesson from a different direction).
- Reaching the keychain requires granting `SecurityServer` plus the agent keychain, **and**
  denying the login/System keychain files so the grant is bounded. The keychain is
  all-or-nothing via IPC, so partial path hiding is impossible; least privilege (an agent's
  *own* keychain) is the control, not concealment.
- Creating a keychain mutates the **user-wide search list** and has been observed to drop the
  login keychain, "which breaks YOUR shell's keychain access". Pi Central must never do this
  implicitly ([ADR-0010 §6](decisions/0010-agent-credential-identity.md)).

### C13a — The lock state is process-wide, and a reboot locks it

A keychain is **unlocked state, not unlocked forever**: after a reboot it is locked again, and
the unlock is macOS's own password dialog — a TTY prompt, absent in a headless session
([ADR-0010 §1](decisions/0010-agent-credential-identity.md)). Measured on the installed system:

```
$ security show-keychain-info ~/.agent/agent.keychain-db     # unlocked
Keychain "/Users/x/.agent/agent.keychain-db" no-timeout      # exit 0
$ security show-keychain-info <locked keychain>, prompt dismissed
security: SecKeychainCopySettings …: User canceled the operation.   # exit 128
$ security show-keychain-info <absent path>
security: SecKeychainCopySettings …: The specified keychain could not be found.   # exit 50
```

The consequence that matters is **plurality**. Every provider key resolves through a separate
`security` process inside a session's sandbox, so N sessions meet one locked keychain N times,
and the dialogs are raised before the first answer lands. Observed as the reported "prompted
indefinitely; entering the password once is not enough; cancel and restart to recover".

- **One process-wide state cannot be fixed per session.** Ask once, in the unsandboxed
  orchestrator, **before any session spawns** — first access wins, and every later lookup finds
  it unlocked. A per-spawn check reproduces the defect exactly.
- **Cancelling must be a supported outcome**, not a trap: the lookups fail fast (rc 51/128), the
  sessions start, and each states this constraint's warning. An app that needs a restart to
  recover from a dismissed dialog is the reported bug.
- **The wait must be bounded, and shorter than the launcher's own budget.** The desktop shell
  kills an orchestrator that prints no URL within 10 s, so a bound at or above that turns "a
  dialog nobody answered" into "the app never starts" ([ADR-0013](decisions/0013-application-shell.md)).
- **`dump-keychain` and `find-generic-password -w` prompt too**, and read more than the lock
  state. `show-keychain-info` is the narrowest command that answers the question.

## C14 — A cached conversation is stale the moment it is taken

Pi emits a session's history only to the client that asked for it, and never re-emits it. Any copy
Pi Central keeps is a snapshot of one instant.

**Consequence:** a client that connects later must **fetch** the conversation, not be handed a
remembered one. Replaying a cache does not merely risk staleness — it *overwrites* whatever the
client already had. The observed failure: a session started fresh cached its own empty opening
state, so every reconnect replaced a correct transcript with an empty one, while `messageCount`
said 11. The UI then claimed to be loading, forever, because a once-only guard prevented recovery.

**Related, same family:** a *failed* read and an *empty* result must be different events. Rendered
as the same thing, a failure becomes an eternal spinner — a claim that work is in progress when
none is.

## C15 — Safehouse runs the session under `env -i`, so a variable must be requested BY NAME

Verified in the installed Safehouse 0.12.0 script. The wrapped command is executed as:

```
sandbox-exec -f "$policy_path" -- /usr/bin/env -i "${runtime_execution_environment[@]}" "$@"
```

`env -i` **clears the environment**. Safehouse then rebuilds it from an explicit list:

| Source | Names |
|---|---|
| Computed | `HOME` (its own `home_dir`), `PATH` (sanitized), `SHELL`, `TMPDIR`, `PWD`, `USER`, `LOGNAME` |
| Its passthrough defaults | `TERM`, `COLORTERM`, `TERM_PROGRAM`, `TERM_PROGRAM_VERSION`, `EDITOR`, `VISUAL`, `TMP`, `TEMP`, `LANG`, `LC_*`, … |
| `--env-pass=NAMES` | whatever is named, taking the value from **Safehouse's own** environment |

**Consequence, and it is the subtle part:** setting a variable in the spawn environment is *not
sufficient*. Safehouse discards it unless its name is also requested via `--env-pass`. Pi Central
therefore derives the flag from the environment it injects, so the delivered set is the injected
set by construction.

**Consequence of the consequence:** `--env-pass` upserts, so it cannot *remove* a name Safehouse
already forwards. Removal and delivery are different problems — `env.ts` solves removal (C4a/§C11),
`--env-pass` solves delivery.

**This has already caused a defect.** `GH_CONFIG_DIR` was absent from Safehouse's list, so the
agent's `gh` fell back to the host's `~/.config/gh/config.yml`, found it denied by Pi Central's own
fragment, and refused to start with `failed to read configuration: operation not permitted`. In the
same way `GIT_CONFIG_GLOBAL` and `GIT_CONFIG_SYSTEM` were dropped, so the agent's git identity was
never in effect. The denies were working perfectly; the capability beside them was dead.

Note that Pi's own `auth.json` deny failed in the identical shape (C12): **a denied read is not the
same as an absent file**, and startup-time config reads turn a denial into a refusal to run.

### C15a — Delivery is not the same as usability

C15 is about getting a variable *into* the session. It is worth stating the neighbouring failure
separately, because fixing one does not imply the other: a variable can be delivered, point at a
real file, and still be useless because the policy denies that file — or because the file is there
and unreadable by its owner.

Three things must all hold for a credential capability to work, and they fail independently:

| Condition | Where it is checked | Failure looks like |
|---|---|---|
| Delivered (C15) | `env.ts` + `--env-pass` | the tool silently uses the host's config, or none |
| Provisioned | `capabilities.ts` | the file is absent — a setup step |
| Reachable | `capabilities.ts`, `verify-three.ts` | the file exists and the session still cannot read it |

**Consequence:** "the capability is missing" has two causes with opposite fixes. Reporting them as
one is what produced the misleading `gh` message above — it named a *host* path, so it read as "the
sandbox is blocking my config", when the agent's own config had simply never been pointed at. The
third case is a defect in Pi Central rather than a setup step, and saying so is the difference
between a user fixing their machine and a user reporting a bug.

**Consequence:** a deny check proves nothing about the capability beside it. Every deny in this
document can pass while the intended thing is dead — which is why `assessAgentCapabilities` reports
the positive, and why the same facts are probed from *inside* a live session in `verify-three.ts`
rather than inferred from the policy text.

### C15b — Material, configuration and delivery are three different things

C15 is delivery, C15a is usability. There is a third failure that both of them miss, and it is the
one issue #27 was filed for: **the material can be present, delivered, reachable, and still do
nothing, because the configuration that acts on it is switched off.**

The agent tree held a valid signing key and a matching `ssh/allowed_signers` while its gitconfig said

```
[commit] gpgsign = false
[tag]    gpgsign = false
```

with no `user.signingkey` and no `gpg.format`. Every check for the *key* passed. Commits were
unsigned, and **nothing reported it** — an unsigned commit is well-formed, exit code 0.

Three conditions, then, not two, and they fail with different symptoms:

| Condition | Where it is checked | Failure looks like |
|---|---|---|
| Material exists | `signingMaterial()`, `agent-store.ts` | signing *fails loudly* — every commit errors |
| Configured to use it | `auditSigning()` in `signing.ts` | signing **silently does nothing** |
| Delivered (C15) | `env.ts` + `--env-pass` | the tool uses the host's settings, or none |

**Consequence:** "is the key there?" is not a test of whether signing happens. The audit reads the
settings *that act on the key*, and the two questions are answered separately because the repairs
differ: absent material means "put the key back", disabled configuration means "run these commands".

**Consequence:** `git config --list` is the wrong instrument for this. It resolves includes and
merges system and global config, so it reports the *effective* value while hiding that the agent's
own file disagrees — and it reads the host's configuration to do so. The audit parses the agent's
own file, because that is the file the requirement is about.

**Consequence:** a path is the only thing between "the agent signed" and "the user signed". `ssh`
takes a key *path*, never key contents (ADR-0010 §4), so `user.signingkey` pointing outside the agent
root is not a lesser misconfiguration — it is the leak. It is therefore reported as `unreachable`
rather than as a setup step, and checked as a **segment** comparison, because `/a/agent-other` is not
inside `/a/agent` however much it looks like it.

### C15c — A deny is only authoritative relative to the composition, and a name list is not a boundary

C15 is delivery, C15a is usability, C15b is configuration. The fourth failure — issue #46 — is that
a deny rule can be **present, correctly ordered, and still not the thing that decides**, while
simultaneously being the *only* thing that decides in the one case it gets wrong.

Two properties, measured on the appended fragment:

**1. A deny's effect is decided by the composed policy, not by its text.** The base policy emits the
workdir grant as a single rule:

```scheme
(allow file-read* file-write* (subpath "$HOME"))
```

For a session whose cwd is an ordinary project directory this is narrow. For a session whose cwd is
`$HOME` it grants the entire home directory, and every path-based credential deny is then the only
control left. The same fragment text therefore means two different things depending on an input that
appears nowhere in it.

**2. Enumerating names fails open.** The fragment denied `~/.ssh` by key-name pattern:

```scheme
(regex #"^.*/\.ssh/id_[^/]*$") (regex #"^.*/\.ssh/.*_rsa$") (regex #"^.*/\.ssh/.*_ed25519$")
```

Evaluated against the real `~/.ssh`, three genuine private keys — `cupserver`, `jenkins`,
`sven1103-agent-strongbox` — matched **no** pattern, and `~/.ssh/config` was left readable *on
purpose*, on a rationale that turned out to be false. With a project workdir the list was redundant
(the base granted only two literals; `deny default` covered the rest); with a `$HOME` workdir it was
the only control, and it failed open.

| Condition | Where it is checked | Failure looks like |
|---|---|---|
| Rule present and correctly ordered | `fragment.test.ts` | — |
| Rule actually decides, for **every** input | `ssh-boundary.test.ts` (composes through `safehouse`) | a readable key, silently |
| The capability it closes is not needed | `AGENT-SETUP.md`, verified with an empty `HOME` | a broken push or an unsigned commit |

**Consequence:** test a deny as a **coverage property** — "does any rule deny this path?" — against a
*composed* policy, and name the specific paths the previous version missed as falsifiers. Asserting
the presence of a rule is how the broken version passed: it *did* emit a deny naming `~/.ssh/agent`
and three patterns, so a test looking for a deny under `~/.ssh` was satisfied throughout.

**Consequence:** the unit of a path boundary is the **directory**, not a list of names under it. A
name list fails open on the next name nobody predicted, and the failure is invisible — the rule
still reads as protection.

**Consequence:** closing a capability requires demonstrating that nothing used it. It was safe to
close `~/.ssh` only because `ssh -F <agentRoot>/ssh/config` **replaces** the per-user config, proven
by authenticating and signing with `HOME` pointed at an empty directory. Without that measurement,
the change would have been a hardening claim and a capability regression at once.

## C16 — "Is this the process I recorded?" cannot be answered by `kill -0`

Reattaching to a live orchestrator (issue #216) needs one fact: whether the PID in `runtime.json` still
belongs to the process that wrote it. Three ways to ask, and only one of them is usable.

| Question | Call | Answer for a live process |
|---|---|---|
| May I signal it? | `process.kill(pid, 0)` | `EPERM` on macOS for a process the caller may not signal — **and the same code for a PID that does not exist** |
| Does it exist and when did it start? | `/bin/ps -o etime= -p <pid>` | elapsed time, or exit 1 with **nothing** printed |
| Same, but I may not look | same | exit 1, and `ps: … Operation not permitted` on the stream |

**Measured under an agent harness on this machine:** `process.kill(1, 0)` returned `EPERM`, `/bin/ps`
could not be spawned at all (`spawnSync` reported `EPERM`), and `/bin/sh -c 'ps …'` ran normally while
`ps` itself failed inside it. So the outcome depends on who is asking, not only on the process asked about.

### Consequences

- **`kill(pid, 0)` must not be used as a liveness test.** Its two failure modes are one errno, and the
  reading that follows from confusing them is "the process is gone" — which starts a second orchestrator
  over session files a live one holds, the branch point C9 describes.
- **A probe needs three outcomes, not two.** Present (with the start time), absent (a `ps` that looked and
  found nothing — it prints nothing at all), and **unknown** (`spawn` failed, or the tool complained about
  permission). `unknown` must never be treated as `absent`, and the record must survive it so the next
  launch can still adopt.
- **The complaint has to reach the classifier**, so the probe merges stderr (`2>&1`) and reads it. A
  `2>/dev/null` version of the same command was written first and made `EPERM` indistinguishable from a
  dead PID — the defect C15b/C15c describe in a new place: the check ran, the answer was discarded.
- **A process that outlives its parent must not write to the parent's pipe.** On macOS an orphan survives the exit of
  its parent, but a `console.log` into a pipe whose read end went with the parent raises `EPIPE` — and with no `stream`
  `error` listener Node treats that as an **unhandled error and exits the process**, code 1, at the first line of
  whatever it was about to say. Measured: a child whose parent read one line and exited died within one write interval,
  while the same child with an `error` listener kept running. This is why `server.ts` installs one
  (`tolerateClosedStream`): a detached orchestrator whose first SIGTERM-handler log line killed it would orphan every
  session, which is the opposite of what detaching is for.
- **Identity is a start time, not a PID.** PIDs are recycled, and a record survives `kill -9`. The recorded
  value is `Date.now() - etime` so that the writing side and the checking side are one measurement rather
  than two, compared within a tolerance of seconds.

## C17 — `iconutil -c icns` does not work, so an `.icns` is assembled by hand

`iconutil` is the documented way to build a macOS icon container from an iconset directory, and on macOS
**26.7.2** it refuses every input, including valid ones:

```
$ iconutil -c icns /tmp/t.iconset -o t.icns
/tmp/t.iconset:Invalid Iconset.
/tmp/t.iconset:Invalid Iconset.
```

The iconset was complete and correctly named — `icon_16x16.png` through `icon_512x512@2x.png`, RGBA PNGs at
the right dimensions — and it was rejected. The reverse direction works, so this was isolated rather than
assumed:

```
$ iconutil -c iconset electron.icns -o extracted.iconset   # exit 0, ten PNGs
$ iconutil -c icns extracted.iconset -o re.icns            # "Invalid Iconset."
```

That is `iconutil` refusing a set **it had just produced itself** from Electron's own valid `.icns`. Copying
the files, `xattr -c`-ing them, and using absolute paths all changed nothing.

### Consequences

- **The app icon is written byte by byte.** An `.icns` is `icns`, a big-endian total length, then
  `[type][length][payload]` elements; `scripts/build-icon.mjs` emits `ic07`–`ic14` with PNG payloads, which is
  the set macOS reads from 10.7 on and the same set Electron's own icon carries. `sips` produces the square
  PNGs, and the run verifies the result by reading it back through `sips`/ImageIO — the reader the dock uses.
- **A build step that fails on a healthy input is not a build step.** The first version of this script called
  `iconutil` and would have failed the whole `install-app` on a machine where nothing was wrong.
- **`nativeImage.createFromPath` does not decode an `.icns`.** Verified separately: it returns an *empty* image
  for one `sips` and ImageIO read fine, because Electron's decoder is Skia's (PNG and JPEG), not ImageIO's. So
  the development run sets its dock icon from the **PNG** master, not from the `.icns` beside it — and
  `setIcon` with an empty image leaves a blank dock tile, which reads as a crash rather than as a wrong icon.

## C18 — On macOS 26, a padded `.icns` gets its inset applied twice

macOS 26 renders app icons as a **tile the system draws**: the plate, the border and the grid are the platform's, and
the artwork is expected to fill the canvas. Apps built for it carry no `.icns` at all — `Calculator.app` and
`Stickies.app` hold only an `Assets.car` produced by Icon Composer — and a plain `.icns` is the legacy path, which the
system wraps in its own plate.

Both facts are measured here rather than assumed:

```
Electron's electron.icns   opaque box 922/1024 px  (90.0%)
our first icon.png         opaque box 824/1024 px  (80.5%)
```

What the 824 px mark produced, in the dock: **a light rounded plate with a grey margin between the plate and the green
circle.** The Big Sur guidance ("supply the margin yourself") was applied *inside* the system's own margin.

### Consequences

- **Do not pad the app icon.** The mark fills the 1024 px canvas. The only transparency is outside the inscribed circle,
  which is why the four corners are transparent and the four edge midpoints are not — that is the assertion
  `app-build.test.ts` makes, and it is the inverse of the one that shipped the defect.
- **A transparent margin is evidence of the bug, not of care.** The first version's test required
  `transparent > 10% of the canvas`, so it *enforced* the inset. A test can hold a defect in place; when the swatch looks
  wrong, check what the test asked for.
- **The native form is out of reach on this machine.** An `Assets.car` needs `Icon Composer` from Xcode 26;
  `xcrun --find icontool` reports *"not a developer tool"* against Command Line Tools. The `.icns` is the honest artifact
  for a project with no Apple Developer account, and it is stated as a limit rather than worked around.

## C19 — `node_modules/electron/dist` is a live bundle, and `cp -r` destroys it

`install-app` signs a **copy** of Electron's app bundle, and that copy is only valid if the framework symlinks are
symlinks. `cp -r` dereferences them, so the naive backup/restore silently produces a bundle macOS will not sign:

```
install-app: codesign failed for …/Contents/Frameworks/Electron Framework.framework:
  …: bundle format is ambiguous (could be app or framework)
```

"Ambiguous" is exact: with the links flattened, `Versions/A` and `Versions/Current` are the same file reached two ways, so
the framework has two candidate current versions.

Measured: a pristine `electron-v45.2.3-darwin-arm64` contains **14** symlinks, and flattening them is invisible until
something reads the bundle:

```
Frameworks/Electron Framework.framework/{Electron Framework,Helpers,Libraries,Resources}
Frameworks/Electron Framework.framework/Versions/Current
Frameworks/Mantle.framework/{Mantle,Resources,Versions/Current}
Frameworks/ReactiveObjC.framework/{ReactiveObjC,Resources,Versions/Current}
Frameworks/Squirrel.framework/{Squirrel,Resources,Versions/Current}
```

### Consequences

- **Copy with `cp -a`** (or `ditto`, or `rsync -a`) when duplicating Electron's bundle. The project's own install step
  already uses `cpSync(..., { verbatimSymlinks: true })` for the same reason — this is the same rule one level up.
- **Restore from the release tarball, not from a copy.** `node_modules/electron/checksums.json` carries the expected
  SHA-256 for the platform's zip, which makes the restoration verifiable rather than hopeful.
- **A flattened dist does not fail the build it fails the SIGNING**, several steps later, with a message about bundle
  format rather than about symlinks. If codesign reports "ambiguous", check `find … -type l | wc -l` before anything else.
- **`codesign --verify` on Electron's own framework reports** *"code has no resources but signature indicates they must be
  present"* — **on a pristine extract too**. That is Electron's shipping state, not damage; `--deep --strict` on the whole
  app is the check that means something.

## C20 — A CSS rule is correct for the number of children it has, and silently wrong at N+1

Four layout defects shipped in one slice, all green in the suite, and all the same shape: a rule that was right
for the children the element had, broken by a child that arrived later.

| rule | was correct while | broke when |
|---|---|---|
| `.app { grid-template-rows: 44px 1fr }` | the shell was the second child | a conditional banner rendered before it, so `1fr` went to nothing |
| `.panel { flex-direction: row }` | the mode bar lived inside it | the bar moved out, leaving one child in a row |
| `.rail-row { no border-radius }` | never — it contradicted `DESIGN.md` §5.1 from the start | — |
| `.navrail { justify-content: space-between }` | the bar had two children | the panel toggle made three, and the modes went to the bottom |

Measured, each one, in a screenshot. None was caught by a test, because every assertion asked about ONE rule's
properties rather than about the composition that broke.

### Consequences

- **A layout change is a change to every sibling's rule, not only to the element being added.** Before adding a
  child, read the parent's rules for `justify-content`, `align-items`, `grid-template-*` and `flex-direction`, and
  ask what they do with one more.
- **`space-between` and `1fr` are the dangerous two.** Both distribute free space across whatever children exist,
  so both change meaning when a child appears or disappears. `flex-start` plus an explicit `margin-top: auto` is the
  version that survives.
- **Indentation is not nesting, and neither is source order.** In a JSX file where a stale `</div>` and a
  correctly-indented sibling look identical, only a depth count over characters answers "is this element inside
  that one". Two attempts at that assertion passed with the bug reintroduced, once because the guard string also
  appeared in the comment explaining the guard.
- **A test can hold a defect in place.** One assertion required `flex-direction: row` on `.panel` because that was
  the implementation of the moment, defect included. When a rule looks wrong on screen, check what the test asked
  for before changing the rule.

## C21 — A running process's own interpreter path can be deleted under it

`process.execPath` is fixed when a process starts and is never re-resolved. Homebrew increments node by *revision*,
which changes the Cellar path and REMOVES the old directory:

```
in the error:  /opt/homebrew/Cellar/node/26.13.1_3/bin/node   ← the directory is gone
on disk now:   /opt/homebrew/Cellar/node/26.13.1_4/bin/node
```

Measured (issue #299): an orchestrator that outlived a revision bump handed that dead path to every new child process,
and the session browser of the day failed with `env: …/node: No such file or directory`, exit 127 — reported under a
warning that blamed the browser executable and the sidecar bundle, both of which were present. The browser has since
been removed, and the lesson has not.

### Consequences

- **Never pass `process.execPath` to a child without checking it still exists.** It is the one path the process cannot
  notice changing, and the failure it produces is `127`, which reads as "command not found" rather than "your node was
  upgraded".
- **The fallback is a BARE NAME, not another hard-coded path.** `execvp` searches `PATH` for an entry with no slash, and
  the `node` it finds is a current one. That is also why a child's environment must keep the `PATH` it is resolved
  through (C15 one level down).
- **A missing interpreter is not a missing target.** Both are reported by `ENOENT`-ish wording, so the cause has to be
  classified structurally — `env:` names the first command of the launch, which is the interpreter and never the thing it
  was asked to start — or the advice sends the reader to the files that are fine.

## C22 — A profile that runs by its path cannot run a host program, so a secret source cannot be rendered

Measured on box 0.3.1, and it decides an architecture rather than a detail: **Pi Central renders a
profile and hands box its path**, and such a profile can name no program that runs outside the box.
Two keys are refused, and both are how a secret source is configured:

```console
$ box profile show .box/profile.toml          # with [options] onepassword.path set
box: error: `[options] onepassword.path` sets the program of the plugin @box/1password, and a
            profile file that runs by its path chooses no program that runs outside the box; the
            plugin finds `op` on `PATH`, so put the program on `PATH`, or move the profile to
            ~/.strands/box/profiles/pi-central-session/

$ box profile show .box/profile.toml          # with an inline [secret-source.op] table
box: error: a profile file that runs by its path declares no `[secret-source.op]`, because a
            secret source runs a program on the host, outside the box
```

### Consequences

- **A shipped default may use `env://` and nothing else.** It is the one scheme that needs no program, and a
  rendered profile carrying a plugin would refuse to load on every machine that lacks that program — a default
  that breaks machines rather than one that serves them.
- **A vault-backed secret is an installation-level choice, not a shipped one.** It needs a NAMED profile in
  `~/.strands/box/profiles/<name>/`, which box accepts and which Pi Central cannot render. `examples/box-secret-source/`
  is how a person builds one; it is deliberately outside the package.
- **`plugins` is a TOP-LEVEL key.** Written after any `[table]` header, TOML sinks it into that table and box
  reports it as an unknown key in `[agent.filesystem]`. That cost a measurement, so it is a constraint.
- **This is not a limitation to work around.** It is box keeping a promise: a profile the agent's project can
  write must not be able to name a program that runs as the operator. The same reasoning is why a profile may not
  live inside a writable project.

### What would change this

A box release that let a path-run profile name a host program, **with the widening stated** — because whatever
lets Pi Central name `op` also lets a project-supplied profile name it. Until then, silence about this in a design
document is the failure mode: a plugin listed in a rendered profile produces a box that will not start, and the
error names a key the author thought they had set correctly.
## C23 — A boxed agent gets no provider of its own, so a session must project one

Measured on box 0.3.1 with `@box/pi`. The pack sets `PI_CODING_AGENT_DIR = ${{ storage.agent }}`,
a folder that belongs to the box, and copies into it `AGENTS.md`, `skills`, `prompts`, `themes`,
`keybindings.json` and a filtered `settings.json`. It copies **neither `models.json` nor
`auth.json`** — `grep -c` on the pack returns 0 for both.

The `settings.json` filter is a 13-key `keep` allowlist that drops `defaultProvider`,
`defaultModel`, `extensions` and `litellm-autodiscover`. The pack states the intent: *"Not the
provider or the model: the profile picks the provider."* So a boxed agent starts with no provider
at all, and prints:

```console
No models available. Use /login to log into a provider via OAuth or API key.
```

### Why the host's agent directory cannot simply be granted

A `[[storage.files]]` source may not sit in a write grant, and `~/.pi/agent` is one in any profile
that lets the agent manage its own settings. More fundamentally, granting it would hand the agent
the operator's `auth.json` — which holds `!security …` commands, and `!` runs an arbitrary program.
The refusal is the promise, not an obstacle.

### A profile that names the pack must NOT name a program

Measured against box 0.3.1, three ways, and the middle one was a claim in this document for a day:

| profile | Box says |
| --- | --- |
| `packs = ["@box/pi"]`, no `[agent]` table | **accepted.** The pack's `[run]` compiles the whole command: node, pi's `cli.js`, `box-shell.ts`, the appended system prompt, and *"this run's box profile is the folder …"* |
| the same, with `[agent] command = ["pi"]` | **accepted**, and pi is then run with no arguments — every word the pack had added is gone |
| the same, with `[agent] command = ["pi", "${{ root }}/cli.js"]` | **refused**: `agent.command.1: agent.command.0 = "pi" is not an absolute path` |

The third refusal is Box being helpful, and it is what makes the point: naming a placeholder makes Box
require an absolute program, and the placeholder then resolves to *that program's* folder rather than to
the tool's. The second case is the dangerous one, because it loads and looks complete.

What a `[agent]` table *may* carry beside a pack is a **sub-table**: `[agent.filesystem]` is accepted
and its grants land, appended to the pack's rather than replacing them — verified by reading the resolved
`read`/`write` lists out of `box profile show --full`.

The earlier claim here — *"missing field `command` in `agent`"* for a pack profile — came from reading
the refusal a pack-LESS profile gets. `packs = []` with no `[agent]` table is refused with **missing
field `agent`**; the `command` message is what a profile carrying an `[agent]` table but no `command`
gets. Two different errors, one file, and a quotation of the wrong one.

### The consequence for the one-time profile generator

A generated profile that expects the agent to reach a model must carry the agent's provider files and
grant them as storage copies:

- `models.json` — the providers the session may use, each with `apiKey` set to **`$VAR`**, the
  variable a route names;
- `auth.json` — one entry per **routed** provider, holding the same `$VAR`;
- one `[egress.<provider>]` route per provider that should carry a real credential, each with its
  own `secret.ref`, and `secret.env` naming the variable the agent reads.

**`$VAR`, not a literal, and this cost a 403 twice.** A route's `secret.inject` defaults to
`phantom`, so Box puts a *placeholder* in `secret.env` and — its words — *"adds the credential only
to a request that carries the placeholder, and refuses any other request to the destinations."* A
literal in `apiKey` is such a request, and the gateway answers `403 blocked by egress control`, which
the agent reports as a provider error because that is how it is shaped. pi's `apiKey` accepts *"Literal
key, \"$NAME\" environment interpolation, or \"!command\" output"*, so `$VAR` resolves to the
placeholder and the gateway substitutes the real key on the wire. The agent never holds the credential.

**A provider with no active route must hold no credential at all.** pi resolves a model in four steps,
and step 3 is the first provider in its built-in `defaultModelPerProvider` map that it has credentials
for — `openrouter` is in that map, most providers are not. A credential entry for an unrouted
openrouter therefore *wins the pick*, and the session dies at the proxy with a
`403 … HTTP Tunneling` that names no host. One environment must decide both which routes are active and
which providers are credentialed.

### The four measured ways to get zero models

| what | models |
| --- | --- |
| `auth.json` entry for the provider with an **empty** key | **0** — it suppresses `models.json` entirely |
| `auth.json` entry holding a `!command` | **0** — the command cannot run in a box |
| a hand-declared provider with no `api` field | **0** |
| `models.json` present but naming a different provider | **0** |

All four are silent. A `$VAR` reference in both files is the shape that works: measured, pi lists 26
models without the real provider value entering either file, then sends the placeholder Box provisioned
so the gateway can substitute the real key.

A literal also lists 26 models — and that is exactly why the mistake survived a whole round: listing
models sends nothing, so it cannot tell a profile that can send from one that only looks complete.

### A boxed agent has no model preference, so the profile must name one

The same allowlist drops `enabledModels`, which is where the operator's own shortlist lives. A boxed pi
therefore takes **the first model the provider file declares** — measured, `grok-4.6`, which opencode
lists and does not serve:

```console
opencode-go-private API error (400): {"type":"server_error","message":"Model grok-4.6 isn't
included in OpenCode Go."}
```

`agent-args` is a documented top-level profile key, and it appends after the args the pack compiled and
before the operator's own `--` arguments. The model named there must come from the operator's
`enabledModels` **restricted to a provider with an active route**; with no usable preference the profile
names nothing, because a guess in this key is how the 400 happened.

### Storage copies are taken once

An ordinary `[[storage.files]]` copy applies only when the target is absent, so a provider change
leaves the first run's file in place and the new model is reported missing. Both rows need
`sync = true`, or the profile's storage must be reset.

### Where the provider files may live

Measured, and it cost a refused profile: **a storage source may not resolve into `~/.strands/box`**.

```console
$ box profile show pi-central
box: error: … `storage.files[0] source`: …/profiles/pi-central/models.json (a link to
            ~/.strands/box/profiles/pi-central/models.json) lies in the box home,
            ~/.strands/box; box copies no file from there
```

Two things hide in that message. The obvious one is the rule. The expensive one is *"a link to"*:
on macOS `/var/folders` **is** a symlink to `/private/var/folders`, so a source written beside the
profile reads as an ordinary path and resolves into the box home. The fix is the shape
`scripts/try-box-profile.sh` had already reached independently — Pi Central's own state,
`~/.config/pi-central/box/<name>/` — and a caller must `realpath` before comparing, which requires
the directory to exist first.

The same class of mistake, in the same writer: a quoted `"secret.ref"` is ONE key with a dot in its
name, not a nested path, so a route written that way loads and Box reports an unknown key. Both are
"looks applied and is not", which is the family C22 opens with.

### Where this is implemented

`packages/orchestrator/src/box-agent-projection.ts` derives the two provider files, and
`box-profile-generate.ts` writes them once for the operator-owned named profile (ADR-0021). The
`agent` shape in `box-backend.ts` remains the dialect experiment that discovered the rules; product
sessions must point at the named profile rather than render another one per session. Three properties
are load-bearing:

- **Both host files are walked, not one.** A provider named only in `auth.json` is one whose models pi
  carries itself — walking `models.json` alone loses it with no error anywhere.
- **A discovered provider is pinned with `api`.** `/v1/models` gives ids and nothing else, so the models
  are captured at install time and handed to the generator; the field that makes them visible at all is
  asserted, because its absence is silent.
- **Every active credential names `$VAR` in both files.** Not only `models.json`: an `auth.json` entry
  with an empty key suppresses the other file entirely. A literal stand-in lists models but is refused by
  a phantom route on the first real request.

### The agent storage group and the agent directory have the same name

The shipped pack comment mentions `default/agent/`, but `box profile show <name> --full` on Box
0.3.3 resolves `PI_CODING_AGENT_DIR` to `default/agent/agent`. Pi adds `sessions/` to that path.
Using the comment as the history root put Pi Central one directory above the transcript: a live
session could report the real file while the registry rejected it as outside the configured history.

### The Box pack needs a host Pi installation, and does not supply the browser flag

This is the measurement that removed the session browser, so it is kept rather than edited to describe a
feature that no longer exists.

A dashboard start reported both `Unknown option: --mcp-config` and a denial reading
`<checkout>/node_modules/jiti/package.json` while loading Box's `box-shell.ts`. The installed pack
keeps only selected host settings and does not load the host extension that registers the browser
flag. Its own shell extension must stay enabled: it routes Pi's shell through Box.

Measured again while removing the feature: with an empty `PI_CODING_AGENT_DIR`, `pi --help` lists no
`--mcp-config` at all, and with the host agent directory it appears under *Extension CLI Flags* — the
registration is `pi.registerFlag("mcp-config", …)` in `pi-mcp-adapter`. `@box/pi` copies `settings.json`,
`AGENTS.md`, `skills`, `prompts`, `themes` and `keybindings.json`, never `packages`, so the extension
cannot be present in a box. No profile edit fixes this, which is why the feature was retired instead.

Read-only `box profile show <name> --full`, using a temporary named `@box/pi` profile, resolved
`<checkout>/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js` with the `PATH` from
`npm run env`. With npm's prepended dependency bins removed it resolved the global npm installation
instead. The pack grants the Pi package tree; the checkout's hoisted `jiti` is a sibling of that tree.
Pi Central skips those bins under npm scripts. The profile preview does not test a running session.

### What would change this

A pack input that copies the host's provider definitions while withholding every secret — that is,
a `keep`-style filter for `models.json` that drops `apiKey`, plus an auth entry Box itself fills.
Until then the one-time generator must project both files, and the `$VAR` reference is the part that
must not be replaced by a literal.

## C24 — A CDP screenshot captures what is composited, not what was asked for

Measured against Chrome 149 (issue [#321]), and the reason `capture` shipped three defects behind a green suite.

```
Page.captureScreenshot { format: "png", captureBeyondViewport: true }              → 1280x800   ← the viewport
Page.captureScreenshot { format: "png", clip: {..., width: 1280, height: 1600} }   → 1280x1600  fails below the fold
Page.captureScreenshot { format: "png", clip: {..., y: 1400, height: 300} }         → 1280x300   ← 2436 bytes of white
```

Three properties, none stated in the protocol documentation in a form a reader can act on:

1. **`captureBeyondViewport` alone changes nothing.** Without a `clip` the answer is the viewport, and it is
   byte-for-byte identical with the flag on and off. A "full page" capture is a `clip` over
   `Page.getLayoutMetrics`'s `cssContentSize`; the flag only makes that clip renderable.
2. **A `clip` is in DOCUMENT coordinates, and the browser composites only what is on screen.** With the page
   scrolled to y≈1248, a 200 px band at document y=0 returned pure white and the same range returned the real
   band with `captureBeyondViewport` set. So a clip's correctness depends on scroll position — state the caller
   never named — unless the flag is always sent.
3. **Past the document's edge the browser pads rather than failing.** A clip beyond the end returns a
   correctly-sized image of transparent white, which is indistinguishable from a page that failed to render. It
   cost several turns of chasing a CSS bug that did not exist.

### Consequences

- **Every clip sets `captureBeyondViewport`.** For a clip inside the current view the two are identical, so it
  costs nothing when it is not needed.
- **A clip must be intersected with the document, and a clip wholly outside it must be refused**, not answered
  with a blank rectangle. The refusal has to name the document's size: that is the number the caller needs.
- **Report the size of the bytes, never the size of the request.** A caption derived from what was asked for can
  only restate the request, and the caller that cannot see the image — a tool proxy returning the caption alone
  — has no other way to learn that its picture was cropped.
- **A guard over a file nothing imports is not a guard.** The assertions that should have caught all of this
  read a WebSocket driver that had been superseded by the pipe, so every one of them was applied to dead code.

## C25 — A dev server cannot run inside a box, so it runs on the host and the browser opens it

A program in a box cannot listen on a network port, even on `127.0.0.1`. Box documents this under "Servers in
the box". Measured on box 0.4.1: `net.createServer().listen(3165, "127.0.0.1")` in a tool or MCP server's
sandbox returns `EPERM`, with no denial recorded.

**Box's one exception, `[[agent.ingress]]`, does not reach the processes a coding agent starts.** A profile
with an ingress row (`listen` on the host, `workload_port` inside the box) lets the agent's own process bind
the workload port: measured, the agent command bound it and the host fetched the page through the relay. But
every command a coding agent runs goes through the box shell, which Box translates as a leaf, and a leaf gets
an empty listen list. In one run, same profile, same port:

```
agent process binds 127.0.0.1:3144 directly        → bound
$BOX_SHELL_PATH -c 'node srv.js'                   → EPERM listen 127.0.0.1:3144
$BOX_SHELL_PATH -c 'nodex srv.js' (not a tool)     → EPERM listen 127.0.0.1:3144
```

So a dev server started inside a box cannot work for pi. Box's own source says why: `RuntimeReach` has two
values, `Agent` and `Leaf`, and only `Agent` receives `[[agent.ingress]].workload_port` as its listen list
(`crates/box/src/run/contain/boundary.rs`, and the test `the_ingress_reaches_the_agent_and_no_tool`).

**The direction that does work is the host's server, opened by the agent's browser.** Measured on box 0.4.1,
a leaf with `network.contain_egress = false` — the shape the Playwright MCP server has in the reference
profile — fetched a server running on the host at `http://127.0.0.1:3150`. The same leaf with
`contain_egress = true` (gateway-routed) got `EPERM`. So the agent's Playwright opens a dev server the
operator started on the host, and the agent's own HTTP clients cannot reach it.

**`python3` in the box is Monty**, a Python subset: `python3 -V` prints `Monty (Strands-Box Python subset)`
and `python3 -c 'import http.server'` raises `ModuleNotFoundError`. A Python server cannot run inside the box
even if a port could be bound.

### Consequences

- **A dev server runs on the host, in the loopback band 3100–3199** the profile permits, and the agent opens
  `http://127.0.0.1:<port>` with its browser (ADR-0024). Pi Central probes that band so the session is told
  which ports are listening, and the operator passes the URL when they start the server later.
- **The alternative needs no server at all**: build the front end and have Playwright load the output from
  disk (request interception). That works with no port and no operator.
- **A tool or MCP server can never listen.** A local MCP server that needs a port (Playwright with `--port`,
  for example) cannot run inside the box.
- **On macOS the box has no network namespace**, so a port a program binds is host-wide, and loopback reached
  from inside a box is the host's loopback.

[#321]: https://github.com/sven1103-agent/pi-central/issues/321
