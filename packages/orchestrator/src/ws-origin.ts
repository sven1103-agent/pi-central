/**
 * Who may open a WebSocket to the orchestrator, decided by the request's `Origin` (C5, ADR-0006).
 *
 * ## The hole this closes, and why the token argument does not apply here
 *
 * C5 records that loopback is not a boundary. The sidecar answers that with a per-session 24-byte bearer
 * token, so a neighbouring process reaching the port gets a `401` and nothing else. **The dashboard's
 * socket had no equivalent**, and it is the more powerful surface: `start`, `prompt`, `stop`, `delete`,
 * `readFile`. Until this module existed the server bound `127.0.0.1` and accepted any handshake, which means
 *
 *   - any local process could drive every session, and
 *   - **any web page the reader visits could too.** A WebSocket handshake is not subject to the same-origin
 *     policy: `https://evil.example` may call `new WebSocket("ws://127.0.0.1:8787/ws")` and the browser
 *     sends it, with an `Origin` header naming `https://evil.example` and no preflight to refuse. The UI's
 *     Content-Security-Policy does not help, because the attacker's page is not our UI.
 *
 * That second one is the free one for an attacker, and `Origin` is the only thing a browser cannot forge: it
 * is set by the browser itself, not by the calling script. A non-browser client can set anything, which is
 * why this is a boundary against PAGES rather than against processes — see "What this does not do".
 *
 * ## What this does not do, stated rather than implied
 *
 * Any process on the machine runs as the reader and can send any `Origin` it likes, or none. This check
 * therefore buys nothing against a compromised local program, and it must not be described as if it did.
 * Closing that needs a token on this socket, exactly as the sidecar has one, and that is a separate decision
 * because it forces every legitimate client to carry a secret — including the desktop shell, which is not a
 * browser and cannot present an `Origin` at all.
 *
 * ## Why "absent" is allowed, and why that is not a bypass
 *
 * Three legitimate clients send no `Origin`: the desktop shell (Electron loads the page from the
 * orchestrator's own `http://` address, so this is an `Origin` that happens to be absent rather than a page
 * that chose to hide one), a plain `curl`, and the repository's own test client. Refusing absence would break
 * all three and close nothing: the attacker this check exists for is a browser, and a browser always sends the
 * header on a WebSocket handshake. **Absence is also the case a non-browser attacker can already produce, so
 * refusing it would be a refusal that costs a client and defeats no attacker.**
 */

/** The dashboard origins this socket may be opened from, plus whether absence is acceptable. */
export interface OriginPolicy {
  /**
   * Origins the browser is allowed to present, e.g. `http://127.0.0.1:8787`.
   *
   * Built from the configured host and port by {@link originPolicy}, never parsed out of a request: the server
   * decides which name it answers to, so it is the server's own spelling or nothing.
   */
  allowed: ReadonlySet<string>;
}

export interface OriginDecision {
  ok: boolean;
  /** One sentence for the log line and the handshake's own refusal text. Never says more than it should. */
  reason: string;
}

/**
 * Decide whether a handshake may proceed.
 *
 * `origin` is the raw header value. Absent (`undefined`) and the opaque literal `"null"` are **different** and
 * both reachable:
 *
 *   - `undefined` — no header sent: a non-browser client, the desktop shell, a test. Allowed.
 *   - `"null"` — a header the browser itself wrote, and it means something specific: the caller is a
 *     `data:`, `file:` or sandboxed-iframe document. The desktop shell's failure page is a `data:` URL, and a
 *     `null` origin must not be treated as "no origin" and waved through — that is exactly the case where a
 *     browser IS talking, and it is not our document.
 */
export function decideOrigin(origin: string | undefined, policy: OriginPolicy): OriginDecision {
  if (origin === undefined) {
    return { ok: true, reason: "no origin header: a non-browser client, which cannot be distinguished by this check" };
  }
  if (origin === "") {
    return { ok: true, reason: "empty origin header, treated as absent" };
  }
  if (origin === "null") {
    return {
      ok: false,
      reason: 'origin is the opaque "null": a data:, file: or sandboxed document, never this dashboard',
    };
  }
  // An exact match on the whole string. Not a prefix, not a host comparison, not a case-folded compare: the same
  // rule `decideTarget` follows, and it was learned the same way — `http://127.0.0.1:8787.evil.com` starts with
  // the allowed text, and `http://127.0.0.1:8787@evil.com` does too while naming a different host.
  if (policy.allowed.has(origin)) {
    return { ok: true, reason: `origin ${origin} is this dashboard` };
  }
  const known = [...policy.allowed].sort().join(", ") || "(none)";
  return { ok: false, reason: `origin ${JSON.stringify(origin)} is not the dashboard (${known})` };
}

/**
 * Build the policy from the address the transport will actually listen on.
 *
 * Both spellings of `127.0.0.1` are allowed because they are the same listener: macOS resolves `localhost` to
 * `::1` first, so a reader who typed `http://localhost:8787` is talking to a document whose origin the server's
 * `127.0.0.1` spelling would not match — and refusing the reader's own window is the failure mode that would get
 * this check switched off. `host` is the transport's bind address and is used only to decide whether the
 * loopback aliases are legitimate at all: a server bound to something else is not serving a loopback dashboard.
 */
export function originPolicy(options: { host: string; port: number; extra?: readonly string[] }): OriginPolicy {
  const { host, port, extra = [] } = options;
  const allowed = new Set<string>();
  // A port of 0 means "ask the kernel", so nothing can be constructed until the listener answers. The caller
  // passes the BOUND port here; asserting it is a real port is what stops a policy silently allowing ":0".
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`origin policy needs the bound port; got ${JSON.stringify(port)}`);
  }
  const loopback = host === "127.0.0.1" || host === "::1" || host === "localhost" || host === "[::1]";
  if (!loopback) {
    // A non-loopback bind is a widening, and the loopback aliases below would be wrong for it. Allowing exactly
    // the bound host is the truthful policy; whether such a bind is acceptable at all is a different decision.
    allowed.add(`http://${host}:${port}`);
    return { allowed: addExtras(allowed, extra) };
  }
  for (const name of ["127.0.0.1", "localhost", "[::1]"]) allowed.add(`http://${name}:${port}`);
  return { allowed: addExtras(allowed, extra) };
}

/**
 * Additional origins the reader has explicitly allowed, validated loudly.
 *
 * This exists for exactly one client: the Vite dev server, whose document is served from
 * `http://127.0.0.1:5173` and proxied to this socket. Without an allowance the dev UI would be refused by a
 * check that is doing its job, and the tempting fix is to loosen the check — so the allowance is named,
 * explicit and reported at startup instead.
 *
 * Anything that is not a bare `http(s)://host:port` origin throws. Accepting a path or a wildcard would make
 * this knob a way to allow `http://evil.example` by typo, which is the failure the check exists to prevent.
 */
function addExtras(allowed: Set<string>, extra: readonly string[]): Set<string> {
  for (const raw of extra) {
    const trimmed = raw.trim();
    if (trimmed === "") continue;
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(`--ui-origin is not a URL: ${JSON.stringify(raw)}`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`--ui-origin must be http:// or https://, got ${parsed.protocol}//`);
    }
    if (parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "" || parsed.username !== "") {
      throw new Error(
        `--ui-origin must be a bare origin with no path, query, fragment or userinfo: ${JSON.stringify(raw)}`,
      );
    }
    allowed.add(parsed.origin);
  }
  return allowed;
}
