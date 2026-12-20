---
reader: >-
  someone deciding which backend confines their sessions, who has just met the
  "How should Pi Central sandbox your sessions?" screen, or whose Box profile is being refused.
type: >-
  How-to guide (problem-oriented).
rests-on: >-
  `packages/orchestrator/src/config.ts` (`bootSandbox`, `resolveSandboxInstallation`,
  `sandboxSelection`), `packages/orchestrator/src/sandbox-choice.ts` (`readSandboxChoice`,
  `saveSandboxChoice`, `freshSandboxInstallation`), `packages/orchestrator/src/cli.ts`
  (`profileCommand`, `checkConfig`), `packages/orchestrator/src/named-box.ts`
  (`validateNamedBoxProfile`), `packages/orchestrator/src/box-profile-setup.ts` (`facts`,
  `operate`), `packages/orchestrator/src/box-profile-generate.ts` (`profileFileFor`,
  `boxProfilesDir`, `generateProfile`), `packages/orchestrator/src/box-profile-selection.ts`
  (`freeProfileName`), `packages/orchestrator/src/backend-status.ts` (`limitsOf`),
  `packages/ui/src/components/BoxProfileSelectionPage.tsx` (the three paths, every label),
  `packages/ui/src/components/BoxProfilePanel.tsx` (the review and the refusal screen),
  `packages/ui/src/components/BoxProjectionPanel.tsx` (the projection report),
  `packages/ui/src/components/Settings.tsx` (`SECTIONS`, the `Strands Box` pane),
  `packages/ui/src/components/Inspector.tsx` (the `Mode` chip and the Box rows), ADR-0020,
  ADR-0021, [`docs/POLICY.md`](../../../docs/POLICY.md).
---
# Your sandbox: choosing the boundary around a session

*Every session runs inside a boundary. This page is how you choose which program draws it, and what to do when it
refuses.*

A session is a real `pi` process, and Pi Central puts it inside a sandbox that grants its own working directory and
very little else. The program that draws that boundary is the **backend**, and there are two.

| Backend | Platform | Where it stands |
| --- | --- | --- |
| **Strands Box** | macOS and Linux | The one that stays. First-run setup leads here, and it is what the product is built around. |
| **Agent Safehouse** | macOS only | A fallback. **It is removed in the next minor release.** Keep it only until you have a Box profile working. |

You do not have to decide this before you can use the product: a fresh install asks once, and the answer is
remembered for the installation rather than for the browser you happened to be using.

## 1. See which one you are on

Three places say it, and they read the same fact:

- **The startup banner.** A Box installation prints
  `sandbox: Strands Box — <profile> (validated per session directory)`; a Safehouse installation prints a
  `policy profile:` line instead; an installation that has not chosen yet prints
  `sandbox: choose an installation sandbox in the dashboard before starting a session`.
- **The `Session` panel** (the `◉` in the right-hand bar). Under `Isolation`, the `Mode` row is a chip reading
  `Strands Box` or `Safehouse`. A Box session adds `Profile`, `Validation` and `Limits` rows beneath it.
- **Settings → Strands Box**, which exists once this installation has a profile, a saved choice, or a saved choice
  of kind Box.

The saved choice lives in `sandbox.json` under Pi Central's state directory. It records the backend and, for Box, a
**profile name** — never the policy, the credentials, or a path to a binary.

## 2. Choose, on the first run

A fresh installation with Box on its `PATH` opens a screen headed **How should Pi Central sandbox your sessions?**
with the line `Box limits what a session can reach on your machine.` Beneath it are up to three options, and each
one carries its reason:

| Option | What the screen says it does |
| --- | --- |
| **Set up Box for me** | `Builds a profile from your Pi settings. You review it before anything is written.` |
| **Use an existing Box profile** | `Links a profile you already run. Pi Central never copies or edits it.` — with `<n> in this Box home` when there are some |
| **Use Safehouse instead** | `Keeps the backend your sessions run on today. Nothing changes on disk.` — marked `in use` when that is already true |

