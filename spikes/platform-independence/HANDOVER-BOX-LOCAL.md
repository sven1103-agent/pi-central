# Handover — Box support, local setup and the experimental record

> **Continuation moved:** read
> [HANDOVER-BOX-PRODUCT-WIRING.md](HANDOVER-BOX-PRODUCT-WIRING.md) next. The platform chain now ends in
> a real model reply. This file preserves the measurements and failed states that got there, including
> historical sections whose claims were later disproved. In particular, do not continue from §3 and do
> not wire the per-session renderer into `Supervisor`; ADR-0021 says the named profile belongs to the
> operator.

Written over the session that took the Box example from "does not work" to "works on this machine",
and found, on the way, that the **product** does not do any of it yet.

For the historical measurements, read this with `docs/CONSTRAINTS.md` C22 and C23.

---

## 0. The chain is proven end to end

**29 November, on the operator's machine: `pi-central profile init` wrote a profile, and a real prompt
inside the box returned a real answer.**

```console
$ box run pi-central -- -p "reply with the single word: ok"
ok
```

That is the whole chain, and no step of it was hand-assembled:

| # | link | what proved it |
| --- | --- | --- |
| 1 | pi environment → provider projection | the projection walked the real `~/.pi/agent` |
| 2 | projection → profile TOML | `profile init` wrote the file once |
| 3 | profile → Box accepts it | `box profile show` resolved it |
| 4 | profile → boxed `pi` starts | the pack compiled argv, node got its `openssl.cnf` |
| 5 | route → gateway → real credential | the gateway substituted the key for its placeholder |
| 6 | **a model answered** | **the reply `ok` came back from opencode** |

Links 5 and 6 are one claim and were never provable apart: the gateway substitutes a credential *only*
on a request that carries its placeholder, so a request that reaches the model necessarily carried the
substituted key. The agent still holds nothing — `auth.json` in the box says
`"$OPENCODE_GO_PRIVATE_API_KEY"`, a variable name, and the value lives in the host shell for the length
of the run.

### How it got there: three refusals, each hiding the next question

Worth keeping because every one of them was green in the unit tests:

| the message | what it actually meant |
| --- | --- |
| `Proxy response (403) !== 200 when HTTP Tunneling` | no route for the host pi chose (defect 6) |
| `403 blocked by egress control` | route fine, credential was a literal instead of the placeholder (defect 7) |
| `400 "Model grok-4.6 isn't included in OpenCode Go."` | route and credential fine, **model** wrong (defect 8) |

The third is the one that mattered: a 400 naming a model is proof that everything in front of the model
worked. Only once the credential arrived could the provider say anything about content.

---

### The earlier reading of the same run, kept because it was the state of things

**`box run pi-central -- --list-models` listed every model the host has.** A single path covered pi
environment → provider projection → profile → Box → boxed pi → route, with nothing hand-assembled.

```console
$ node packages/orchestrator/src/cli.ts profile init
pi environment  /Users/sven1103/.pi/agent
                opencode-go-private  (declared, 26 models, opencode.ai)
                openrouter  (builtin, 0 models, openrouter.ai)
profile         ~/.strands/box/profiles/pi-central/profile.toml

$ box profile show pi-central
✓ Resolves for this directory
  packs     @box/pi 1, @box/base 1, @box/node 1
  copy ~/.config/pi-central/box/pi-central/models.json -> agent/agent/models.json (will copy)
  copy ~/.config/pi-central/box/pi-central/auth.json   -> agent/agent/auth.json   (will copy)
  drops    defaultModel, defaultProvider, …, extensions, litellm-autodiscover

$ box run pi-central -- --list-models     # all models listed
```

**`--list-models` alone proves nothing about reachability.** It asks the agent what providers it has in
its own configuration; it sends no request. That distinction cost three more rounds to learn, and it is
the general lesson of this document: a green model list cannot distinguish a profile that can send from
one that only looks complete.

### The eight defects this chain found, none of them by a test

Each was found by running it, which is now the argument for `box run` being part of acceptance rather
than a later step:

