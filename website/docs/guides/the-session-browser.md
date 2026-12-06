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

1. **Let the box reach your dev server.** A profile can permit a range of loopback ports with a policy rule, so one
   edit covers every session:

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

2. **Give the agent a browser.** Playwright's MCP server is the route most people already know, and Box can declare
   it in the profile:

   ```toml
   [mcp.playwright]
   type = "stdio"
   command = ["/opt/homebrew/bin/npx", "@playwright/mcp@latest", "--headless"]
   ```

   `box profile show <name> --full` resolves that into `mcp:call` and `shell:spawn` permits, so it needs no policy
   rule of your own.

Check either change with `box profile show <name> --full` before you run a session: it prints the permits, and a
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
