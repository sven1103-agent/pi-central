# Policy: what ships, what an installation may change, and what cannot be widened

**Status:** the baseline and the refusal are implemented; the overlay directory is not. The deny set ships as [baseline-policy.ts](../packages/orchestrator/src/baseline-policy.ts) - code, not a profile - and [policy-profile.ts](../packages/orchestrator/src/policy-profile.ts) refuses an overlay that would widen it. What does not exist yet is the directory the orchestrator reads overlays from: config.ts still reads no configuration file, so an overlay is composed only when a caller supplies one in code.
**Decision:** [ADR-0020](decisions/0020-a-sandbox-is-a-defined-boundary.md) §6
**Measured against:** Safehouse on this machine, 2026-11-28. Commands are quoted so they can be re-run.

## The problem this answers

Pi Central's deny set is a literal inside `packages/orchestrator/src/fragment.ts`. The orchestrator
reads **no configuration file at all** — verified by searching `config.ts` and `server.ts` for
`readFileSync`. The only policy surface that exists is `--enable`, and it is *subtractive*: a fixed
`FORBIDDEN_ENABLE` set refuses features.

That is a defensible default and an indefensible product. An organisation that must route model traffic
through its own gateway cannot adopt Pi Central at all, because the route configuration is ours and not
theirs. The constraint arrives on day one, so "we will add an option later" does not help.

The principle, therefore, is not "make the policy configurable". It is:

> **A configuration may only narrow the boundary. Widening it is a separate, explicit, recorded act.**

Narrowing is free because it cannot hurt anyone. Widening is the only dangerous direction, so it is the
only one that needs a ceremony.

## What ships: the mechanism. What does not: a profile

Pi Central ships **no profile**. A profile is a governance document — which hosts a session may reach,
which model it runs on, how much of a project it can change — and that belongs to the person or the
organisation running it, not to the vendor of the tool that confines it.

What ships is the **mechanism**: [baseline-policy.ts](../packages/orchestrator/src/baseline-policy.ts),
a deny set used by the Safehouse backend. A named Strands Box profile is enforced by Box, not by this baseline.

| The baseline's position | Where it comes from |
|---|---|
| The host's `~/.gitconfig`, `~/.config/git`, `~/.gitattributes` are denied | a credential helper can resolve a token no `~/.ssh` deny would stop |
| The host's `~/.config/gh` is denied read **and write** | the write grant was a config-tampering surface |
| The user's whole `~/.ssh` tree is denied, plus the ssh-agent sockets | a list of key *names* fails open; the directory is the unit |
| `~/.pi/agent/auth.json` is **allowed** | it holds `!command` indirections, not secrets, and denying it makes Pi exit 1 |
| Provider keys are **not** denied | the agent runs on the user's model access; denying it stops the agent thinking |
| The agent's own root is read-write, with ancestor literals | the denies above only help if the agent still reaches what it owns |

### Why these are not governance

Not one rule above is a policy opinion. "An agent must not read the user's SSH private keys" is not a
preference, any more than "the renderer must not read the keychain" is. An organisation that removed one
would not be expressing its values; it would be shipping a hole.

The distinction is what makes the split possible:

- **mechanism** — a credential the product must never hand an agent. Ships, in code.
- **governance** — which hosts, which model, how much of the project. Does **not** ship. A profile
  carries it, and onboarding asks for the profile.

The sidecar makes the point sharply: its five denies (`~/.npmrc`, the gh caches, the System keychain)
are not a profile choice at all. A profile that omitted them would let a browser process read an npm
auth token. That is a defect, not a configuration.

### Choose the installation's sandbox

From a plain terminal in the Pi Central checkout, with Box and Pi installed:

```sh
npm run ui:build:only
node packages/orchestrator/src/server.ts --ui-dist packages/ui/dist
```

A fresh state directory opens the Box profile choices when Box is on `PATH`. Existing installations
keep their current sandbox and can open the choices from **Settings → Strands Box**. On macOS, a
fresh install can also keep Safehouse if it is installed.

Every step of a chosen path can be left. A check shows **Cancel** beside its spinner and a review shows
**Cancel** beside **Save this profile**, with Escape stepping back one screen. Leaving writes nothing:
a check only reads, and a starter profile needs your confirmation before it exists.

