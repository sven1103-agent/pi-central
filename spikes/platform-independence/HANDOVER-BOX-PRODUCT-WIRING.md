# Handover — the Box platform works; connect Pi Central to the operator's profile

**Verdict:** stop changing profile generation. A real model has answered from inside Strands Box. The
next slice is product wiring: Pi Central must validate one operator-owned named profile and launch its
own remote procedure call (RPC) sessions under it, without rendering another profile and without falling
back to Safehouse.

**Continuation:** The named-profile launch path is wired. From a plain terminal, follow
[the Box launch instructions](../../docs/POLICY.md#choose-the-installations-sandbox), create a session
in a project, and send `Reply with the single word: ok`. Check the Inspector for **Strands Box**, the
profile name, accepted validation, and `box run <profile> -- --mode rpc`. A real model reply through
this path remains the acceptance check; the stub tests do not replace it. `npm run verify` now passes
in the agent sandbox with isolated Box test fixtures. Onboarding has since landed; drift reporting was
cut down to one claim — see section 8.

The original handover follows. Read these in order:

1. [ADR-0021](../../docs/decisions/0021-the-box-profile-belongs-to-the-operator.md) — the profile belongs
   to the operator; Pi Central points at it.
2. [C22 and C23](../../docs/CONSTRAINTS.md) — the Box and provider failures already measured.
3. This handover.
4. `packages/orchestrator/src/supervisor.ts`, around the unconditional `composePolicy(spec)` call.

The older [HANDOVER-BOX-LOCAL](HANDOVER-BOX-LOCAL.md) remains the experimental record. It contains
historical sections that describe states later disproved. Do not use its §3 as the continuation plan.

---

## 1. Repository state

- Branch: `spike/303-platform-independence`
- Draft pull request: [#320](https://github.com/sven1103-agent/pi-central/pull/320)
- The first real-call record: `f6ba8af`
- The model-selection fix immediately before it: `09caaea`
- Working tree at handover creation: clean before these documentation changes
- Branch relation when measured: 108 commits ahead of and 7 behind `origin/main`; do not rebase merely
  to make the number smaller.

Test state in the agent sandbox at handover creation:

```console
$ npm test
ℹ tests 2494
ℹ pass 2480
ℹ fail 3
ℹ skipped 11
```

The three failures are the existing Box-oracle tests that try to read `~/.strands` under a sandbox that
refuses it. They are not product failures. Run the Box files with a readable temporary home:

```sh
H=$(mktemp -d /tmp/fhXXXX)
mkdir -p "$H/.strands/box/external" "$H/.strands/box/plugins"
HOME="$H" node --test \
  packages/orchestrator/test/box-agent-projection.test.ts \
  packages/orchestrator/test/box-backend.test.ts \
  packages/orchestrator/test/box-profile-generate.test.ts \
  packages/orchestrator/test/cli-profile.test.ts
```

Do not run the entire suite under a fake `HOME`; unrelated sidecar, fleet and Model Context Protocol
(MCP) tests legitimately depend on the real home shape and fail there.

---

## 2. What is proven — no qualifier remains

On the operator's machine:

```console
$ box run pi-central -- -p "reply with the single word: ok"
ok

box: run b-a70c05c390afb825 ended
```

That one reply proves the complete platform chain:

| link | evidence |
| --- | --- |
| pi environment → projection | the generator read the real `~/.pi/agent` |
| projection → named profile | `pi-central profile init` wrote it once |
| named profile → Box accepts | `box profile show pi-central` resolved it |
| profile → boxed pi starts | `@box/pi` compiled the command; node read its granted `openssl.cnf` |
| route → gateway → credential | a phantom route substitutes only when the request carries Box's placeholder |
| model endpoint → answer | opencode returned `ok` |

The agent did not hold the real provider key. The two projected files contained the variable reference
`$OPENCODE_GO_PRIVATE_API_KEY`; Box put its own placeholder in that variable inside the workload and
substituted the host value at the gateway.

### Three failures that locate the layers

| message | layer that failed |
| --- | --- |
| `Proxy response (403) !== 200 when HTTP Tunneling` | the chosen host had no active route |
| `403 blocked by egress control` | the host route existed, but the request carried a literal instead of Box's placeholder |
| `400 "Model grok-4.6 isn't included in OpenCode Go."` | route and credential worked; the selected model was wrong |

A provider discussing a model is positive evidence: every layer before content worked.

---

## 3. Decisions the next slice must not reopen

### Operator ownership

- One named Box profile per installation, initially `pi-central`.
- Pi Central may generate it once, only when absent.
- Ownership transfers to the operator immediately.
- Pi Central never edits or silently regenerates it.
- Drift is reported, never repaired.
- Box is the validator: `box profile show <name>` is authoritative.
- Missing or invalid means launch refusal. Never fall back to Safehouse or direct mode.

### Profile shape

- A profile naming `@box/pi` must not name `[agent] command`; the pack supplies the command.
- Provider source files live under `~/.config/pi-central/box/<name>/`, outside Box home.
- `deny_write` takes existing folders, not files.
- Homebrew node may need `/opt/homebrew/etc/openssl@N/openssl.cnf` granted.
- Top-level TOML keys precede every table.
- `agent-args = ["--model", "provider/model"]` supplies the operator's first usable preference; an
  explicit command-line model still wins.

### Credentials and routes

- Both projected files use pi's `$NAME` interpolation, never a literal stand-in.
- Only a provider with an active route receives an `auth.json` credential entry.
- The same environment decides active routes and credentials.
- `secret.inject` defaults to `phantom`; a request must carry Box's placeholder.
- A provider key is a host-side concern. Never add it to Box `--env-pass`, which would deliver it to the
  agent instead of keeping it at the gateway.

### Command shape

The pack already starts pi. Correct:

```console
box run pi-central -- --mode rpc
```

Wrong:

```console
box run pi-central -- pi --mode rpc
```

Arguments after `--` are appended to the pack's agent arguments. This is why the successful prompt was
`box run pi-central -- -p ...`, not `-- pi -p ...`.

---

## 4. The product gap at handover

`Supervisor.start()` builds a `SessionSpec`, then does this unconditionally:

```ts
const policy = composePolicy(spec);
```

`composePolicy()` produces either direct pi or Safehouse. Later the supervisor appends sidecar, reload
and resume arguments, then starts `RpcProcess` from `policy.launch`.

At the time of handover, no product code:

- resolves the configured Box profile name;
- runs `box profile show <name>` in the session project;
- refuses a missing or invalid named profile;
- assembles `box run <name> -- --mode rpc ...`;
- reports the named profile and Box validation in the Inspector;
- invokes `generateProfile()` from the server or user interface.

The working Box code is therefore reached by the command-line generator and tests, not by a Pi Central
session.

### Do not wire the existing renderer into Supervisor

`makeBoxBackend(..., { use: "agent" })` renders a per-session profile. It was useful to discover the Box
dialect and still carries valuable tests, but ADR-0021 explicitly rejects that architecture. A named
profile is installation governance and shared storage. The continuation is a named-profile verifier and
launcher, not a call to `boxBackend.confine()` or `materialize()`.

---

## 5. First slice — launch a Pi Central RPC session under the named profile

### Step 1 — resolve the configuration name collision

This is the first code task, because one variable currently means two incompatible artifacts.

`policy-profile.ts` exports:

```ts
PROFILE_ENV = "PI_CENTRAL_BOX_PROFILE"
```

but `readShippedProfile()` interprets it as a Pi Central **JSON policy profile**, looking for
`~/.strands/box/profiles/<name>.json`. ADR-0021 and the working commands use the same environment name for
a Box **profile directory**, `~/.strands/box/profiles/<name>/profile.toml`.

Do not let one setting continue to mean both.

Recommended correction:

- reserve `PI_CENTRAL_BOX_PROFILE` for the bare Box profile name;
- rename the Pi Central JSON-policy setting to an unambiguous name such as
  `PI_CENTRAL_POLICY_PROFILE`;
- add an explicit installation-level sandbox selection to `Config`, preferably a discriminated union:

```ts
type SandboxInstallation =
  | { kind: "safehouse"; binary: string }
  | { kind: "box"; binary: string; profile: string };
```

A backend is an installation property, not a per-session preference. The existing explicit `direct`
mode remains the feasibility escape hatch and must stay visibly unconfined.

Migration and documentation are part of this step. Search `docs/POLICY.md`, examples and portability
checks for `PI_CENTRAL_BOX_PROFILE` before renaming anything.

### Step 2 — verify with Box, in the session directory

Before launch, ask the enforcing program:

```console
box profile show <name>
```

Run it with the session `cwd`. A Box profile's resolution is directory-sensitive, and Box refuses a home
folder or a profile whose project relationship is unsafe.

Requirements:

- fixed binary, fixed argv, no shell interpolation;
- capture stdout and stderr separately;
- on non-zero exit, return Box's refusal verbatim enough to act on;
- do not parse TOML or implement a competing schema;
- do not repair the profile;
- do not continue through Safehouse.

The repository invariant test forbids child-process `exec` calls in source. Use the existing spawn style.

### Step 3 — add one launch assembler

Keep the single-assembler property. The clean shape is one session-launch function that returns the
same `ComposedPolicy`/`LaunchSpec` shape for direct, Safehouse and named Box paths, rather than teaching
`Supervisor` to concatenate another command line inline.

For Box, the inner pi arguments are:

```console
--mode rpc [--name <name>] [--extension <path>]
```

and the wrapper is:

```console
box run <profile> -- <pi arguments>
```

Do not put the `pi` executable after `--`.

The supervisor's existing `#buildLaunch()` appends these pi arguments and they must remain after Box's
separator:

- `--mcp-config <file>`;
- sidecar prompt arguments;
- `--session <path>`.

The Inspector's `session.command` must continue to show the final argv actually spawned.

### Step 4 — preserve host-side secret resolution

The successful generated default used `env://`. Box reads that value from the environment of the **Box
host process**, not from the workload.

Current Safehouse launch uses a sanitized spawn environment. Do not accidentally reuse it unchanged for
Box and strip the provider variable before Box can read it. Conversely, do not forward the provider
variable into the workload.

This is the security question to answer in code and tests:

- Box process receives the host environment needed by the profile's secret sources;
- only non-provider session routing variables, if still required, may use workload delivery;
- provider secret names never appear in `--env-pass`;
- plugin-backed profiles need no key handling in Pi Central at all: Box runs the operator's host-side
  secret source.

A dock-launched app does not inherit a terminal's exported API key. That is not a reason for Pi Central
to become a vault. It is why operator-owned profiles may use Box plugins. The generated `env://` profile
is a quick-start default, not the final credential UX.

### Step 5 — state what actually launched

At minimum, the live session and configuration readout need:

- backend: Strands Box;
- profile name;
- Box validation: accepted/refused, with the last message;
- final command;
- limits from Box capabilities, including the absent unix-socket deny;
- no claim that Pi Central rendered or narrowed the operator's profile.

`backend-status.ts` currently accepts a `SandboxBackend`, which assumes a renderer. ADR-0021 says the Box
path no longer has one. Narrow or split that API rather than creating a fake renderer solely to satisfy
the old type.

---

## 6. Tests that make the first slice evidence

Add tests with plain-language names. At least these must exist:

1. **Named Box profile — a valid profile produces the exact RPC argv.**
   Expect `box run <name> -- --mode rpc`, with no `pi` positional.
2. **Missing Box profile — launch refuses and never invokes Safehouse.**
3. **Invalid Box profile — Box's own message reaches the caller.**
4. **Resume under Box — `--session` remains after the Box separator.**
5. **Sidecar under Box — MCP config and prompt args remain pi arguments.**
6. **Provider key containment — no provider variable appears in `--env-pass` or the agent's explicit
   environment.**
7. **Inspector truth — displayed command equals the argv passed to `RpcProcess`.**
8. **Backend selection — installation configuration chooses once; a session request cannot toggle it.**
9. **No fallback — a Box refusal starts neither Safehouse nor direct pi.**
10. **Architectural invariant — session argv still has one assembler.** Amend
    `packages/orchestrator/test/invariants.test.ts`; do not merely weaken its current assertion that the
    supervisor imports no backend interface.

Every new test needs its falsification in the test header or nearby comment. The repository norm is:
revert the fix, watch the named test fail.

The final manual acceptance is not `--list-models`. It is a Pi Central-created session in RPC mode that
answers a prompt while its displayed command begins with `box run <profile>`.

---

## 7. Second slice — onboarding in the app

The operator verified Box launch and reopening a stopped session. The operator has now also verified
the in-app onboarding end to end: a chosen profile is checked with Box, remembered for the
installation, applied to the running server, and a session starts under it — with no profile or
sandbox environment variable set.

The flow follows
[the dashboard setup instructions](../../docs/POLICY.md#create-the-first-profile-in-the-dashboard).
It records a choice per installation in `sandbox.json`, and applies it on the next start unless a
launch override is present. **First-run setup applies it immediately**, before any session exists,
so neither path needs a restart; switching an already-configured profile still takes effect on the
next launch, because it must not retarget sessions that are already running.

Two facts about the flow that are easy to get wrong again:

- it asks for **no project folder**. `box profile show` resolves a profile *for a directory*, so a
  check needs one; Pi Central supplies its own `box-profile-check` folder under the state root.
  Asking the reader turned a step with no alternative into a question they could not answer;
- a chosen profile is **checked on arrival**, because there is no other path from a choice to a
  session. A confirmation button there asked for approval of a step that could not be skipped.

The requirements this slice met:

1. a server operation reports whether the configured profile exists;
2. a missing profile offers the one-time generator; an existing one is used in place;
3. `generateProfile()` runs only after explicit confirmation;
4. the review shows providers found, active/inactive routes, selected model, target paths and notes
   before writing;
5. after writing, `box profile show <name>` runs and its verdict is shown;
6. an existing profile has no "regenerate" control.

The command-line path already exists:

```console
pi-central profile init [--name N] [--dry-run]
```

Reuse the generator, not its console formatting. The app needs structured data and a server operation;
it must not shell out to its own command-line interface.

Settings can save the selected profile name for the next launch. The profile itself stays read-only
in Pi Central; ADR-0021 rejects a policy editor in the app.

---

## 8. What happened to drift reporting, and why the list is gone

This section used to name five things to compare on every start: providers added or removed, a route
active or inactive, the preferred model, a projection-file digest, and Box's verdict. The list is
deleted rather than rescheduled, because the projection refresh (`box-projection-refresh.ts`) answers
four of the five at the moment they could first be wrong, and a digest of a file Pi Central rewrites
itself compares a number with itself.

| the old item | where it is answered now |
| --- | --- |
| provider added or removed | the refresh reads `~/.pi/agent` before EVERY launch, so the projection cannot be stale; `Changed` in Settings says whether that refresh moved anything |
| route active or inactive | `missingCredentials` names a routed provider whose variable is unset in the server's environment; `unrouted` names a provider with no `[egress]` route at all |
| projection-file digest | the projection is written by Pi Central, so a digest of it is a fact about its own last write |
| Box profile accepted or refused | the check on arrival, and the check button in Settings |

One claim survives, and it is the opposite of the deleted list: **the starting model is the one thing a
refresh cannot reach.** It is pinned into the profile as `agent-args` at creation (`models.json` cannot
express it, and the `@box/pi` pack drops the operator's `defaultModel`), the profile is never rewritten
by Pi Central, and the generation record does not carry it. So a reader who changes their Pi default
model later gets a boxed session that starts on the older model, with nothing on screen saying so.

That is a report and never a repair — the remedy is the operator opening their own profile — and it is
recorded as open work in section 10 rather than built here.

---

## 9. Files to open first

| path | why |
| --- | --- |
| `packages/orchestrator/src/supervisor.ts` | unconditional Safehouse composition and final argv append |
| `packages/orchestrator/src/policy.ts` | current direct/Safehouse assembler and `ComposedPolicy` shape |
| `packages/orchestrator/src/config.ts` | installation-level selection belongs here |
| `packages/orchestrator/src/policy-profile.ts` | the `PI_CENTRAL_BOX_PROFILE` JSON/Box name collision |
| `packages/orchestrator/src/box-profile-generate.ts` | write-once onboarding; do not turn into a session renderer |
| `packages/orchestrator/src/box-agent-projection.ts` | `$VAR`, active-route credentials and preferred-model logic |
| `packages/orchestrator/src/backend-status.ts` | readout currently assumes a rendering backend |
| `packages/orchestrator/test/invariants.test.ts` | currently forbids supervisor/backend wiring by design |
| `packages/ui/src/components/Settings.tsx` | later read-only installation/profile status |
| `docs/decisions/0021-the-box-profile-belongs-to-the-operator.md` | decision that rules out per-session rendering |

The existing `box-backend.ts` is a dialect laboratory and test fixture. Do not start there for product
wiring.

---

## 10. Known open work outside the launch slice

- Stale starting model (section 8) — **the next slice, and much smaller than the list it replaces.**
  The profile pins `agent-args --model` at creation and Pi Central never rewrites the profile, so a
  reader who changes their Pi default model later gets a boxed session on the older model, silently.
  Report it; never repair it.
- Provider discovery is **`models.json`, `auth.json` and `settings.json`, and nothing else**. The operator
  confirmed that boundary after a review of what the surface reads. One consequence is recorded rather
  than worked around: a provider whose models only an extension would discover can never appear, because
  the pack drops the extension that would run it — `litellm` on the operator's own machine is the worked
  example (no `baseUrl` in `models.json`, its base in `settings` under `litellm-autodiscover`, no models
  declared). `models-store.json` holds a catalogue that would close it and is deliberately **not** read, as
  is a `GET /v1/models` at setup time. Fixing that provider is the operator's, and is out of scope here —
  see C23 for why the projection cannot widen by itself.
- File the three upstream Box reports:
  1. `@box/pi` cannot run a managed pi install;
  2. a profile tool cannot satisfy `tool.<name>.root` used by a pack's `[run]`;
  3. `@box/pi` should grant the OpenSSL config beside the node it discovers.
- Live Linux session under the interface.
- GitHub identity push to the real remote.
- Resolve the retracted macOS primitive claim against an unstripped build.

---

## 11. Definition of done for the next agent

The next slice is done only when all of these are true:

- Pi Central, not a terminal command typed by the operator, starts an RPC session with
  `box run <configured-name> -- --mode rpc ...`.
- Box validates the named profile in the session directory before spawn.
- Missing or invalid refuses; no fallback process starts.
- A real prompt sent through Pi Central receives a real model reply.
- The Inspector reports the Box backend, the operator's profile name and the actual argv.
- No provider key is delivered into the workload or written to disk.
- Existing direct and Safehouse sessions keep their current argv.
- The architectural invariant still says there is one session assembler.
- `npm run verify` passes outside the known agent-sandbox denial, and the targeted Box tests pass with a
  readable temporary Box home.

That closes the product link. Onboarding and the stale-model report are separate slices; do not hide
them inside launch wiring.
