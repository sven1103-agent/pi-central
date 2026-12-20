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

1. **Run the dev server on your machine, and let the session open it.** A program in a box cannot listen on a
   network port, even on `127.0.0.1`. Box has one exception (`[[agent.ingress]]`), but it reaches only the agent
   process itself: every command the agent starts runs through the box shell, which Box treats as a leaf, and a
   leaf cannot bind. So a dev server inside a box does not work for a coding agent. Start it in an ordinary
   terminal on your machine instead:

   ```sh
   npm run dev -- --port 3145     # any port in 3100-3199
   ```

   Keep the port inside the loopback band **3100–3199**: the profile permits that band, Pi Central probes it,
   and the session is told which ports are listening when it starts:

   ```
   Dev server: you cannot listen on a port inside this box … Listening right now: http://127.0.0.1:3145
   ```

   Then the agent opens that URL in its browser (Playwright, step 2) and looks at the page. Handing it the URL
   in a message works too — a server started after the session began is simply one the spawn-time probe did
   not see. You do not have to look at the page yourself.

   The agent's **browser** reaches the host's loopback because the Playwright MCP server runs with
   `network.contain_egress = false` (the reference profile sets it). The agent's own `curl` does not — a
   gateway-routed command gets `EPERM` on loopback — so the browser is the route to the host server.

   **Or skip the server entirely.** Build the front end (`npm run build`) and have Playwright load the built
   files from disk, with request interception. That needs no port and no server on either side, and works when
   you would rather not run the project's dev process at all.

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
