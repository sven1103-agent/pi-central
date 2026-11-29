# Handover — Box support, local setup and what is next

Written at the end of a session that took the Box example from "does not work" to "works on this
machine", and found, on the way, that the **product** does not do any of it yet.

Read this first, then `docs/CONSTRAINTS.md` C22 and C23.

---

## 1. The one-paragraph status

`sh scripts/try-box-profile.sh --verify` passes on the operator's machine. A Strands Box profile
installs, validates, and a boxed `pi` lists **all three** providers this machine uses —
opencode-go-private (26 models), openrouter (415, built into pi), litellm (5, listed by its
endpoint). No real credential enters the box: every provider holds the 22-byte literal
`pi-central-box-standin`, and Box substitutes the real key at the gateway, read from the macOS
agent keychain by a host program that names the keychain FILE and so never touches the login
keychain.

**`packages/orchestrator/src/box-backend.ts` does none of this.** It renders `packs = []` with no
`[[storage.files]]` rows, so a Pi Central session under the Box backend starts `pi` with no
providers at all and reports "No models available". That is the remaining work.

---

## 2. What was measured, and must not be re-derived

Each line cost at least one failed run. They are the load-bearing facts.

### The agent directory is not the host's

`@box/pi` sets `PI_CODING_AGENT_DIR = ${{ storage.agent }}`, a folder that belongs to the box. The
pack copies `AGENTS.md`, `skills`, `prompts`, `themes`, `keybindings.json` and a filtered
`settings.json` — and **not** `models.json` or `auth.json`. `grep -c` on the pack: both are 0.

`settings.json` goes through a 13-key `keep` allowlist that drops `defaultProvider`,
`defaultModel`, `extensions` and `litellm-autodiscover`. The pack says why: *"Not the provider or
the model: the profile picks the provider."*

### A stand-in, not an environment reference

`models.json`'s `apiKey` and `auth.json`'s `key` hold the literal string
`pi-central-box-standin`. **Measured:** with that literal and the variable `ABSENT` from the
environment entirely, pi lists 26 models and the requested one.

An `$ENV_VAR` reference also works, but needs the route's value to survive into the agent's
environment — a second mechanism that failed repeatedly and cost most of a session.

### Three providers, three different routes in

| provider | where its models come from | how it gets into a box |
| --- | --- | --- |
| opencode-go-private | 26 declared in `models.json` | stand-in is enough |
| openrouter | **built into pi** (377, plus 38 from the catalog) — no `models.json` entry | it is named only in `auth.json`, so walk BOTH files to find providers |
| litellm | discovered at start-up by an extension | impossible as configured; pin with `api = "openai-completions"` and capture its models |

A hand-declared provider **without** `api` reports no models at all. That is one line and it
looks like a provider problem.

### The keychain reader must name the keychain FILE

`security` with no file consults the user-wide search list, which starts with
`login.keychain-db`. Two consequences, both observed: macOS puts a password dialog in front of
the lookup, and under a sandbox with no plist grant `security` falls back to `[login, System]`,
never sees the agent keychain, and returns *not found*.

The reader now defaults `file=${PI_CENTRAL_KEYCHAIN:-${HOME}/.agent/agent.keychain-db}`. The
test asserts the argv handed to `security`, because a positional file is the observable that
decides this. Falsified: restoring the unset default fails the named test and no other.

### Storage copies are taken once

An ordinary `[[storage.files]]` copy is taken **only when the target is absent**. A provider change
then keeps the first run's file and pi reports the new model as missing — silently. Both rows carry
`sync = true`.

### `box profile reset <name>` is the clean slate

It deletes a profile's storage but keeps the profile and its boxes. `--verify` runs it first, so a
stale file cannot be what a failure reports.

### A path-run profile cannot use a program plugin

That is C22 and it is why the example must be installed at `~/.strands/box/profiles/<name>/`.
`box profile show <path>` answers with usage text that reads like a bad argument.

---

## 3. What is next, in order

### 3.1 The backend — the actual Increment 9 gap

`box-backend.ts` renders a profile with `packs = []`. A real session therefore has no agent pack,
hence no `[env]` setting `PI_CODING_AGENT_DIR`, no storage directories, and no provider files.

Decide first, then implement:

1. **Where the projection is rendered.** Per session (fresh, slower) or per profile (cached, needs
`sync = true`). The example uses per-profile with `sync`; per-session is safer when a provider
changes mid-life.
2. **What it renders.** Two `[[storage.files]]` rows pointing at a generated `models.json` and
`auth.json`. The generator is `scripts/try-box-profile.sh`, which is a working reference — read
its `python3` blocks rather than reinventing them.
3. **Whether it also picks the pack.** `packs = []` is deliberate for the *confinement* backend,
which supplies its own `[agent] command`. A session that should run pi needs `packs =
["@box/pi"]`, which is a different shape and possibly a different backend name.

The test to write: render a session profile and assert it names the two storage rows and every
provider the host declares. It must be able to fail — remove a row and watch it fail.

### 3.2 Write C23

`docs/CONSTRAINTS.md` needs the provider-projection constraint. Suggested heading:

> **C23 — A boxed agent gets no provider of its own, so a session must project one**