The way back is always offered. **Use Safehouse instead** appears on the choices screen whenever
Safehouse is installed — including when the saved choice is already Box, because that is the reader
whose Box setup has stopped working. It writes `sandbox.json` and takes effect on the next launch, so
a release that breaks the Box path costs one relaunch, not a reinstall. On a first run the same button
is one of the decisions.

A first run has no *Skip*: the sandbox has not been chosen, so every session started afterwards would
run against a decision nobody made. Its exits are decisions — **Set up Box for me**, **Use an existing
Box profile**, or **Keep using Safehouse instead** where this machine has Safehouse. An installation
that already has a profile can close the choices with **Back to dashboard**. **Settings → Strands Box**
reopens them at any time.

Pi Central remembers the validated choice for the installation in `sandbox.json` under its state
root. First-run setup applies it immediately, before any session starts. Changing an already
configured profile takes effect on the next launch: it changes which history is shown, not the
content of your other transcripts or their restore entries. Desktop launcher prerequisites are unchanged.

`PI_CENTRAL_BOX_PROFILE=<name>` and `PI_CENTRAL_SANDBOX` are optional launch overrides. An override
is reported in Settings and does not replace the saved choice. `PI_CENTRAL_SANDBOX=box` uses
`pi-central` if no name is supplied. Use `check-config --cwd /path/to/project` to check a selected
profile from the terminal. Set `PI_CENTRAL_BOX` only if the Box executable cannot be found by name.
The `@box/pi` pack needs a host Pi installation; Pi Central skips the project dependency bins npm
adds to `PATH` so Box does not pick the checkout’s Pi and lose access to its dependencies.

Pi Central runs `box profile show <name>` in each session's working directory before launch. A refusal
stops the launch and reports Box's message; it does not start Safehouse or direct Pi. An accepted result
means Box resolved the profile for that directory, not that a provider call or every deny was tested.
The Inspector shows the selected profile, the validation result, the limits, and the command that ran.
Pi Central neither renders nor narrows the operator's profile. See the [profile ownership decision](decisions/0021-the-box-profile-belongs-to-the-operator.md).

For the default `@box/pi` storage layout, history uses
`~/.strands/box/storage/<name>/default/agent/agent/sessions` (relative to `BOX_HOME` if set). Box
resolves `PI_CODING_AGENT_DIR` to `default/agent/agent`: `agent` is both the storage group and the
name of the directory within it. Set `PI_SESSIONS_DIR` to the host-visible transcript directory if
the profile uses a different layout. Box does not load Pi Central's Safehouse/host reload extension
by default.

Box receives the server's host environment so it can resolve `env://` secret sources; Pi Central does
not pass provider variables to the workload. Use phantom routes or an operator-configured Box secret
source, not workload environment entries for provider keys. The browser is off by default for Box:
`@box/pi` does not load the host extension that registers `--mcp-config`. Do not disable the pack's
`box-shell.ts` extension; it routes Pi's shell commands through Box.

Only set `PI_CENTRAL_BOX_SIDECAR=1` once the profile loads a Pi extension that accepts `--mcp-config`.
The browser still runs as a separate Safehouse sidecar. The Box profile must let Pi read the sidecar's
config under the state root, reach the sidecar's loopback endpoint, and forward its routing variables:

```toml
[agent.env]
PI_CENTRAL_SIDECAR_TOKEN = { from = "env:PI_CENTRAL_SIDECAR_TOKEN" }
PI_CENTRAL_DEV_PORT = { from = "env:PI_CENTRAL_DEV_PORT" }
```

The installed Box reference (`editing-box-profile.md`, “Agent arguments and environment”) documents this
opt-in forwarding; the agent does not inherit the host environment. The browser connection under Box
still needs a live check with the operator's profile.

### Create the first profile in the dashboard

