# ADR-0022 — The dashboard's WebSocket checks `Origin`, because loopback is not a boundary

- **Status:** Accepted
- **Date:** 2026-11-30
- **Opened by:** a reader noticing that the sidecar's port was reachable from an ordinary browser tab, and asking
  what that meant for the ports beside it. (The sidecar has since been removed — ADR-0018 is withdrawn — and this
  decision stands on its own: the dashboard's socket is still one listener with no neighbour boundary.)
- **Related:** [ADR-0006](0006-untrusted-markdown-rendering.md), [ADR-0018](0018-ui-sidecar.md), [C5](../CONSTRAINTS.md)

## Context

C5 records a fact this repository has lived with rather than solved: Safehouse's `20-network.sb` allows
`network-bind` and `network-inbound` on the local address, so **loopback is reachable by every process and every
session**, and loopback binding is not a security control.

The sidecar answered that with a per-session 24-byte bearer token (ADR-0018 §12): a neighbouring process reaching
the port got `401`, and the token was the boundary. **The dashboard's socket had no equivalent.** It bound
`127.0.0.1` and accepted any handshake, and its controls include `start`, `prompt`, `stop`, `delete`, `reveal`
and `readFile` confined to a session's working directory. The user's browser can reach it; so can every session;
so can every program on the machine.

The second of those three is the one that costs nothing to exploit, and it is not a process at all:

> A WebSocket handshake is **not subject to the same-origin policy**, and there is no preflight it can fail. A
> page at `https://evil.example` may call `new WebSocket("ws://127.0.0.1:8787/ws")`, the browser sends it, and
> the request carries `Origin: https://evil.example`. The UI's Content-Security-Policy does not help: it
> constrains our document, and the attacker's document is not ours.

So any page the reader visited could prompt every session with the reader's own fleet. Nothing in the tree
checked the header: `createServer` handed every upgrade to `new WebSocketServer({ server })`, and `verifyClient`
was never set.

## Decision

**The socket refuses a handshake whose `Origin` is not the dashboard, and the decision is a pure function**
(`ws-origin.ts`, called from `Transport#onUpgrade`).

1. **`Origin` is the thing checked, and it is the only thing that can be.** It is the one header a browser sets
   itself and a page cannot forge, which is precisely what makes it the seam between "a document" and "a
   program". Nothing else in a handshake distinguishes them.
2. **The allowed set is built from the address actually bound**, after `listen()`, from the kernel-assigned port.
   A policy built before the bind would name `…:0` and refuse the reader's own window — a check that looks
   installed and blocks the only legitimate client. `originPolicy` throws rather than accepting a port of 0.
3. **Both loopback spellings are allowed** (`127.0.0.1` and `localhost`, plus `[::1]`): macOS resolves
   `localhost` to `::1` first, so they are the same listener and the reader's address bar is not evidence about
   which one the server was told to bind. For a non-loopback bind the loopback aliases are **not** added, because
   they would describe a document this server is not serving.
4. **Absence is allowed; the opaque `"null"` is not.** These are different facts and folding them together is the
   tempting bug. `undefined` means no browser header at all — the desktop shell, `curl`, the test client — and
   refusing it would break three clients while closing nothing, since a browser always sends the header.
   `"null"` is a header a **browser** wrote, and it means a `data:`, `file:` or sandboxed document: a browser is
   talking and it is not our page.
5. **The match is exact, never a prefix.** `http://127.0.0.1:8787.evil.example` and
   `http://127.0.0.1:8787@evil.example` both start with the allowed text; `decideTarget` was fixed for this same
   defect and this is the second place it would have appeared.
6. **A refused handshake is reported**, naming the origin seen and the origins expected, and the entry point
   prints the allowed list at startup. The check's real cost is a misconfigured reader, and a silent close is
   indistinguishable from a dead orchestrator — which is what pushes somebody to disable the check.
7. **The one legitimate foreign origin is named, not waved through.** With `--no-ui` the reader's document is
   Vite's, served on 5173 and proxied to this socket, so `--ui-origin` allows a bare `http(s)://host:port` and
   refuses a path, a wildcard or userinfo. Widening the check "just for dev" would have made it decorative in
   exactly the mode where it is easiest to leave on.

## What this does not do

**It does not confine a local process.** Any program running as the reader can send any `Origin` it likes or none
at all, so a compromised session still reaches this socket. That is the same position as before this ADR, and it
must not be described otherwise: the check is a boundary against **pages**, not against programs.

Closing the process half needs a token on this socket. That is deliberately a separate decision, because it is
not free: every legitimate client would have to carry a secret, including the desktop shell. It is recorded here
as the next step rather than implied to be done.

Also unchanged: a session's **dev server** is reachable by every local process and by the reader's browser. It
must be, since whatever serves it runs outside the sandbox. The per-session port buys the absence of surprising
collisions, not secrecy, and C5 now says so where a reader will look.

## Consequences

**Positive**

- A page the reader visits can no longer drive their sessions. That was reachable before, by anyone, for free.
- The refusal names the origin and the expected set, so the failure is a one-line fix rather than a hunt.
- The decision is a pure function with no socket in it, so the cases that are hard to stage live in
  `ws-origin.test.ts` and the socket only carries the verdict.

**Negative, and the honest ones**

- **An undocumented allowance exists.** `--ui-origin` is a widening, and a reader who sets it to an origin they
  do not control has widened their own boundary. It validates the shape of the value and nothing more; it cannot
  know who owns a host.
- **The desktop shell depends on absence being allowed.** If a future Electron version starts sending
  `Origin: http://127.0.0.1:<port>` for the served UI it would be allowed *if* the port matches, and refused if
  the shell loads the dev server instead. Not measured here; the shell loads the orchestrator's own address.
- **`"null"` being refused could surprise a reader** whose UI is somehow served from a `data:` document. The
  desktop shell's *failure page* is exactly that — and it does not open a socket, which is why the answer is
  refusal rather than an exception for our own token.

## Alternatives rejected

**Allow all loopback origins.** It is the change that makes the refused reader go away, and it makes the check
decorative: `https://evil.example` cannot present a loopback origin, but nothing else is gained either, and a
wildcard loopback policy invites exactly the "just add another port" edits that end at `*`.

**A bearer token on this socket, now.** Correct for the process half, and rejected *for this slice* rather than in
principle: the token has to reach the desktop shell and the dev server, which is a second change with its own
failure modes, and the web-page half is closable today without any of it.

**Checking `Referer` or `Sec-Fetch-Site` instead.** `Referer` is stripped by policy in ordinary browsing and is
absent exactly when it matters. `Sec-Fetch-Site` is useful context and not a substitute: it distinguishes
same-origin from cross-site but says nothing about *which* origin, so it cannot admit the dev server and refuse
everything else.

**Trusting the bind address.** `127.0.0.1` was doing the work the reader assumed, and C5 is the measured record
that it does not. A bound port is not an authenticated peer.
