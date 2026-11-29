# Handover: the platform-independence spike, ready for a fresh session

**Read this first. It is short on purpose.** Then open
[INCREMENT-9-PORTABLE.md](../../docs/INCREMENT-9-PORTABLE.md) for the work itself.

One line: **the macOS-only coupling is a backend swap, not a re-architecture** — the decision is
accepted, the Linux measurements are done, and the remaining work is ordinary code behind an
interface that is now specified.

---

## What this branch is

`spike/303-platform-independence`, tracking issue
[#303](https://github.com/sven1103-agent/pi-central/issues/303). It carries **no TypeScript source
changes** — only documents, `node` scripts, and workflow files. That matters: CI has never run on
this branch, because `ci.yml` triggers on pushes to `main` and on pull requests, and there is no PR.

So "CI is green" is not available as evidence here. What *is* available:

```bash
npm install          # ← required; this checkout has no node_modules
npm run verify       # typecheck + tests + doc references + version agreement
```

The three checks that run without a compile step were run and pass on this branch:

```console
check-docs: all references resolve (69 Markdown files checked)
check-version: OK — the manifests and the lockfile agree, no prose or README claims
check-profile-portability: OK — 13 shipped paths, none naming a package manager
```

(The version is deliberately not repeated here. `check-version` forbids stating it outside
`package.json` and the changelog — it failed this document when it did, which is the check working.
Run `pi-central --version` if you need the number.)

---

## Where the reasoning lives

Do not re-derive any of this from pack READMEs. That is how the spike's two wrong answers were
produced; each document below exists because a measurement replaced a quotation.

| Question | Document |
| --- | --- |
| What the boundary **is**, and what a second backend must provide | [ADR-0020](../../docs/decisions/0020-a-sandbox-is-a-defined-boundary.md) — **Accepted**, interface in four parts |
| What was measured, with runs and verbatim output | [RESULT.md](RESULT.md) |
| The boundary's shape, layer by layer | [BOUNDARY.md](BOUNDARY.md) · [DOGWOOD-VS-SBPL.md](DOGWOOD-VS-SBPL.md) |
| Why the keychain is **deleted**, and in what order | [KEYCHAIN.md](KEYCHAIN.md) |
| How to re-run any of it | [VERIFYING.md](VERIFYING.md) |
| The shipped policy, and who may widen it | [POLICY.md](../../docs/POLICY.md) |
| Hard limits discovered by breaking them | [CONSTRAINTS.md](../../docs/CONSTRAINTS.md), C1–C21 |
| The epic and the stories | [INCREMENT-9-PORTABLE.md](../../docs/INCREMENT-9-PORTABLE.md) · [USER-STORIES-9.md](../../docs/USER-STORIES-9.md) |
| The visual guide | [PLATFORM-INDEPENDENCE.html](../../docs/PLATFORM-INDEPENDENCE.html) |

---

## Settled — do not re-litigate

Each has a runnable check or a recorded run.

| Settled | Evidence |
| --- | --- |
| The agent **does** start inside a box on Linux | `box run pi -- --version` → exit 0, `1.7.0` — run 46132761583 |
| A started box **refuses** a connection to an ungranted unix socket | control CONNECTED / boxed REFUSED — run 46152475032 |
| Filesystem denies on Linux are **mount-view overmounts**, not rules | same run; exact paths only, path must exist at launch |
| The wrapper does **not** corrupt the JSONL stream | 1 frame in → 1 parseable line out; polluting control DETECTED — run 46242102670 |
| Broad exec is **provenance**, not a hole | in-grant program RAN, outside-grant refused — runs 46165953581 / 46166089099 |
| Box **starts on macOS**; C1/C1a is the outer Seatbelt nesting only | run 46240712203 |
| A shipped profile may name **only** what it can derive | `scripts/check-profile-portability.mjs`, wired into `verify` |
| The policy is configurable **downward only** | `POLICY.md`; a widening is refused, not merged |
| **ACP is discarded** as a harness-swap strategy | it would replace the kernel boundary with a client-side gatekeeper |

---

## Open, in the order that unblocks the rest

**Four issues are open in milestone #9.** Four slices landed in this session and are struck through below, so the table records what closed as well as what did not. The next action is the first row.

| Next | Issue | Why it is next |
| --- | --- | --- |
| **Retire the keychain, in the right order** | [#309] | The interface has landed and the box has no keychain source. A **deletion**, and order-sensitive: deleting before `auth.json` stops carrying `!security` command-keys loses provider keys silently. |
| **`capabilities.ts` survives its subject** | [#311] | Independent, and local: remove the keychain finding, keep the other four and their tests. |
| The GitHub identity survives the port | [#313] | Measured: `@box/gh` sends no token for git over HTTPS, so the token stays a file. |
| Which primitive confines on macOS | [#315] | Last because nothing is blocked on it, first in importance because it is the one row that reads *retracted*. Needs an unstripped build. |
| ~~The backend interface~~ | [#308] | **Done.** The type and the admission test; a weak backend is refused. |
| ~~The policy, only downward~~ | [#314] | **Done.** `policies/solo.json` ships, and an overlay that would widen is refused at load. The overlay *directory* is still to come: `config.ts` reads no file. |
| ~~A machine says what it is running~~ | [#312] | **Done.** `--check-config` states the backend, its limits, and what nobody asked. |
| ~~The Linux backend~~ | [#310] | **Written, not proven live.** `box-backend.ts` renders a profile **Box accepts** on this Mac, and a socket deny is refused by design rather than dropped. Missing: one run on a Linux host — a session confined, and a path outside it refused beside a permissive control. |

Two of these are worth keeping straight. The Linux backend is not blocked on a decision any more, and not
blocked on code: it is blocked on evidence only a Linux host can produce, and this repository refuses to
fake it. And the keychain is the only remaining DELETION, which is why it is first — the smallest change
with the largest silent failure.

### The one claim that was retracted

ADR-0020 originally said Box *drives `sandbox_init`*. It does not follow from the binary: the symbol
appears once in the containment trampoline, as an error string (`!sandbox_init returned error code`),
with no bare symbol and no `sandbox_init_with_parameters`. The ADR now says *"reports a macOS kernel
backend; which primitive it calls is not established"*, and [#315] tracks settling it.

**Do not let this reappear as fact.** It is the spike's most-repeated failure mode: a quotation becoming
a measurement becoming a design premise.

---

## Environment traps, each of which has cost time already

- **`npm run verify` cannot run without `npm install`.** With no `node_modules`, `tsc` resolves to a
  stray global 4.6.2 and reports `target`/`verbatimModuleSyntax` errors that look like broken
  configuration. They are not; they are a wrong compiler.
- **`box run` cannot start anything on this machine.** It fails at broker-socket bind or at the
  profile read — C1/C1a, the same nesting failure the ADR records. Linux and boxed measurements go to
  the hosted runner; do not read a local refusal as a finding.
- **`pi` is aliased** in the interactive shell to `~/.config/sandbox-exec/run-sandboxed.sh`, which
  hides from `command -v` and produces that EPERM. Use the absolute path
  `/Users/sven1103/.pi/agent/bin/pi`.
- **Use `macos-15`, never `macos-14`.** macos-14 is never allocated to this repo: the job "cancels" in
  the same second with `runner_id 0` and zero steps, which reads as a failure and is not one.
- **`box profile create --force` resets `profile.toml` to the template**, silently wiping hand edits.
  Verify with `box profile show pi --full | sed -n '/^\[agent.filesystem\]/,/^\[tool\./p'`.
- **`timeout` does not exist** on this macOS shell. Hold stdin open with `sleep` instead.
- **A probe arm may be a syntax error and print the same answer in both arms.** It has happened twice.
  Run both arms locally before shipping, and keep a permissive control beside every confinement claim.

---

## Running the probe

```bash
gh workflow run platform-independence-probe.yml
gh run watch
```

Two jobs: `pi-in-a-box` (Linux ARM64) and `macos`. The canonical copy is
`harness/linux-probe.yml`; `.github/workflows/platform-independence-probe.yml` must stay byte-identical,
asserted by `harness/check-probe-installed.sh` on every push. **Edit the canonical one, then copy** — not
the other way round.

The probe **reports, it does not gate**: five of its outcomes are not "the framing is fine", and a red
step would not distinguish them.

---

## The next session's first three actions

1. `npm install && npm run verify` — establish a green baseline before touching anything.
2. Read ADR-0020's interface section (four parts) and [#308]'s acceptance criteria together. The issue
   asks for what the ADR specifies; if they disagree, the ADR is the decision and the issue is wrong.
3. Write the interface **with a deliberately weak backend as a test case**, so the check can fail — a
   backend that reports a deny it does not enforce must be rejected by the suite.

[#308]: https://github.com/sven1103-agent/pi-central/issues/308
[#309]: https://github.com/sven1103-agent/pi-central/issues/309
[#310]: https://github.com/sven1103-agent/pi-central/issues/310
[#311]: https://github.com/sven1103-agent/pi-central/issues/311
[#312]: https://github.com/sven1103-agent/pi-central/issues/312
[#313]: https://github.com/sven1103-agent/pi-central/issues/313
[#314]: https://github.com/sven1103-agent/pi-central/issues/314
[#315]: https://github.com/sven1103-agent/pi-central/issues/315
