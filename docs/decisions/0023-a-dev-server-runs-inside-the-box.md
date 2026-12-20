# ADR-0023 — A dev server runs inside the box, on a port the profile declares

- **Status:** Superseded by [ADR-0024](0024-a-dev-server-runs-on-the-host.md)
- **Date:** 2026-12-19
- **Opened by:** a question about how a boxed agent can look at the UI it just built, when a program in a box cannot
  listen on a port.
- **Related:** [ADR-0021](0021-the-box-profile-belongs-to-the-operator.md), [ADR-0018](0018-ui-sidecar.md),
  [C25](../CONSTRAINTS.md)

## Context

The Box backend refused every dev server. A program in a box cannot listen on a network port, even on `127.0.0.1`,
and Box records no denial for the refused port. The documented fix was to run the server outside the box and let the
session reach it. That has two problems. The agent cannot check its own UI without stopping to ask the operator to
start a server, and it removes the ability the old session browser gave (ADR-0018, now withdrawn).

C25 records a measurement that changes this premise. `[[agent.ingress]]` is an exception and it works. On box
0.4.1 a profile with this row

```toml
[[agent.ingress]]
listen        = "127.0.0.1:47991"
workload_port = 3140
```

let an ordinary Node HTTP server inside the box bind `127.0.0.1:3140`. The host fetched the page at
`127.0.0.1:47991`. Box binds the `listen` port outside the sandbox and relays each connection to the workload port.
A second concurrent run of the same profile failed with `error[B0704]: the agent's port … already has a listener`.
It did not route a browser into the other session's app.

## Decision

**The generated profile declares dev-server ports. A session claims a port by binding it.**

1. **The generator writes the rows once, at profile creation.** The generated profile may declare three pairs:
   workload ports 3140–3142, host relays 47990–47992. They sit inside the loopback band the policy permits, with
   two permit rules. The operator approves the ports in the preview, like the rest of the file. ADR-0021 allows
   this because Pi Central creates the file; it does not edit a profile that already exists.
2. **A session is told the list. It is not assigned a port.** The list is added to the session's own pi arguments
   with `--append-system-prompt`. It is not written into the profile, because the profile belongs to the operator
   and the port choice belongs to the session.
3. **The bind is the lock.** There is no reservation and no allocation table. The agent binds the first free port.
   `EADDRINUSE` means try the next one. The port is free again when the server exits. A session that runs no
   server holds no port, so a scratch session costs no port until it starts one.
4. **Pi Central reports usage and does not decide it.** A probe binds and releases each declared port to see
   which are held. The session panel shows "n of m in use", and says so when all are held. Sessions still start
   when every port is held; they just have no port. The static-build route (build the UI, serve it from disk to
   Playwright) needs no port.

## Consequences

- **A boxed agent can start its own dev server and look at it with no operator step**, as soon as its profile
  declares a row. The operator can open the relay port in a browser to see the same page.
- **Concurrency is bounded by the number of rows.** Box allows at most five rows per profile, and macOS does not
  allow a relay port equal to any workload port. Three pairs allow three concurrent dev servers per profile.
  Beyond that the session uses the static build or a server on the host.
- **A profile with no row loses nothing.** The old route still works: server on the host, loopback permit.
- **The probe can be out of date.** It is a snapshot, not a reservation. The panel reports what is in use at the
  time of the probe.
- **Two sessions of one profile share one port namespace.** The relay belongs to the box run that holds the
  workload port. A second run fails for that port instead of sharing it.

## Alternatives considered

**Assign a fixed port per session from Pi Central.** This needs either a profile write per session, which
ADR-0021 forbids, or a reservation the profile cannot express. It would also make a scratch session hold a port
from the moment it starts. Rejected: the bind is already an atomic reservation that lasts as long as the server.

**Bring the browser back into Pi Central**, as a per-session sidecar with its own port range. Rejected in
ADR-0018's withdrawal: it is a second product inside this one, and it cannot work under Box.

**Keep "run the dev server outside the box" as the only documented route.** Rejected: it makes the agent stop and
wait for the operator, which is what started this record.