They are radios in one group, and choosing one reveals that option's own controls. One button at the foot performs
the choice, and its label says what it will do: **Set up Box for me**, **Use Safehouse instead**, or — for an
existing profile — `Use <name>`, which reads **Choose a profile above** until you have picked one.

**Use Safehouse instead** only appears on a machine that has Safehouse installed, and it writes nothing to disk. If
no Safehouse is present the screen says so: `This machine has no Safehouse to fall back on, so Pi Central needs one
of these two before it can start a session.`

There is no **Skip**. The sandbox has not been chosen yet, so a session started afterwards would be running against
a decision nobody made.

## 3. Let Pi Central build a profile, and review it first

**Set up Box for me** reads your existing Pi settings — `models.json`, `auth.json` and `settings.json`, in the agent
directory Pi itself uses — and prepares a starting profile. Nothing is written until you press **Save this profile**
on the review.

The review is headed **Review the suggested setup**. It shows one **Starting model**, then one line per **Model
providers** entry your Pi settings declare, each with a checkbox. Everything else is behind **Technical details**:
where Box will check the profile, where it will be saved, the provider connections, what the profile makes
reachable, and the paths that are denied only as read-only by folder.

Three things about that screen are deliberate:

- **A provider line says only what is known.** `A selected provider has a credential.` when one does. Otherwise
  `No credential yet. Pi can't answer prompts.` — because a key held in the login keychain is not reachable from a
  box, so the review names the environment variable a box would need instead of pretending the provider is ready.
- **Unticking every provider stops the save.** The choices stay on screen and **Save this profile** waits, with
  `Choose at least one provider.` — a profile with no provider starts `pi` printing `No models available`.
- **Your own profile is never replaced.** The file is written under the first free name: `pi-central`, then
  `pi-central-2`, and so on. The screen names the file before you start.

The profile lands in `~/.strands/box/profiles/<name>/profile.toml`, and **that file is yours from then on.** Pi
Central reports drift; it does not rewrite it.

## 4. Link a profile you already run

**Use an existing Box profile** lists the profiles in this Box home, and **Browse for a file…** reaches one
anywhere on the machine — including in a different Box home, which is recorded along with the name.

What you are choosing is a **named Box profile that already runs Pi**, under a Box home's `profiles/` directory.
A loose `profile.toml` is not enough on its own: copying one file loses the policy and any plugin it refers to, so
install it into Box first. Pi Central then uses it in place and never copies or edits it.

## 5. Check it in a real folder, and read the refusal

Box decides whether a profile loads, so Pi Central asks it. From **Settings → Strands Box** the **Configured Box
profile** panel has **Check this profile in a folder** — `Box checks whether the configured profile can be used in
this folder. Checking doesn't change the profile or start a session.` The same panel shows `Profile name`,
`Profile file` (with a copy button), and the note `This file belongs to you. Pi Central checks it with Box and never
edits it.`

Under the hood that is one command, run in the session's own working directory:

```bash
box profile show <name>
```

**A refusal stops the launch.** Pi Central does not fall back to Safehouse and does not start `pi` unconfined. The
session does not start; you get **Box refused `<name>`** with Box's own message underneath, and the remedy the screen
offers is the right one: edit that file, then check the profile again.

From a terminal, the same check with more room to read:

```bash
pi-central check-config --cwd /path/to/project
```

An **accepted** result means Box resolved the profile for that directory. It does not mean a provider call worked,
or that every deny was tested — and the `Limits` rows in the `Session` panel say so.

## 6. Change the profile later

**Settings → Strands Box** holds the panel and one action: **Use a different Box profile**, or **Review saved
choice** when a change is already staged.

**It takes effect on the next launch.** A session's backend is fixed when it was started, so the pane says
`Restart Pi Central to use the saved profile <name>.` — and a staged change is shown on the choice screen as the
heading **Box profile saved**, with `Stop and relaunch Pi Central to use <name>, then reload this page. Running
sessions keep their current sandbox. You don’t need to set an environment variable.`

