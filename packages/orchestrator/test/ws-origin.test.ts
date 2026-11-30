import { test } from "node:test";
import assert from "node:assert/strict";
import { decideOrigin, originPolicy } from "../src/ws-origin.ts";

/**
 * Who may open the dashboard's WebSocket (C5, ADR-0006).
 *
 * The defect these assertions exist for is not a bug in a feature: the socket accepting any handshake meant a
 * page the reader visited could drive `prompt`, `readFile` and `delete` on `ws://127.0.0.1:8787/ws`, because a
 * WebSocket handshake is not subject to the same-origin policy and no preflight stands in front of it. `Origin`
 * is the one header a browser sets itself, so it is the only thing that can be checked here at all.
 *
 * Each test names what would make it pass with the defect present, because the tempting "fix" for a refused
 * reader — allowing all of loopback — makes every one of these pass except the ones that forbid it.
 */

const policy = originPolicy({ host: "127.0.0.1", port: 8787 });

test("the dashboard's own origin is allowed, in the spellings a reader types", () => {
  // macOS resolves localhost to ::1 first, so both names reach the same listener. Refusing the reader's own
  // window is the failure that gets a check like this switched off, so the aliases are part of the decision.
  for (const origin of ["http://127.0.0.1:8787", "http://localhost:8787", "http://[::1]:8787"]) {
    const decision = decideOrigin(origin, policy);
    assert.equal(decision.ok, true, `${origin} must be allowed`);
  }
});

test("a page on the web is refused, which is the whole point", () => {
  // The free attack: any site can call new WebSocket("ws://127.0.0.1:8787/ws"), and the browser sends it.
  // A check that allowed this would be decoration.
  for (const origin of ["https://evil.example", "http://evil.example", "https://pi-central.dev"]) {
    const decision = decideOrigin(origin, policy);
    assert.equal(decision.ok, false, `${origin} must be refused`);
    if (decision.ok === false) assert.match(decision.reason, /is not the dashboard/);
  }
});

test("a text prefix of an allowed origin is refused, not accepted", () => {
  // The defect `decideTarget` was fixed for, in a second place: a prefix comparison accepts every one of these.
  // The reason must be the origin, not a parse failure — both refuse, and only one of them is this check.
  const near = [
    "http://127.0.0.1:8787.evil.example",
    "http://127.0.0.1:8787@evil.example",
    "http://evil.example/http://127.0.0.1:8787",
    "http://127.0.0.1:87870",
  ];
  for (const origin of near) {
    const decision = decideOrigin(origin, policy);
    assert.equal(decision.ok, false, `${origin} must be refused`);
    if (decision.ok === false) assert.match(decision.reason, /is not the dashboard/, origin);
  }
});

test("the opaque \"null\" origin is refused, and absent is not", () => {
  // These are two different facts and the tempting bug is to fold them together. `null` is a header a BROWSER
  // wrote: it means a data:, file: or sandboxed document. Absence means no browser header at all — a native
  // client, curl, and the repository's own test client. Treating `null` as "no origin" waves through exactly
  // the case where a browser is talking and is not our document.
  const opaque = decideOrigin("null", policy);
  assert.equal(opaque.ok, false, "the null origin is a browser saying 'not the dashboard'");
  if (opaque.ok === false) {
    // The REASON is the assertion with teeth, and it took a falsification to find that out. Both branches refuse
    // this value, so asserting "refused, and the message mentions null" passed with the opaque rule deleted — the
    // fallback's own message quotes the origin and therefore also says "null". What distinguishes the two is that
    // the opaque branch does NOT report it as an ordinary foreign origin, because the caller it names is
    // different: a data:/file:/sandboxed document, which is a browser talking and not our page.
    assert.match(opaque.reason, /opaque/, "the opaque branch must be the one that refuses this");
    assert.doesNotMatch(opaque.reason, /is not the dashboard/, "not as an ordinary foreign origin");
  }

  const absent = decideOrigin(undefined, policy);
  assert.equal(absent.ok, true, "a client with no Origin header is not a page, and cannot be told apart here");
  assert.match(absent.reason, /non-browser/);

  assert.equal(decideOrigin("", policy).ok, true, "an empty header is absence, not a foreign origin");
});

test("the policy names the BOUND port, and refuses to be built without one", () => {
  // A policy built from `--port 0` would allow "http://127.0.0.1:0" and refuse the reader's real window: a check
  // that looks installed and blocks the only legitimate client. Failing loudly is the honest outcome.
  for (const port of [0, -1, 65_536, 1.5, Number.NaN]) {
    assert.throws(() => originPolicy({ host: "127.0.0.1", port }), /bound port/, String(port));
  }
  const real = originPolicy({ host: "127.0.0.1", port: 51_234 });
  assert.equal(decideOrigin("http://127.0.0.1:51234", real).ok, true);
  assert.equal(decideOrigin("http://127.0.0.1:8787", real).ok, false, "the default port is not this listener");
});

test("a non-loopback bind does not get the loopback aliases", () => {
  // If the bind is widened, allowing 127.0.0.1 origins would describe a document this server is not serving.
  const widened = originPolicy({ host: "192.168.1.9", port: 8787 });
  assert.equal(decideOrigin("http://192.168.1.9:8787", widened).ok, true);
  assert.equal(decideOrigin("http://127.0.0.1:8787", widened).ok, false);
});

test("a named allowance is accepted, and a malformed one throws rather than widening the check", () => {
  // The dev server (5173) is the one client that legitimately presents a foreign origin. The knob exists so the
  // answer to a refused reader is "name your origin", not "allow everything" — and it validates, because a
  // wildcard or a path here would be a way to allow anything by typo.
  const withVite = originPolicy({ host: "127.0.0.1", port: 8787, extra: ["http://127.0.0.1:5173"] });
  assert.equal(decideOrigin("http://127.0.0.1:5173", withVite).ok, true);
  assert.equal(decideOrigin("http://127.0.0.1:5174", withVite).ok, false, "only the named port");
  assert.equal(decideOrigin("https://evil.example", withVite).ok, false);

  for (const bad of ["*", "evil.example", "http://127.0.0.1:5173/app", "http://127.0.0.1:5173?x=1", "http://user@127.0.0.1:5173"]) {
    assert.throws(() => originPolicy({ host: "127.0.0.1", port: 8787, extra: [bad] }), /ui-origin/, bad);
  }
  // A comma-separated value is split by the flag parser, so an empty entry is skipped rather than throwing.
  assert.equal(decideOrigin("http://127.0.0.1:8787", originPolicy({ host: "127.0.0.1", port: 8787, extra: ["", " "] })).ok, true);
});