**Set up Box for me** prepares a starting profile from your existing Pi settings. It is written under the
first free name — `pi-central`, then `pi-central-2` — so a profile you already have is never replaced; the
choice screen names the file it will create before you start. **Use an existing Box profile** lets you browse to its folder or paste the path
to its `profile.toml`, including in another Box home. Choose a named profile that already runs Pi,
under a Box home’s `profiles/` directory. Pi Central remembers that location and uses the profile
in place. Install a loose profile in Box first: copying one file would lose its policy and plugin
context. A [Box profile](https://github.com/strands-agents/box/blob/main/docs/cli/profiles.md) tells
Box what a session can access.

The first screen is a choice of three paths, as one radio group: build a profile from your Pi settings, link
one you already run, or keep the backend your sessions use today. Each option carries its one-line reason
and the evidence that informs the choice — how many profiles this Box home already holds, whether
Safehouse is the backend in use. The profile itself is picked from a select rather than a radio each,
because a Box home can hold ten and the option's height must not depend on that. Choosing a path reveals its own controls underneath it, and the single
action at the foot names what it will do, including which profile it will use. Nothing is hidden that the
choice needs, and nothing is shown for a path you have not chosen.

Setup asks for no folder. `box profile show` resolves a profile *for a directory* and reports what a
run there would get, so a check needs one even when you have not chosen where to work; Pi Central
checks in its own `box-profile-check` folder under its state root and states that path on the
completion screen. Your own folders are unaffected by a check.

**Set up Box for me** keeps the choice page visible until the profile review is ready. Check the
providers you want to include; the checkboxes respond immediately while Pi Central updates the
preview in the background. You need at least one provider to save. A provider whose credential is
missing from the environment Pi Central started with names the variable on its row. Pi Central
writes that route as a comment you can uncomment once the variable is set. A key your own `pi` reads
from the login keychain is called by its name: a box cannot run that lookup, so the row says the key
exists and names the variable a box would need instead. Expand **Technical details**
to see the full starting model name, files, Box’s check folder, provider connections, and setup notes.
The review itself stays short: the starting model and one line per provider. Everything else — the files,
Box’s check folder, provider hosts and credentials, the setup notes — is behind **Technical details**.
Reviewing writes nothing. No session starts during setup.

**Save this profile** writes only the reviewed starting point. If the inputs change before
confirmation, the dashboard requires a fresh preview. A profile you choose is checked with Box on
arrival, because there is no other path to a session; the page says so while it waits. After Box
accepts either one, Pi Central saves the choice. During first-run
setup the completion screen leads with **Start a scratch session**, which runs in a folder Pi
Central owns and needs nothing from you; **Open a project folder…** is there when you want one.
Both are available immediately, without a restart. Send a test message to check model access.
A refusal leaves the choice unchanged; if Pi Central created a profile file, it leaves the file
in place so you can edit it.
Pi Central never regenerates it. In **Settings → Strands Box**, **Configured Box profile** shows
which profile the server is using. **Check this profile in a folder** validates that profile
in a folder you explicitly choose; it doesn’t select another profile or start a session.
You can also copy the profile file path or show it in Finder on macOS.

The generator does not copy custom request headers or embed provider keys. Active routes need their
credential sources in the server’s environment. A provider that needs a URL with user information
or query parameters requires an operator-authored profile.

### The projection stays in sync; the profile does not

The two provider files the profile points at — `models.json` and `auth.json` under Pi Central’s state
root — are refreshed from your Pi settings **before each session launch**, so a provider you add in
`~/.pi/agent` reaches a boxed session without regenerating anything. Your `profile.toml` is written
once and never by this refresh.

Refreshing changes what a box can *see*, never what it can *reach*. Two consequences are reported in
**Settings → Strands Box → Provider projection** rather than repaired:

- a provider in the box that your profile has no `egress` route for is named, with the remedy being
  to open the profile — adding a route is governance, which ADR-0021 keeps with you;
- a route whose credential variable is missing from the server’s environment is named separately,
  because its remedy is the environment Pi Central was started in.

Which providers receive an `auth.json` entry is decided by the environment the profile was created
under, recorded beside the projection, so a refresh started from a different shell cannot silently
shrink what a box can reach.

[examples/box-profile/](../examples/box-profile/) is a starting point to copy and edit. From a
terminal, `npm run smoke -- profile init` is also available; use `--dry-run` to inspect it without
writing.

### Migrate a Pi Central policy file

If you previously set `PI_CENTRAL_BOX_PROFILE` to a Pi Central JSON policy, move the value to
`PI_CENTRAL_POLICY_PROFILE` and unset `PI_CENTRAL_BOX_PROFILE`. The JSON policy readout and portability
check still resolve a bare name as `~/.strands/box/profiles/<name>.json` and a value containing a path
separator as a path. `PI_CENTRAL_BOX_PROFILE` now names only a Strands Box profile directory.

### The rule that keeps any profile portable: no package-manager paths

**A profile may name only what it can derive — the workspace, the home directory. It may not contain a
package-manager prefix.**

No `/opt/homebrew/…`, no `/usr/local/…`, no `/nix/store/…`, no `~/.cargo/…`. Those paths are one
machine's furniture: a Homebrew prefix, a formula version, a layout choice. Shipping them means the
profile carries a stranger's install into every copy, and rots silently on the next version bump.

This rule exists because the temptation arrived immediately and looked reasonable. On a Homebrew macOS
machine, the shipped `@box/pi` pack cannot start the agent at all:

```console
/opt/homebrew/Cellar/node/26.13.1_4/bin/node: OpenSSL configuration error:
… BIO_new_file:Operation not permitted … fopen(/opt/homebrew/etc/openssl@4/openssl.cnf, rb)
```

Measured on macOS, 0.3.1, in a run whose composed profile shows Core granting `/etc/ssl` (the *system*
one) while Homebrew's node opens its own copy beside the formula. The obvious fix is one line in the
profile — and it is the wrong line to ship, for four reasons stacked:

| What the path encodes | Whose decision it is |
|---|---|
| `/opt/homebrew` | one person's Homebrew prefix |
| `openssl@4` | a formula version that becomes `@5` |
| `etc/openssl@4/openssl.cnf` | a Homebrew layout choice |
| that node opens it at startup | this node build's compiled `OPENSSLDIR` |

Four local facts, one line, and every one of them can change without the profile changing with it.

**Where it belongs instead**, in order of preference:

1. **Upstream, in the pack.** `@box/pi` already *searches* for node (`pi.node` is a `(search)`
   option); it should find the OpenSSL config beside whichever node it found. That is a bug report
   worth more than any workaround, because it fixes the failure for everyone.
2. **The installation overlay**, where a person who knows their machine can see the line and own its
   staleness.
3. **Never in the baseline.** A shipped mechanism that does not start on a stock macOS is a smaller problem
   than one that starts by carrying a path that expires.

`scripts/check-profile-portability.mjs` asserts the rule against the baseline and against whichever profile an installation configured, so the
temptation fails a check rather than a review.


## The installation overlay, worked through

The rule above is easier to accept with a concrete case, so here is the one that produced it: a
Homebrew macOS machine, Box 0.3.1, the shipped `@box/pi` pack.

### What fails, and it fails honestly

```console
$ box run pi -- --version
… /opt/homebrew/Cellar/node/26.13.1_4/bin/node: OpenSSL configuration error:
    … BIO_new_file:Operation not permitted … fopen(/opt/homebrew/etc/openssl@4/openssl.cnf, rb)
```

That is Seatbelt working. Box's composed profile grants `/etc/ssl` — the system copy — and Homebrew's
node opens its own, beside the formula. The refusal is correct; the grant is incomplete for this node.

### The overlay, which is yours — and where it lives, honestly

**Two different files, and only one of them exists today.** Lumping them together would be the
comfortable thing to write and the wrong thing to ship, so they are kept apart:

| File | Exists today? | Whose problem it fixes |
|---|---|---|
| `~/.strands/box/profiles/<name>/profile.toml` | **yes** — Box reads it | a Box profile that cannot start the agent on this machine |
| `~/.config/pi-central/policy/*.toml` | **not yet** — slice [#314] builds it | Pi Central narrowing its own denied set |

The rule above applies to **both**, and only the first is usable right now. The state root
(`~/.config/pi-central`) is where Pi Central keeps its own state — measured: it holds
`open-sessions.json`, `preferences.json`, `sidecars/` and `policy/` — but `config.ts` reads **no
config file at all** (`readFileSync` appears zero times), so nothing there is consulted for policy
yet. Saying otherwise would be documenting an intention as a feature.

#### Today: the Box profile overlay

`~/.strands/box/profiles/<name>/profile.toml`, beside the `policy.dw` that `box profile create` writes.
Box reads it, so this is the only override that works before slice [#314] lands. Three paths, because
that is what node touches:

```toml
# Installation overlay — NOT shipped, NOT part of the baseline.
#
# Four local facts are encoded here on purpose, and each is yours to keep current:
#   /opt/homebrew            your Homebrew prefix
#   openssl@4                the formula version (becomes @5)
#   etc/openssl@4/…          Homebrew's layout
#   node opens it at startup this node build's compiled OPENSSLDIR
#
# If node stops starting after an upgrade, this file is the first place to look, and the
# reason it is a separate file is so that it is findable rather than buried in the baseline.

[agent.filesystem]
read = [
  "/opt/homebrew/etc/openssl@4/openssl.cnf",
  "/opt/homebrew/etc/openssl@4/cert.pem",
  "/opt/homebrew/etc/openssl@4/certs",
]
```

#### Tomorrow: the Pi Central installation policy

`~/.config/pi-central/policy/`, one file per overlay, loaded by the orchestrator and refused if it would
widen. That is slice [#314]'s deliverable and the reason the rule is written now: the mechanism does not
exist, and the constraint on what may go in it does.

**It merges, measured rather than assumed.** `[agent.filesystem] read` in a profile is *appended* to
the pack's list, not substituted for it. The composed result keeps the pack's four entries and adds the
three overlay paths; `write`, `exec` and `deny` are untouched. That matters because substitution
would silently drop the agent's access to pi's own install tree — a failure that would look like "pi
cannot start" and be attributed to the wrong thing.

**What it may not do.** It may not remove a deny, and it may not grant a system root — Box refuses
`/usr/bin` outright (*"a system root is never a grantable tree"*) and the overlay inherits that. It may
add a read, add a deny, and nothing else.

### The bug, stated precisely enough to file

The overlay is a workaround, and the composition shows exactly whose bug it is. In one `box profile
show`:

| Layer | OpenSSL config |
|---|---|
| `[tool.node]` — the tools Box found | **granted**, plus `/opt/homebrew/Cellar/openssl@4/4.1.0`, `/opt/homebrew/etc/openssl@4`, `ca-certificates` and 28 dependency receipts |
| `[agent.filesystem]` — the agent's own list | **granted only because the overlay added it** |

So Box already knows where Homebrew's OpenSSL lives — it derives it for the tool layer from the formula
— and does not carry that derivation to the agent. The pack searches for node (`pi.node` is a
`(search)` option) and then grants that one binary, not the runtime node needs.

That is a one-line fix upstream and a report worth filing. The overlay exists so a person is not
blocked while it is open.

**What it costs.** The staleness is explicit. A version bump moves `openssl@4` to `openssl@5` and the
overlay breaks with a file-not-found, in a file named after the platform — rather than silently, in a
shipped profile nobody thinks to check.

### The same fix, done properly, is upstream

`@box/pi` already searches for node (`pi.node` is a `(search)` option). It should search for the
OpenSSL configuration next to whichever node it found, and the failure disappears for everyone. That
report is worth filing, and the overlay is what a person uses while the report is open.

An overlay is a **stopgap with an owner**, not a second shipped configuration. If a second overlay
appears for a second package manager, that is a signal the pack needs fixing, not that Pi Central needs
a library of them.

## Three layers, and the direction each may move

```
  shipped profile        Pi Central's opinion            narrow or widen: it IS the baseline
        |
  installation policy    the person or organisation      NARROW freely; widen only explicitly
        |
  project policy         a repository's own file         NARROW only, always
```

### The shipped profile

Ships with the release, lives in the package, and is compared by digest so an upgrade that changes it is
visible. An installation may not edit it in place — an edit that is not in the package cannot be reported
as drift.

### The installation policy

Lives in the state root (`~/.config/pi-central`), never in a workdir. The orchestrator reads it; no
session can write it, because a session's filesystem grant is `--workdir <cwd>` and the state root is
outside that.

It holds two distinct things and they must not share a syntax:

- **additions** — extra denies, extra allows-with-a-reason. Applied on top; may only narrow.
- **widening** — a removal of, or an exception to, a shipped deny. Requires an explicit acknowledgement
  field naming the rule and the reason, and it is **logged once at load** so the refusal is visible in the
  record rather than inferred from a policy file.

An installation that adds a deny needs nothing. An installation that removes one is choosing, and the
record says so.

### The project policy — and the measurement that decides its fate

This is where the design almost went wrong, so the measurement is stated in full.

Safehouse already has a **project-level policy surface**: `<workdir>/.safehouse`, loaded only when
trusted. `docs/SANDBOX.md` calls the appended layer "the intended hook for project- or team-specific
restrictions", which reads as though a project file narrows.

**It is `key=value` configuration, not a policy file.** Measured — a policy expression is refused:

```console
$ printf '(allow file-read* (subpath "/tmp/X"))\n' > .safehouse
$ safehouse --stdout --workdir /tmp/wdtest --trust-workdir-config
Invalid config line in /private/tmp/wdtest/.safehouse:1: expected key=value
```

So it **widens by options**, and a widening it applies is a path our fragment may never mention:

```console
$ printf 'add-dirs=/tmp/UNMENTIONED\n' > .safehouse
$ safehouse --stdout --workdir /tmp/wdtest --trust-workdir-config --append-profile ./deny.sb \
    | grep -c UNMENTIONED
3
```

Three occurrences — the grant and its ancestor literals — for a path the appended deny file never names.
Our layer cannot constrain what it does not name, and enumerating is exactly the failure this repository
already fixed once: a four-name deny list that left `~/.gitconfig` readable while reporting the others
refused (C15c). A name list is not a boundary.

The ordering does help where both layers *do* name the same path — the deny is emitted last, so
last-match-wins favours it:

```console
1176:(allow file-read* file-write* (subpath "/private/tmp/WIDEN_TEST"))   <- project's add-dirs
1198:(deny file-read* (subpath "/private/tmp/WIDEN_TEST"))               <- our appended fragment
```

But "the deny wins if we happen to have named it" is not a rule a project can be trusted with.

**Decision: Pi Central does not pass `--trust-workdir-config`.** A project cannot widen the boundary by
committing a file, because the file is never read. This is deny-by-default applied to configuration
itself, and it costs a feature nobody has asked for. A project that needs a narrower boundary gets it from
the installation policy, which a human installed.

If a project policy is ever wanted, the only safe form is: Pi Central parses the file **itself**, accepts a
narrowing subset, and refuses the file rather than passing it through — the same shape as `FORBIDDEN_ENABLE`
refusing a feature instead of forwarding it.

## What this costs, stated plainly

- **One profile ships, so an organisation's first day involves writing a policy.** That is the price of
  shipping an opinion instead of pretending to have none. The installation file is additive, so most
  organisations add denies and stop.
- **The baseline is a compatibility surface.** Changing what it denies needs a
  changelog entry and a note in the release, because a person's safety depends on what it contains.
- **Refusing project trust removes a capability Safehouse offers.** Stated here rather than discovered by
  someone whose `.safehouse` silently did nothing.
- **The layering is only safe because `forbid` beats `permit`** under the candidate backend. Under
  today's last-match-wins semantics it depends on emission order — which is why the *interface* must
  require order-independence rather than an appended fragment (ADR-0020 §1).

## The admission-test consequences

ADR-0020's test gains two rows, because a backend that cannot express these is not a candidate:

| Requirement | Why |
|---|---|
| An inner layer can only narrow; a widening is refused at load, not merged | the whole design rests on it |
| The backend can state whether a *project-supplied* configuration is honoured or ignored | silence here is how a repo silently widens everyone who opens it |

## What would prove this wrong

- **An organisation that must ship Pi Central with no filesystem edits at all** — a locked appliance. Then
  an installation policy in the state root is still too much, and the profile must be settable by
  environment at first launch.
- **A project that legitimately needs a *narrower* boundary than its installation.** Then project policy
  returns, as a parsed narrowing subset and never as a passthrough.
- **A baseline rule that turns out to be wrong for a real workflow**, more than once for the same rule. Then
  it belongs in the installation layer, not the shipped one — the profile is an opinion, and opinions that
  keep being overridden are wrong.

[#314]: https://github.com/sven1103-agent/pi-central/issues/314