If an environment variable is in force, the pane says **Launch override** and
`This server is using an environment variable instead of the saved choice. Remove the override and restart Pi
Central to use or change the saved profile.` An override never replaces the saved choice; it wins for one launch and
is reported as having done so.

## 7. Go back to Safehouse

**Use Safehouse instead** stays available on the choice screen — including on an installation whose saved choice is
already Box. That is not an oversight: the reader who needs the way back is the one whose Box setup has just stopped
working, and an escape hatch reachable only while you do not need it is not one.

It writes `sandbox.json` and takes effect on the next launch. A broken Box profile therefore costs a relaunch, not
an installation.

## 8. What a profile decides that Pi Central will not

A Box profile is a governance document: which hosts a session may reach, which model it runs on, which providers it
can use, and where a secret comes from. That belongs to you or your organisation, not to the vendor of the tool that
confines you. So Pi Central ships no profile and edits none.

Two consequences, stated once here because they are the questions people actually ask:

- **A provider your profile does not route is visible but unreachable.** The **Provider projection** panel reports
  when it last refreshed, how many providers the box can see, and then names the gap: `No route in your profile for
  …` or `No credential in this server’s environment for …`. Both name the remedy without taking it.
- **A vault-backed secret is an operator step, not an onboarding step.** Route shapes, plugins and secret sources are
  Box's own subject; the authority is
  [Box's profile documentation](https://github.com/strands-agents/box/blob/main/docs/cli/profiles.md), and
  [`examples/box-secret-source/`](../../../examples/box-secret-source/README.md) is a worked example in this
  repository.

## 9. What this backend does not do

Read these before you decide the boundary is stronger than it is. They are the `Limits` rows the `Session` panel
shows for a Box session, in the same words:

- **A server inside a box needs a port its profile declares.** A program in the box cannot listen on a network
  port, not even `127.0.0.1`. Box records **no denial** for the refused port. An undeclared bind fails with the
  program's own `Operation not permitted` and nothing else, or the server never answers. The exception is the
  agent's *own* server: an `[[agent.ingress]]` row names a `workload_port` the agent may bind inside the box and
  a host `listen` port that Box relays to it. A profile Pi Central generates declares three pairs. A server
  started by a tool or an MCP server cannot use this, and only one session can hold a port at a time. When the
  profile declares no port, or all declared ports are in use, **run the dev server outside the box**.
- **There is no unix-socket deny.** A Box policy rule cannot name a socket, so a session reaches any socket its
  filesystem view exposes — including an ssh-agent socket, if the profile grants one. Safehouse could deny one; this
  backend cannot.
- **Execution is confined by the view, not by a list.** A program the view does not grant cannot run, and a system
  directory cannot be granted as a tree, so an interpreter has to be granted by path.
- **A denied path looks absent, not denied.** A session told to read one reports that it does not exist, and is
  right about what it can see.
- **File metadata is not a separate operation.** A rule cannot forbid listing a directory while permitting reading
  it, or the reverse.

Two more, about the product rather than the backend:

- **Linux runs, and is not yet tested end to end.** The Linux path starts sessions under Box and skips the Seatbelt
  probe, which does not exist there. Treat it as in development: a deny proven against a live Linux session is still
  outstanding, and it is scoped in
  [`docs/INCREMENT-9-PORTABLE.md`](../../../docs/INCREMENT-9-PORTABLE.md).

## What you have now

- One backend chosen for the installation, remembered in `sandbox.json`, and visible in three places.
- A Box profile that is checked by Box in a real folder before the session starts, or a refusal that names the file
  to fix.
- The way back to Safehouse, on the same screen as the way forward — while Safehouse still exists.

Next: [sessions and workspaces](sessions-and-workspaces.md), which is about what a session may reach once it is
running. Or, if your profile was refused, [common problems](../troubleshooting/common-problems.md).
