---
reader: >-
  someone who remembers Pi Central giving a session a browser of its own, or who wants their agent to
  look at the page it just built, and who needs to know what to do instead.
type: >-
  Explanation, with one short how-to for the route that replaces it.
rests-on: >-
  `packages/orchestrator/src/policy.ts` (the one assembler a session's command line comes from), the
  shipped `@box/pi` pack (`box profile show --full`), `docs/POLICY.md`, ADR-0018,
  [`docs/UI-SIDECAR-DESIGN-OPTIONS.md`](../../../docs/UI-SIDECAR-DESIGN-OPTIONS.md),
  [#335](https://github.com/sven1103-agent/pi-central/issues/335).
---
# The session browser is not part of Pi Central any more

Pi Central used to give each session a browser of its own: a Chromium in a sibling sandbox, reached through five
verbs — `capture`, `probe`, `act`, `eval`, `info` — with a `browser :48005` badge on the session's row.

**That feature has been removed.** There is no `Preview its work in a browser` checkbox, no switch in Settings, and
no browser row in the session's details. If you are looking for them because a guide or a release note mentioned
them, this page is the correction.

## Why it went

Pi Central's job is the fleet: starting sessions, keeping them running, showing you what they are doing. The
browser was a second product inside it — its own sandbox, its own port range, a per-session token, a CDP client and
a policy assembler — and it carried a dependency that made the whole thing fragile: the agent could only reach the
browser through an MCP flag (`--mcp-config`) supplied by a Pi package that Box does not copy into the box. So the
feature worked under Safehouse and could not work under Box, which is the backend that ships.

Rather than keep both, the browser leaves Pi Central. **Box does the confinement**, and a browser is something your
profile allows — the same way it allows a model provider or a tool.

## What you do instead

Your agent runs in a Box under a profile you own. If you want it to look at a page, two things are yours to decide,
and both live in the profile — not in Pi Central's settings:

1. **Give the agent a port to serve on.** A program in a box cannot listen on a network port, even on
   `127.0.0.1`. The exception is the agent's *own* server, on a port the profile names with `[[agent.ingress]]`.
   `listen` is the port Box binds on your machine, outside the sandbox. `workload_port` is the port the agent
   binds inside the box. Both are literal numbers. A profile has at most five rows, and on macOS the two ports
   must differ.

   ```toml
   [[agent.ingress]]
   listen        = "127.0.0.1:47990"
   workload_port = 3140
   ```

   With this row the agent starts its own dev server inside the box and claims a port by binding it. Its own
   browser loads `http://127.0.0.1:3140`. You reach the same server at `http://127.0.0.1:47990`. A profile Pi
   Central generates declares three pairs (3140–3142) inside the loopback band the policy permits, and every
   session is told the list. A second session on the same port gets `EADDRINUSE` and tries the next port.
   Nothing is reserved in advance.

   **Or run the server outside the box and let the box reach it.** With no ingress row this is the only route.
   Start the server in an ordinary terminal on your machine and let the session *reach* it. A policy rule
   permits a range of loopback ports, so one edit covers every session:

   ```toml
   # ~/.strands/box/profiles/<name>/policy.dw
   @id("devserver_connect")
   permit (principal, action == Box::Action::"net:connect", resource)
   when { context.input.host == "localhost" && context.input.port >= 48000 && context.input.port <= 48200 };

   @id("devserver_request")
   permit (principal, action == Box::Action::"http:request", resource)
   when { context.input.host == "localhost" };
   ```

   A **range** rather than one port matters: a `[egress.<name>]` route takes a literal port, so a single-port rule
   would have to be rewritten whenever a session's port changed. Pi Central no longer assigns ports, so pick the
   range you are willing to allow.

   The agent can still *start* a dev server. What is refused is the **bind**, not the spawn. The failure names
   neither: the process runs, the port never opens, and Box writes no denial. The only symptom is the program's
   own `Operation not permitted` or a client that never connects. With an ingress row the bind succeeds on the
   declared port, so use one of those ports; any other port fails the same way.

2. **Give the agent a browser.** Playwright's MCP server is the route most people already know. Declaring it is
   one table, but **a declaration alone does not start a browser** — the server runs in its own sandbox, so it needs
   the browser's own filesystem and Mach grants too, and those are what a bare `[mcp.playwright]` table lacks:

   ```toml
   [mcp.playwright]
   type = "stdio"
   command = ["/opt/homebrew/bin/npx", "@playwright/mcp@latest", "--isolated", "--headless"]
   ```

   `box profile show <name> --full` resolves that into `mcp:call` and `shell:spawn` permits, and those are enough
   for the *server*. They are **not** enough for Chromium: launched without its filesystem and Mach services it
   exits before it draws anything, and the run looks clean because a server's failure raises no `fs:*` row.

   **Use the reference profile rather than assembling this by hand** —
   [`sven1103-agent/pi-box-profile`](https://github.com/sven1103-agent/pi-box-profile) carries the filesystem
   grants, the Mach services and a check suite that fails if one goes missing. Its `profile.toml` is the worked
   example, and `bin/install.sh` installs it.

   **Headless only on macOS.** Box refuses every `com.apple.` Mach name, in any letter case, and a headed Chrome
   needs one to reach the window server — so `--headless` is not a preference here, and a headed browser cannot
   start under Box at all. That is containment, not a missing rule you can add.

   **Let Playwright choose the binary, and pin nothing by build number.** `--browser` changes which engine starts,
   and the revisions under `~/Library/Caches/ms-playwright` change on every Playwright upgrade — so a grant that
   names one build silently admits nothing after an update. The reference profile matches by directory prefix for
   that reason.

Before you run a session, check either change with `box profile show <name> --full`: it prints the permits, and a
profile that resolves is not the same as one that grants what you meant.

## What you should know before you choose Playwright

This is the measured reason Pi Central had its own five-verb surface, and it does not stop being true because the
feature is gone.

`@playwright/mcp` exposes **25 tools**, including `browser_evaluate`, `browser_run_code_unsafe` and
`browser_file_upload`, and **nothing in the server enforces what a client may call** — a `tools/call
browser_evaluate` with no authentication answered `200` in a measurement on this machine. A client-side tool filter
is presentation only, and the agent can edit it. The design options document records the probes.

So the boundary becomes your profile's grants plus the box's own confinement, rather than a closed set of verbs.
That is a real trade, and it is yours to make: a narrow surface you cannot extend, or a general browser driver with
the confinement you wrote.

## What was lost with it

Stated plainly, because these were properties and not preferences:

- **One port, one session.** The browser's egress was pinned to a single port and it held a fresh profile with no
  logins. A Playwright browser in the box reaches what your policy allows.
- **A per-session token.** Only the owning session could reach its browser. Nothing equivalent exists now.
- **No path argument.** No verb took a filesystem path, so an injected instruction had nowhere to point. A browser
  driver with a file-upload tool is a different answer to that question.

If Pi Central ever offers a browser again, it will be as a thin front end over whatever the box allows — not as a
second sandbox beside it.

## See also

- [Your sandbox](your-sandbox.md) — choosing a backend, and what a profile decides.
- [Common problems](../troubleshooting/common-problems.md) — including what a refused profile looks like.
- [The design options](../../../docs/UI-SIDECAR-DESIGN-OPTIONS.md) — the measurements this page summarises.
