# AGENTS.md

## The changelog is a summary, not a transcript

**One line per change, and the issue number it addresses.**

```markdown
### Fixed

- Open sessions are reopened at the next start, in their recorded directories and modes ([#185]).
- A process that never started no longer makes shutdown wait forever ([#185]).
```

Then one reference block at the end of the file:

```markdown
[#185]: https://github.com/sven1103-agent/pi-central/issues/185
```

### The rules, precisely

1. **One line per change.** Not one paragraph per change, and not one section per thought. If a
   change needs two lines, consider whether it is two changes.
2. **Reference the issue** with `([#N])` when one exists, placed on the bullet's **first** line —
   `scripts/changelog-links.test.mjs` only scans lines that start with `- `, so a reference on a
   continuation line reads as an undefined number and fails the check.
3. **No rationale, no history, no measurements, no falsification lists.** The changelog answers
   *"what changed between these versions"*. It does not answer *"why is it like this"*.
4. **No bare `#N`.** Always `[#N]` plus a definition, and the definition must point at the **kind**
   of object the number actually is (`/issues/` for an issue, `/pull/` for a PR). GitHub serves
   `/issues/N` for a pull request too, so a wrong kind still clicks through.
5. **Reference-style links, never inline.** Inline URLs pushed entries to 325 characters.

### Where the reasoning goes instead

Everything the changelog is not allowed to contain is still worth writing down — just elsewhere:

| What | Where |
| --- | --- |
| Why the change is shaped this way | the **commit message** |
| A decision with lasting architectural weight | a new **ADR** in `docs/decisions/` |
| A hard limit discovered by breaking it | **`docs/CONSTRAINTS.md`** (C1–C24) |
| How a defect escaped and what now prevents it | the **test's own header comment** |

The commit message is the natural home for a paragraph like *"the worker applied the inverse of the
server's rule…"*. 

---

## Also worth knowing before you start

- **Read `docs/CONSTRAINTS.md` first** (C1–C24). Most "obvious" designs are ruled out there, and the
  constraint usually explains why in one paragraph.
- **`npm run verify` must pass** (typecheck + tests + doc references + version agreement + the docs
  site build). Adding a `[#N]` definition without a reference, or a reference without a definition,
  fails it.
- **A new test must be able to fail.** This repository's norm is to state the falsification: revert
  the fix, watch the named test fail. A test that passes either way is not evidence.
- **Do not write comments that restate the code.** The existing comments explain decisions and
  measured failures; match that density, and put a paragraph-long explanation in the commit message
  rather than above a ten-line function.
- **Never state the current version in prose**, and never a version in a README. `npm run
  check:version` enforces it — point at `docs/RELEASING.md` instead.
- **One writer per working directory.** Do not run Pi Central from a checkout an agent is editing;
  see [docs/DOGFOODING.md](docs/DOGFOODING.md).

---

## Version control and GitHub
- Make a PR body concise. Reference the issue if one exists. State the motivation shortly, key changes and list relevant observations

---

## External sources, and which claim rests on which

This project's most-repeated failure is a **quotation becoming a premise**: a sentence in someone
else's document gets written into ours as fact, and then a design is built on it. It has happened
three times — the Safehouse-only constraint, the "pi doesn't run on Linux" line, and the
`sandbox_init` claim that ADR-0020 had to retract.

The mitigation is to name where each external fact came from, and to prefer, in this order:

1. **A measurement on this machine**, recorded with the command and its output.
2. **The installed package's own files** — a `plugin.toml`, a shipped `README`, a `--help`.
3. **The upstream repository at a known commit**, read through `gh`.
4. **Upstream documentation as rendered on a website.** Last, because a docs site is the form that
   goes stale silently, and it is the form the retracted claim came from.

### Strands Box — the sandbox backend