| # | what it was | what it cost |
| --- | --- | --- |
| 1 | `generateProfile` had no caller, and no command | `box: no profile named pi-central … isn't a starter` |
| 2 | `deny_write` took files; it takes folders only, checked against disk | the profile was refused outright |
| 3 | one route with an unset variable aborts the **whole** run | `credential setup failed: … OPENROUTER_API_KEY` |
| 4 | a Homebrew `node` dies at startup without its `openssl.cnf` granted | `BIO_new_file:Operation not permitted` |
| 5 | a profile that names the agent pack must not name a `command` | two spellings, one silently crippled |
| 6 | every provider was credentialed, including ones whose route was commented out | `Proxy response (403) !== 200 when HTTP Tunneling` — naming no host |
| 7 | every credential was a literal, and a `phantom` route refuses a request without its placeholder | `403 blocked by egress control` |
| 8 | a boxed pi had no model preference, so it took the first model the file listed | `400 "Model grok-4.6 isn't included in OpenCode Go."` |

Eight defects, found by running it, while 2,480 tests passed. The count is the argument: the suite was
green for every one of them, because none of them was a broken function — each was a wrong belief about
what another program does.

### Defect 8, and the three fixes that had to arrive before it was visible

Each earlier 403 hid the next question. Only once the credential arrived could the provider say anything
about *content*, and what it said was that the model was wrong.

The pack's `keep` allowlist drops `defaultModel` and `enabledModels` — deliberately, because a pack
profile usually has one provider pack that names its own model. `@box/pi` names none, so a boxed pi
falls back to **the first model its provider file declares**. On this machine that is `grok-4.6`, which
opencode's own list includes and opencode does not serve.

The repair uses `agent-args`, a documented top-level profile key, to pass `--model`. It appends after the
args the pack compiled and before the operator's own `--` arguments, so an explicit choice on the
command line still wins. The model itself is the operator's: the **first entry of their `enabledModels`
for a provider that has an ACTIVE route**, never a model the generator picked. With no usable
preference the generator writes nothing and says so, because a guess in this key is exactly what failed.

### Defect 7, and why both files had to change

A route's `secret.inject` defaults to `phantom`. Box's own `egress.md` for v0.3.3 says what that means in
one line: the gateway *"adds the credential only to a request that carries the placeholder, and refuses
any other request to the destinations."* (read from
`gh api repos/strands-agents/box/contents/docs/user/egress.md?ref=v0.3.3`, not from a docs site) A refusal is an HTTP 403 whose body says `blocked by egress control`
— shaped like a provider error, which is why it first read as one.

The projection wrote the literal `pi-central-box-standin` into both `models.json` and `auth.json`. That is
a value the agent **sends**, so no request carried the placeholder and every request was refused.

pi's own schema makes the repair one word: `apiKey` takes *"Literal key, \"$NAME\" environment
interpolation, or \"!command\" output"*. `$OPENCODE_GO_PRIVATE_API_KEY` resolves to whatever Box put in
that variable — the placeholder — and the gateway substitutes the real key on the wire. The agent still
holds nothing, which is the property the whole projection exists to keep.

**Why the earlier `--list-models` success did not catch it, and why that matters more than the fix:**
`--list-models` reads configuration and sends nothing. The script that produced it,
`scripts/try-box-profile.sh`, wrote the *same literal* — it was never wrong, it was never exercised. A
check that cannot fail is not evidence, and a model list is not a route.

### Defect 6, in full, because it is the one no test could have found

The generated profile routes only the providers whose credential variable is set; the rest are written
as commented-out tables. But the projection credentialed **every** provider in `auth.json` with the
stand-in, and that is not a harmless extra — a credential is what pi resolves a model *against*.

pi's resolution has four steps, and step 3 is *"the first provider in the built-in
`defaultModelPerProvider` map that has credentials, else the first available"*. `openrouter` is in that
map; `opencode-go-private` is not. So the stand-in on an **unrouted** openrouter won the pick, the
session reached `openrouter.ai`, found no route, and the box's proxy answered:

```console
Connection error.: Proxy response (403) !== 200 when HTTP Tunneling (UND_ERR_ABORTED)
```

Box's own `@box/pi` pack says what that means, and it is easy to miss: *"A refusal looks like an
ordinary error: Permission denied, Operation not permitted, a program that does not start, or a
**connection that fails or returns 403**."* A 403 from a box profile is the box refusing a destination,
not the provider refusing a key.

**Measured both ways, by building two agent directories by hand and reading which port pi dialled:**

| agent dir | credentialed providers | port dialled | conclusion |
| --- | --- | --- | --- |
| buggy | opencode-go-private, openrouter, litellm, llama.cpp | **18082** (openrouter) | the unrouted provider won |
| fixed | opencode-go-private only | **18081** (opencode) | the routed provider won, real 401 arrives |

