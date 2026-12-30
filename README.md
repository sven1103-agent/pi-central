<p align="center">
  <img src="assets/pi-central-logo-full-dark-mode.svg" alt="Pi Central" width="420" />
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/pi-central"><img alt="npm version" src="https://img.shields.io/npm/v/pi-central" /></a>
  <a href="https://www.npmjs.com/package/pi-central"><img alt="npm downloads" src="https://img.shields.io/npm/dm/pi-central" /></a>
  <a href="https://github.com/sven1103-agent/pi-central/actions/workflows/ci.yml"><img alt="CI status" src="https://github.com/sven1103-agent/pi-central/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="https://github.com/sven1103-agent/pi-central/security/code-scanning"><img alt="dependency vulnerabilities" src="https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/sven1103-agent/pi-central/badges/vulnerabilities.json" /></a>
  <img alt="node version" src="https://img.shields.io/node/v/pi-central" />
  <img alt="license" src="https://img.shields.io/npm/l/pi-central" />
</p>

**Pi Central gives [Pi](https://pi.dev) coding-agent sessions autonomy with enforceable boundaries around
your local environment.** Run several sessions at once, each with its own working directory and a
[Strands Box](https://strandsagents.com/docs/user-guide/box/) sandbox under a profile you own.

Pi Central gives you:

- **Autonomy with control.** Agents can work autonomously inside boundaries you define, without handing them
  your whole environment.
- **Local asset isolation.** You can keep SSH keys, Git configuration, credential stores, and other host assets
  out of a session's reach. Your profile grants only the project files and directories you choose.
- **Egress control.** Allow only the outbound destinations your work needs. Box enforces those routes, and
  provider credentials can be injected at the boundary instead of being exposed to the agent.
- **One dashboard.** See status, transcripts, cost, and context use, and answer approvals without leaving the
  window.

See [your sandbox](https://sven1103-agent.github.io/pi-central/guides/your-sandbox.html) for filesystem and
egress configuration.

### 📖 **[Read the manual →](https://sven1103-agent.github.io/pi-central/)**

The manual covers installation, your first session, approvals, transcripts, sandbox setup, and
troubleshooting. This README is a short overview.

![The Pi Central dashboard showing several sessions, a live transcript, and session details.](docs/images/dashboard.gif)

## Requirements

| Requirement | Why | Check |
|---|---|---|
| [Pi](https://pi.dev) | Pi Central starts and supervises Pi processes. | `pi --version` |
| [Strands Box](https://strandsagents.com/docs/user-guide/box/) | Runs each session in a sandbox. | `box --version` |
| Node.js 22.19 or newer (optional with the installer) | Pi Central's signed installer bundles its own runtime; Node is needed for Pi's npm install or the npm package. | `node --version` |

Strands Box runs on macOS and Linux. Pi Central's Linux support is still in development.

## Install

The signed installer for macOS and Linux installs a self-contained release under `~/.local/share/pi-central` and a launcher in `~/.local/bin`:

```bash
curl -fsSL https://github.com/sven1103-agent/pi-central/releases/latest/download/install.sh | sh
pi-central
```

It verifies the signed release manifest and the archive's SHA-256 before installing, needs no `sudo`
and no Node, and updates with `pi-central update`.

Or install the npm package:

```bash
npm install --global pi-central
pi-central
```

Open the URL printed in the terminal. One process serves the dashboard and the local WebSocket.

To run without installing the package:

```bash
npx pi-central
```

> Start Pi Central from a normal terminal, not from an editor task, a sandboxed shell, or an agent
> harness. On macOS, a session cannot be sandboxed from inside another sandbox.

For the npm package, check the release provenance with:

```bash
npm audit signatures
```

To update an installer-created copy:

```bash
pi-central update
```

## Your first session

1. If Pi Central asks for a sandbox, create a Box profile from your Pi settings or choose an existing
   profile. Pi Central checks the profile with Box before starting a session.
2. Start a session in a scratch workspace or open a project folder. On macOS, use **`⌘N`** for a
   scratch session or **`⌘⇧O`** to choose a folder.
3. Send a message. When the session asks for approval, answer it in the dashboard.

**[Your first session →](https://sven1103-agent.github.io/pi-central/getting-started/first-session.html)**
walks through a complete task.

## How it works

![Pi Central's architecture: a browser UI talks over a loopback WebSocket to an orchestrator. The
orchestrator starts separate Strands Box runs, each with its own Pi session and working directory.](assets/architecture.svg)

The browser UI talks to the orchestrator over a loopback WebSocket. The orchestrator starts each Pi
session with a separate `box run` command. The `@box/pi` pack starts Pi inside the Box sandbox, and your
profile controls what the session can reach.

Your profile remains yours to edit. Pi Central validates it with Box before launch and refuses to start the
session if Box rejects it.

The orchestrator stays outside the Box sandboxes, so agent tools do not run inside the orchestrator.

## Browser access

Pi Central does not include a browser. To let an agent inspect a page, configure Playwright MCP and the
required network access in your Box profile. Then start the development server on your host and let the
agent's browser open the local URL.

See [the session browser guide](https://sven1103-agent.github.io/pi-central/guides/the-session-browser.html)
for the setup and its limits.

## Documentation

**[The manual](https://sven1103-agent.github.io/pi-central/)** is for people using Pi Central. Its sources
are in [website/docs/](website/docs/index.md).

The [`docs/`](docs/ARCHITECTURE.md) directory is the engineering record. It covers the design and the
constraints behind it.

| Document | What it covers |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Components, trust boundaries, and session lifecycle |
| [docs/CONSTRAINTS.md](docs/CONSTRAINTS.md) | Sandbox and platform limits |
| [docs/POLICY.md](docs/POLICY.md) | Box profile ownership and policy |
| [docs/AGENT-SETUP.md](docs/AGENT-SETUP.md) | Agent credentials and Git setup |
| [docs/PROTOCOL.md](docs/PROTOCOL.md) | The Pi RPC protocol |
| [docs/DOGFOODING.md](docs/DOGFOODING.md) | Developing Pi Central without disrupting your running app |
| [docs/RELEASING.md](docs/RELEASING.md) | Releases and version information |
| [docs/decisions/](docs/decisions/) | Architecture decision records |
| [packages/ui/DESIGN.md](packages/ui/DESIGN.md) | The UI design system |

## Working on this project

Read [CONTRIBUTING.md](CONTRIBUTING.md) before contributing. Work is organised into milestones and issues;
see [docs/INCREMENTS.md](docs/INCREMENTS.md) and [docs/ROADMAP.md](docs/ROADMAP.md).

From a checkout, install the dependencies, build the UI, and start the server:

```bash
npm install
npm run ui:build
npm run server
```

Run the full check suite with:

```bash
npm run verify
```

Do not run Pi Central from the checkout you are editing. See
[docs/DOGFOODING.md](docs/DOGFOODING.md) for the reason and the recommended setup.

## License

MIT. See [LICENSE](LICENSE).