| What | Where |
| --- | --- |
| Source of truth for behaviour | <https://github.com/strands-agents/box> — read `gh api repos/strands-agents/box/contents/<path>?ref=<ref>` |
| Installed package (what actually runs) | `$(dirname "$(command -v box)")/../Caskroom/box/*/resources` on Homebrew; `harness/box-package.sh` finds it |
| Shipped secret sources, to copy | `<resources>/plugins/1password/`, `<resources>/plugins/aws-secrets-manager/` |
| The plugin contract, authoritative | <https://github.com/strands-agents/box/blob/main/docs/cli/plugins.md> and `plugins-reference.md` beside it |
| Reading a token from a vault | <https://github.com/strands-agents/box/blob/main/docs/cli/profiles.md#read-a-token-from-your-vault> |
| A plugin's worked example | `<resources>/plugins/1password/plugin.toml` plus its README — the shipped copy, which is what actually runs |
| Constraint and policy vocabulary | `<resources>/policies/`, `<resources>/packs/*/pack.toml` |
| What an agent reads to build a profile | `box help agent` — but see C22 first: it fails inside a sandbox |
| Upstream docs | <https://strandsagents.com/docs/user-guide/box/> — treat as a hint, not evidence |

**Two facts measured against box 0.3.1 that the website does not say plainly**, and both shape what
Pi Central can ship:

- A profile that **runs by its path** cannot name a host program: no `[options] <plugin>.path`, no
  inline `[secret-source.<scheme>]`. Box refuses with *"a profile file that runs by its path chooses
  no program that runs outside the box"*. Pi Central renders a profile and hands Box its path, so a
  **plugin-based secret source can never live in a rendered profile** — it needs a named profile in
  `~/.strands/box/profiles/<name>/`.
- `plugins = [...]` is a **top-level** key. Written after any `[table]` header, TOML sinks it into
  that table and Box reports it as an unknown key in `[agent.filesystem]`.

Two more, from the plugins page, and both change how a profile is written:

- **A plugin is not a pack.** Every program a pack names runs INSIDE the box; a plugin names a program
  that runs on the host, outside it, with the operator's sign-in. That is why only a profile may list
  one — and why C22 follows from it.
- **There are two route shapes.** `[egress.<name>]` with `secret.ref` adds a destination your
  profile owns; `[egress.<name>.secret]` with `ref`/`env` overrides the secret of a route a
  PACK already declared. Writing the second as the first replaces the pack's destinations rather than
  adding to them, and the session then reaches no host at all.

`scripts/check-profile-portability.mjs`, `packages/orchestrator/test/keychain-secret-source.test.ts`
and `examples/box-secret-source/` carry all of it.

### Safehouse — the backend that runs today

| What | Where |
| --- | --- |
| Installed script (the sanitized environment list, `env -i`, and `--env-pass` semantics) | `command -v safehouse`, read directly — its behaviour is a shell script, so it is readable where Box's is a binary |
| Generated policy, to diff against a feature flag | `safehouse --stdout --workdir <dir> [--enable=<feature>]` |
| Upstream | <https://github.com/sven1103-agent/safehouse> (if this project's fork) — confirm before citing |

### Pi (`@earendil-works/pi-coding-agent`)

| What | Where |
| --- | --- |
| Behaviour under an empty agent directory | measured: an empty `auth.json` plus `ANTHROPIC_API_KEY` produced a real API call — see `spikes/platform-independence/KEYCHAIN.md` |
| Precedence between a `!command` key and a route's environment variable | recorded in `KEYCHAIN.md`; **this is the fact the keychain deletion depends on**, so re-measure before relying on it again |
| Installed package | `node_modules/@earendil-works/pi-coding-agent` for the pinned devDependency; `command -v pi` for the runtime |

---

## When a source and this repository disagree

In descending order of authority, and no exceptions:

1. **A measurement recorded here**, with its command and output.
2. **This repository's ADRs and `docs/CONSTRAINTS.md`** — because each one cites the measurement it
   rests on.
3. **The installed package's files**, read on the machine in question.
4. **Upstream documentation.**

A disagreement between 2 and 4 is not a tie to be settled by whichever is longer: it is a note in
`docs/CONSTRAINTS.md` and, if it changes a design, an amendment to the ADR that made the claim.