**The fix is that one environment decides both questions** — which routes are active and which
providers hold a credential. `models.json` still declares every provider, because a model list is not a
claim about reachability: dropping the unrouted provider's models would hide that the profile is one
*route* short rather than one *provider* short.

**Why no test caught it:** every assertion about the projection asked what it *contains*. None asked
what it *grants*. The test that now exists asks the second question by name.

---

## 1. The one-paragraph status

`sh scripts/try-box-profile.sh --verify` passes on the operator's machine. A Strands Box profile
installs, validates, and a boxed `pi` lists **all three** providers this machine uses —
opencode-go-private (26 models), openrouter (415, built into pi), litellm (5, listed by its
endpoint). No real credential enters the box: every provider holds the 22-byte literal
`pi-central-box-standin`, and Box substitutes the real key at the gateway, read from the macOS
agent keychain by a host program that names the keychain FILE and so never touches the login
keychain.

**The product now renders that shape, in two pieces, and Box accepts it.** `box-backend.ts` gained a
second profile shape — `use: "agent"` — that names `@box/pi`, an `[agent.filesystem]` table, the storage
directory, and the two `[[storage.files]]` rows; `box-agent-projection.ts` derives what those rows hold
from the host's own `models.json`, `auth.json` and `settings.json`, with a non-secret stand-in for every
provider and one `[egress.<provider>]` route each. Seventeen tests, each load-bearing one falsified, and
the one that asks Box to read the result passes.

**The measurement that shape needed, and the correction it forced:** a profile naming the agent pack must
NOT name a program. Box refuses `command = ["pi", "${{ root }}/cli.js"]` with *"agent.command.0 = "pi" is
not an absolute path"*, and accepts `command = ["pi"]` while then running pi with none of the arguments the
pack had added. Silence is the only correct answer, and this document claimed the opposite for a day.

**What is still not done:** nothing launches it. `policy.ts` remains the one place a session command line
is built, so this is a renderer reached by tests and `backend-status.ts`, not by a session.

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

### 3.1 The backend — DONE (the agent shape)

`box-backend.ts` now renders TWO shapes, and the choice is explicit rather than a default:

| shape | what it renders | for |
| --- | --- | --- |
| `confined` | `packs = []`, its own `[agent] command = ["node"]` | the spike's ported shape, unchanged |
| `agent` | `packs = ["@box/pi"]`, `[agent.filesystem]` (no command — the pack compiles it), `[storage] directories`, two `[[storage.files]]` rows, one `[egress.<provider>]` per provider | a session that runs pi |

`makeBoxBackend(interpreter, { use: "agent", agent: { projection: { agentDir } } })`. The projection
itself is `packages/orchestrator/src/box-agent-projection.ts` — pure, two file reads, a non-secret
stand-in in both files, and a route per provider. `materialize` writes `models.json` and `auth.json` into
`<state>/<id>.d/` and replaces a token in the text with that absolute path, so `confine` stays pure.

Four decisions, and the reason for each:

1. **Per session, not per profile.** The projection is derived from the host's files at render time, so a
   provider added mid-life appears at the next session. The rows still carry `sync = true`, because a
   second run of the same profile must not keep the first run's copy.
2. **Both files, not `models.json` alone.** A provider named only in `auth.json` is one whose models pi
   carries itself (openrouter: 377 built in). Walking `models.json` alone loses it silently.
3. **A pack profile must NOT name a program.** This was wrong here for a day, and Box corrected it:
   `packs = ["@box/pi"]` with no `[agent]` table is ACCEPTED (the pack's `[run]` compiles node,
   pi's cli.js, box-shell.ts and the run's profile path); `command = ["pi"]` is accepted and drops
   every one of those arguments; `command = ["pi", "${{ root }}/cli.js"]` is REFUSED —
   `agent.command.0 = "pi" is not an absolute path`. Only sub-tables like `[agent.filesystem]` may
   sit beside a pack, and their grants append to the pack's. See C23 for all three refusals.
4. **`materialize` writes the provider files and rewrites the row's source.** The source is an absolute
   host path, which is the shape measured to work; the folder is id-suffixed so two sessions in one state
   directory cannot overwrite each other.

`packages/orchestrator/test/box-agent-projection.test.ts` is the test that was asked for, and each
load-bearing assertion was falsified: delete the `auth.json` row and two tests fail; keep the host's
`apiKey` and the no-secret test fails; drop a route and four fail, the Box one among them.

