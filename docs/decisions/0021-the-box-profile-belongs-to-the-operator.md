# ADR-0021 — The Box profile belongs to the operator, and Pi Central only points at it

- **Status:** Accepted
- **Date:** 2026-11-29
- **Opened by:** issue [#310], spike [HANDOVER-BOX-LOCAL](../../spikes/platform-independence/HANDOVER-BOX-LOCAL.md)
- **Related:** ADR-0020 (a sandbox is a defined boundary), [C22](../CONSTRAINTS.md) (a path-run profile
  cannot name a host program), [C23](../CONSTRAINTS.md) (a boxed agent gets no provider of its own),
  US-P7 in [USER-STORIES-9](../USER-STORIES-9.md), issue [#314] (the profile *is* the policy)
- **Amends:** ADR-0020's assumption that Pi Central **renders** the profile a session runs under

## Context

ADR-0020 sized the port as "one boundary implemented against one backend, and a second backend you can
write behind the interface". The backend was written, it renders a Box profile Box accepts, and that
turned out to answer the wrong question.

The question was never *"can Pi Central render a profile"*. It is **"who decides what a session may
reach"**, and that is a governance question whose answer is not Pi Central's. [POLICY.md] states it for
Safehouse: what ships is the *mechanism*, and a profile is the layer above it. The same must hold for a
backend that runs a **self-contained document** — which is what a Box profile is.

### What a Box profile actually is, measured

Five measurements against box 0.3.1 decide this record. Each one removed an option.

| measurement | consequence |
| --- | --- |
| A profile in a writable project directory is refused: *"is in the project … which the agent can write; keep the profile and its policy files outside the project, or in its `.box` folder"* | Pi Central cannot drop a rendered profile beside a session's state the way it writes a Safehouse fragment |
| `[profile] name` is bound to its directory: the same name anywhere else is refused with *"belongs to ~/.strands/box/profiles/<name>/profile.toml; give this profile another `[profile] name`"* | a profile is identified by **where it lives**, not only by what it contains |
| two different projects using the same `[profile] name` resolve to the **same** storage: `…/storage/<name>/default` | one profile is one agent directory, shared across every project |
| changing `[profile] name` in one directory produces a different storage directory | …and a second profile is a second agent directory — separate history, settings, skills |
| a **plugin** (`plugins = ["keychain"]`) is accepted in `~/.strands/box/profiles/<name>/` and refused in a path-run profile | [C22] is a property of *how a profile is named*, not of the backend |

The third and fourth together mean: **a profile is not a per-session artifact.** It is an installation's
governance, with one identity and one agent directory behind it.

## Decision

**The Box profile is authored and owned by the operator. Pi Central verifies it and launches under it.**

1. **Pi Central renders no Box profile.** Its entire role is: state which profile is configured, ask
   `box` whether that profile is valid, and run the session under it.
2. **One profile per installation, to start.** Named by configuration; a per-project profile is a later
   increment, because each one is a separate agent directory and that is a consequence a user must be
   told rather than discover.
3. **The profile is validated by Box, not by us.** `box profile show <name>` is the only oracle that
   matters, and its refusal — verbatim — is the message the user sees. A schema of our own would be a
   second opinion that could disagree with the program that enforces it.
4. **Pi Central writes exactly one profile, once, at onboarding** — and only when none is configured
   yet, and only from the pi environment it can read read-only. A file Pi Central creates is not a file
   it edited: ownership transfers at creation, and the generator stamps the file saying so.
5. **After that, Pi Central never writes to it.** When the projection stops matching the machine's pi
   environment — a provider added, a key moved — Pi Central **reports the drift** and opens the file.
   It does not regenerate, because regenerating is writing, and a silent repair of a governance
   document is exactly the failure this record exists to prevent.
6. **A session's isolation does not depend on a toggle.** A profile named but absent, or present and
   invalid, **refuses at launch** with Box's own message. It never falls back to the shipped default,
   for the same reason [C10]/ADR-0020 refuse an unsupported platform rather than degrading.

### What ships

A **sensitive default**: a profile that runs `pi` under `@box/pi` with the deny set this project holds
today and a provider projection generated from the machine's own pi environment. A route is active only
when its source is available to the generator; every other discovered route is written as a commented
record with the instruction that activates it. The projected credential is `$VAR`, never a literal:
Box provisions its own placeholder in that variable and substitutes the real host value at the gateway
([C23]).

The generator also names the operator's first preferred model on an active provider. The pack drops pi's
`enabledModels`; leaving the choice implicit made pi take the first model in `models.json`, which the
provider listed and did not serve.

The default is not special. Once written, it is the operator's file and the same rules apply to it.

## Consequences

- **The interface's second backend loses a member.** `SandboxBackend.confine()` exists to *render* a
  policy. For Box, there is no policy to render: the profile already contains one, and Pi Central reads
  it rather than composing it. What remains is `launch()` — `box run <name> -- …` — plus a validation
  step and a `[[filesystem]]`/route **readback** for the status a user sees. This is a real narrowing of
  ADR-0020's interface, and pretending otherwise would keep a renderer alive that nothing should call.
- **A user cannot get a weaker boundary from Pi Central**, because Pi Central never writes one. A user
  can weaken their own boundary by editing their own file — which is their governance decision, visible
  in Box's output, and not something a product should be able to prevent.
- **The refusal-to-fall-back rule is load-bearing.** With a profile the user owns, "the box could not
  start" and "we used something else instead" must stay different outcomes.
- **Drift is reported, not repaired.** A user who adds a provider and sees a stale projection must be
  told where the file is. The alternative — a background rewrite — would mean a governance file changed
  without a person deciding it.
- **Per-project governance is deferred**, and its cost is now known: a second agent directory.

## Alternatives considered

**Pi Central renders the profile per session** (what the backend was built to do, and what ADR-0020
assumed). Rejected on the measurements above: a rendered profile cannot live beside the session, cannot
be named, therefore cannot carry a plugin ([C22]), and a per-session profile is a per-session agent
directory — which is not what "one installation, one governance structure" means.

**Pi Central parses the operator's profile and narrows it.** Rejected because it cannot work: narrowing
requires understanding, and a profile is a document with tables we would not model. A narrowing pass
that silently dropped an `[agent.ingress]` it did not recognise would be a boundary rewritten by
inattention.

**Ship a policy editor in the UI.** Rejected: a second writer of a security artifact, and the file's
provenance becomes unanswerable. The UI shows what is configured and what Box said about it; the file is
where intent is expressed.

**Regenerate on drift, with the user's approval at each step.** Rejected for now, not forever: it is
writing, and it would need an answer to "what if they declined once" that this record does not have.

## What would change this

A Box release that made a profile's storage key settable independently of `[profile] name`, or that let
a profile live in a run-owned directory. Either would make a per-session profile coherent, and this
record's first consequence — that the backend renders nothing — would need revisiting.

[C22]: ../CONSTRAINTS.md
[C23]: ../CONSTRAINTS.md
[POLICY.md]: ../POLICY.md
[#310]: https://github.com/sven1103-agent/pi-central/issues/310
[#314]: https://github.com/sven1103-agent/pi-central/issues/314
