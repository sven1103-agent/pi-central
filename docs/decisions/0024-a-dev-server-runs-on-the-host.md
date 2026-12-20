# ADR-0024 — A dev server runs on the host; the agent's browser opens it

- **Status:** Accepted
- **Date:** 2026-12-20
- **Opened by:** a measurement that ADR-0023's premise did not hold for a pi session, and the wish to let the
  agent check its own UI work without a human in the loop.
- **Related:** [ADR-0023](0023-a-dev-server-runs-inside-the-box.md) (superseded),
  [ADR-0021](0021-the-box-profile-belongs-to-the-operator.md), [C25](../CONSTRAINTS.md)

## Context

ADR-0023 put a dev server inside the box: a generated profile declared `[[agent.ingress]]` ports and a
session claimed one by binding it. It was built on a measurement that stood only because the test ran node as
the *agent command*. In a pi session the agent command is pi, and every command pi starts goes through the
box shell, which Box translates as a leaf. Measured on box 0.4.1, one run, one profile, one port:

```
agent process binds 127.0.0.1:3144 directly        → bound
$BOX_SHELL_PATH -c 'node srv.js'                   → EPERM listen 127.0.0.1:3144
$BOX_SHELL_PATH -c 'nodex srv.js' (not a tool)     → EPERM listen 127.0.0.1:3144
```

Box's source says the same: `RuntimeReach` has `Agent` and `Leaf`, and only `Agent` receives the ingress
workload ports as its listen list (`crates/box/src/run/contain/boundary.rs`, test
`the_ingress_reaches_the_agent_and_no_tool`). `python3` in the box is Monty, a subset without
`http.server`, so a Python dev server inside the box was never possible either.

What does work was measured in the same session of work: a leaf with `network.contain_egress = false` — the
shape the Playwright MCP server has in the reference profile — fetched a server running on the host at
`http://127.0.0.1:3150`. A gateway-routed leaf (`contain_egress = true`) got `EPERM` on the same address.

## Decision

**The dev server runs on the host. The agent's browser opens it.**

1. **Nothing is bound inside the box, and no profile declares a dev port.** The generated profile's
   `[[agent.ingress]]` rows are removed. Its policy keeps the loopback permits for 3100–3199, the band a dev
   server is started in on the host.
2. **The band is a convention.** The agent's Playwright browser reaches any host port (its egress is not
   contained), but 3100–3199 is what the profile permits, what Pi Central probes, and what the docs say.
3. **Pi Central probes the band and tells the session.** At spawn and on every state refresh it asks which
   ports in the band are listening on the host. The session receives one appended system paragraph: a port
   cannot be bound inside the box; the host dev server is reachable at `http://127.0.0.1:<port>`; open it in
   the browser; if nothing is listening, ask the operator. The session panel shows the same list.
4. **The operator starts the server when it is ready** and passes the URL if it was not up at spawn. The
   prompt says the operator may give a URL later, so a session started before the server is not stuck.
5. **The operator is not required to look at anything.** The first iteration is for autonomous agent work:
   the agent opens the URL, reads the page and iterates.

## Consequences

- **The agent can inspect its own UI work** as soon as a host dev server is running, with no port and no
  relay inside the box, and without a human reading the page.
- **A dev server started after the session** is reached by the URL the operator gives the agent; the prompt's
  list is a snapshot from spawn and from the last state refresh.
- **The agent's own HTTP clients cannot reach the host loopback** (measured: gateway-routed leaf gets EPERM).
  The route to the host server is the Playwright browser, which is what looks at a UI anyway.
- **No ingress rows remain**, so the profile no longer grants a capability nothing in a pi session can use.
- **The fully offline route stays**: build the front end and have Playwright open the output from disk. It
  needs no server and no operator.

## Alternatives considered

**Fix ADR-0023's premise by giving the shell's children the listen list.** That is a Box change (a third
`RuntimeReach`, or a flag), and until Box ships it nothing in Pi Central can make it true. It also widens
"who may accept inbound connections" to project code and its dependencies, and to MCP servers if scoped by
leaf. Recorded in C25 for the upstream report rather than built on.

**Have Pi Central start the dev server.** That runs project code outside the box, unconfined, on the
operator's account. Rejected.

**Keep the in-box story and accept the EPERM.** The prompt would tell the agent to do something that fails,
which is worse than saying a port cannot be bound inside the box.