**The sandbox limitation, worked around:** the tests that ask Box to read a rendered profile fail
under the sandbox with `cannot read ~/.strands/box/external: Operation not permitted` — the C1 denial §7
records for `npm run verify`. `HOME=/tmp/fakehome node --test …` with an empty
`.strands/box/{external,profiles,plugins}` underneath runs them for real, and that is how the three
refusals in C23 were measured. **As of 29 November the agent shape is validated:** Box accepts the
profile the backend renders — `box profile show --full` resolves the pack, the appended grants and both
compiled route permits per provider — and the test that asserts it passes, so it no longer needs an
operator's machine to say so.

### 3.1b The first-run generator — DONE, and the two dead ends it found

`packages/orchestrator/src/box-profile-generate.ts` writes `~/.strands/box/profiles/pi-central/`
once, from the pi environment on the machine, and never again. `box profile show pi-central`
accepts the output; `--full` expands both routes into their connect and request permits.

**Two dead ends, so the next session does not walk them:**

1. **`box profile show` needs a PROJECT working directory.** Run from a temp home it answers
   *"/private/tmp is your home folder (or holds it), and box won't hand an agent your whole home"*.
   `cwd` must be a project folder, not the home and not a parent of it.
2. **`box run` cannot bind its broker socket under this sandbox.** It reaches *"starting workload"* —
   policy installed, discovery complete, tools resolved — then fails with *"bind the broker socket:
   Operation not permitted"*. A trivial two-line profile fails identically, so the wall is the
   sandbox and not the profile. **The end-to-end `box run` with a real session is still unproven by
   anyone**, and it is one command outside a sandbox.

### 3.2 Write C23 — DONE

`docs/CONSTRAINTS.md` has C23, extended this session with the second profile shape — and corrected,
because it had claimed a pack profile must carry `[agent] command`. All three refusals are measured and
in the table there now.

### 3.3 File the upstream reports — NOT DONE

Unchanged from the list below. None of the three was filed.

#### The three reports, in the order they are worth filing

Against `github.com/strands-agents/box`:

1. **`@box/pi` cannot run a managed Pi install.** `tool.pi.root` is "the folder of the real
   executable" and the pack runs `<root>/cli.js`. npm puts `cli.js` there; the managed installer
   puts a `#!/bin/sh` launcher whose target folder carries the version, and Box does not discover a
   `#!` script as a tool program. Cross-reference #661.
2. **A profile's `[tool.<name>]` cannot satisfy `tool.<name>.root` used in the pack's own
   `[run]`.** `agent.command` is compiled from the pack before the profile's tool table applies.
3. **The pack should find OpenSSL's config beside whichever `node` it discovered.** A Homebrew node
   needs `/opt/homebrew/etc/openssl@N/openssl.cnf` granted, and the version is in the path.

### 3.4 The changelog and the docs — changelog DONE, guarantee register NOT DONE

- `CHANGELOG.md` has one line for the boxed session's provider projection.
- `docs/PLATFORM-INDEPENDENCE.html`: its register still has an **open** row for "a hand-written profile
  can start the agent under a shipped agent pack". It now holds for npm-installed pi, and the row was
  not edited.

### 3.5 Things deliberately not done

- **No profile ships.** `PI_CENTRAL_BOX_PROFILE` names one; a named-but-missing profile throws rather
  than silently reverting to the baseline.
- **No pack ships.** The backend names `@box/pi`, which is the box's, not ours.
- **The keychain plugin is not a default.** A secret source runs a host program, so absence must cost
  nothing. A rendered profile's routes use `env://`, the one scheme that needs no program (C22); an
  installation with a vault edits a named profile of its own.
- **The backend is not wired into `policy.ts`.** `box-backend.ts` is still reached by its tests and by
  `backend-status.ts`, not by a session launch. Wiring the second backend into a real session is a
  separate slice, and it needs the `agent` shape validated by Box on the operator's machine first.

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
| `packages/orchestrator/src/box-backend.ts` | the two profile shapes: `confined` (`packs = []`) and `agent` (`@box/pi` + projection) |
| `packages/orchestrator/src/box-agent-projection.ts` | the projection: which providers a box gets, and the stand-in replacing every credential |
| `packages/orchestrator/test/box-agent-projection.test.ts` | 16 tests, the falsifications beside the assertions they protect |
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