State: the pack copies neither `models.json` nor `auth.json`; pointing at the host's agent
directory is refused because a storage source may not sit inside a write grant; therefore a
backend that renders a profile must also render both files, with a non-secret stand-in for every
provider it wants usable. Cite the measured 0-models cases (empty key, `!command`, missing `api`).

### 3.3 File the upstream reports

Against `github.com/strands-agents/box`, in this order of value:

1. **`@box/pi` cannot run a managed Pi install.** `tool.pi.root` is "the folder of the real
   executable" and the pack runs `<root>/cli.js`. npm puts `cli.js` there; the managed installer
   puts a `#!/bin/sh` launcher whose target folder carries the version, and Box does not discover a
   `#!` script as a tool program. Cross-reference #661.
2. **A profile's `[tool.<name>]` cannot satisfy `tool.<name>.root` used in the pack's own
   `[run]`.** `agent.command` is compiled from the pack before the profile's tool table applies.
3. **The pack should find OpenSSL's config beside whichever `node` it discovered.** A Homebrew node
   needs `/opt/homebrew/etc/openssl@N/openssl.cnf` granted, and the version is in the path.

### 3.4 The changelog and the docs

- `CHANGELOG.md`: one line per user-visible change, `([#N])` on the first line, reference block at
  the end. Rationale goes in commit messages, not here.
- `docs/PLATFORM-INDEPENDENCE.html`: its guarantee register has an **open** row for "a hand-written
  profile can start the agent under a shipped agent pack". It now holds for npm-installed pi.

### 3.5 Things deliberately not done

- **No profile ships.** `PI_CENTRAL_BOX_PROFILE` names one; a named-but-missing profile throws
  rather than silently reverting to the baseline.
- **No pack ships.** The backend renders `packs = []` and does not read packs.
- **The keychain plugin is not a default.** A secret source runs a host program, so absence must
  cost nothing. The default scheme stays `env://`.

---

## 4. Traps that cost the last session hours

Read this section before debugging anything.

- **An empty `apiKey` suppresses everything.** `auth.json` entry with `"key": ""` gives **0**
  models, not a fallback to `models.json`. A `!command` entry gives 0 in a box because the command
  cannot run. Both are silent.
- **`box run <profile> -- <ARGS>` APPENDS.** The agent command already starts pi, so `-- pi
  --list-models` passed pi a stray positional and it printed nothing. Write `-- --list-models`.
- **Keep the streams apart.** Box narrates its setup on stderr; merging them buries pi's one-line
  answer under twenty lines of policy paths.
- **A probe that masks a value cannot measure it.** `sed 's/=.*/=<present>/'` prints the same line
  for empty and full. Measure a LENGTH.
- **Do not run the host's `pi` to learn something.** It executes the `!security` commands in
  `auth.json`, which reach the login keychain. Ask the endpoint instead: `/v1/models`, one
  authenticated GET, ids only.
- **Verify the artifact, not the source.** A `sed` in the installer rewrote a line the reader does
  not contain, so a fixed source still installed the broken default. Grep what you install.
- **Command substitution strips trailing newlines.** `X=$(printf 'a\n\n')` loses them, and
  `extern "$X" 2>&1` captures only stdout. Prefer `foo 2>&1`.
- **`printf '%s\n'` inside a Python-raw-string heredoc becomes a literal newline.** Write the
  escape with an explicit `chr(92)`, or build the line in an array.
- **A captured row needs ONE pipe between provider and model.** `provider||model` puts the model
  in the context column and every row is dropped.

---

## 5. Files, and what each is for

| path | what |
| --- | --- |
| `scripts/try-box-profile.sh` | install + validate + verify; the working reference implementation (≈470 lines) |
| `examples/box-profile/{profile.toml,policy.dw}` | the example profile, with no machine-specific detail |
| `examples/box-secret-source/` | the keychain secret source and its 260-line README |
| `examples/box-secret-source/keychain/keychain-secret` | the reader; defaults to the agent keychain FILE |
| `packages/orchestrator/src/baseline-policy.ts` | `BASELINE_POLICY`, 19 denies + 1 allow, as code |
| `packages/orchestrator/src/policy-profile.ts` | reads the configured profile or the baseline; throws on a named-but-missing one |
| `packages/orchestrator/src/box-backend.ts` | **the gap** — renders `packs = []` |
| `scripts/check-profile-portability.mjs` | refuses machine-specific paths in the baseline |

The published example is a gist: <https://gist.github.com/sven1103-agent/114dc4cd285355243057af15d02c2346>

---

## 6. Reproducing the working local setup

```sh
sh scripts/try-box-profile.sh --verify     # install, validate, then ask pi in the box
PI_CENTRAL_BOX_PROFILE=pi-central-example npm run server
```

Expected: `PASS  every provider is reachable inside the box`, with a model count per provider and
no keychain dialog at any point.

## 7. What is known NOT to work

- **A managed Pi install** (`pi.dev/install.sh`) under `@box/pi`. npm-installed pi is required.
- **litellm discovery inside a box.** The extension is filtered out of `settings.json`; the models
  must be captured at install time.
- **A profile run by its path** with any program plugin. C22.
- **`npm run verify` from inside a sandbox**: one test shells out to `box`, which needs `~/.strands`.
  The operator's run is green.
