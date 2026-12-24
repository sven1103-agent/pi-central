import test from "node:test";
import assert from "node:assert/strict";
import { renderRestore, renderStartup, supportsColor, type StartupFacts } from "../src/startup-banner.ts";
import type { RestoreReport } from "../src/supervisor.ts";

function facts(overrides: Partial<StartupFacts> = {}): StartupFacts {
  return {
    wsUrl: "ws://127.0.0.1:8787",
    httpUrl: "http://127.0.0.1:8787",
    sessionsRoot: "/home/u/.pi/sessions",
    workspaceRoot: "/home/u/.pi/central/workspaces",
    origins: ["http://127.0.0.1:8787"],
    agentRoot: "/home/u/.agent",
    agentRootManaged: false,
    sandbox: "Strands Box — test (validated per session directory)",
    isolation: "sandboxed",
    ownPackageRoot: "/opt/pi-central",
    verifyHint: "npm audit signatures",
    uiDir: "/opt/pi-central/dist/ui",
    uiBuilt: true,
    builtUi: "assets/index-abc.js (built 2026-01-01 12:00)",
    nonDefaultPort: false,
    ...overrides,
  };
}

const plain = { verbose: false, color: false };

test("the default banner drops diagnostics and shows the obvious link", () => {
  const text = renderStartup(facts(), plain);
  assert.match(text, /██████╗\s+██╗\s+██████╗/);
  assert.ok(Math.max(...text.split("\n").map((line) => line.length)) <= 80, "the wordmark fits an 80-column terminal");
  assert.ok(!text.includes("PI_CENTRAL_URL="), "the machine line is printed by server.ts before the banner");
  assert.match(text, /Open the app:\s+http:\/\/127\.0\.0\.1:8787/);
  assert.match(text, /Ctrl-C to stop all sessions and exit/);
  // Diagnostics are for --verbose; a plain start must not flood the terminal with them.
  for (const hidden of [
    "sessions root",
    "default workspace",
    "socket accepts these origins",
    "agent root",
    "running from",
    "verify this install",
    "Self-hosting check",
    "UI build",
  ]) {
    assert.ok(!text.includes(hidden), `default banner must not print ${hidden}`);
  }
  assert.ok(!text.includes("\x1b["), "piped output has no ANSI escapes");
});

test("--verbose adds the diagnostic facts behind the default banner", () => {
  const text = renderStartup(facts(), { verbose: true, color: false });
  assert.match(text, /sessions root: \/home\/u\/\.pi\/sessions/);
  assert.match(text, /socket accepts these origins: http:\/\/127\.0\.0\.1:8787/);
  assert.match(text, /running from: \/opt\/pi-central/);
  assert.match(text, /verify this install: npm audit signatures/);
  assert.match(text, /UI build: assets\/index-abc\.js/);
  assert.match(text, /Self-hosting check: could not identify/);
});

test("direct mode warns on every start, even without --verbose", () => {
  const text = renderStartup(facts({ isolation: "direct" }), plain);
  assert.match(text, /isolation: direct — sessions are NOT sandboxed/);
});

test("the stale UI warning stays in the default output", () => {
  const text = renderStartup(facts({ staleUi: "the served UI is older than this build" }), plain);
  assert.match(text, /WARNING: the served UI is older than this build/);
});

test("colour is enabled only for an interactive terminal and honours NO_COLOR", () => {
  assert.equal(supportsColor({ isTTY: true }, {}), true);
  assert.equal(supportsColor({ isTTY: false }, {}), false);
  assert.equal(supportsColor({ isTTY: true }, { NO_COLOR: "1" }), false);
  assert.equal(supportsColor({ isTTY: true }, { TERM: "dumb" }), false);
  assert.equal(supportsColor({ isTTY: false }, { FORCE_COLOR: "1" }), true);
  assert.equal(supportsColor({ isTTY: true }, { FORCE_COLOR: "0" }), false);
});

test("coloured output styles the logo and link", () => {
  const text = renderStartup(facts(), { verbose: false, color: true });
  assert.match(text, /\x1b\[38;2;63;163;131m/, "brand green");
  assert.match(text, /\x1b\]8;;http:\/\/127\.0\.0\.1:8787/);
  assert.match(text, /\x1b\[4m/, "the URL is underlined");
});

function restore(overrides: Partial<RestoreReport> = {}): RestoreReport {
  return {
    restored: [],
    missingFile: [],
    outsideHistory: [],
    unavailable: [],
    ...overrides,
  };
}

test("restore output summarizes dropped sessions and hides paths unless verbose", () => {
  const report = restore({
    restored: [],
    missingFile: ["/a/gone.jsonl"],
    outsideHistory: ["/b/from-other-profile.jsonl"],
    unavailable: [{ sessionFile: "/c/kept.jsonl", message: "directory no longer exists" }],
  });
  const text = renderRestore(report, plain);
  assert.match(text, /forgot 1 session whose file no longer exists/);
  assert.match(text, /forgot 1 session from another installation's session history/);
  assert.match(text, /could not reopen kept\.jsonl: directory no longer exists/);
  assert.ok(!text.includes("/b/from-other-profile.jsonl"), "full paths belong behind --verbose");
  assert.ok(!text.includes("will be tried again"), "the retry reminder is verbose-only");

  const verbose = renderRestore(report, { verbose: true, color: false });
  assert.match(verbose, /\/b\/from-other-profile\.jsonl/);
  assert.match(verbose, /\/c\/kept\.jsonl/);
  assert.match(verbose, /will be tried again on the next start/);
});

test("restore output keeps the reopened wording the lifecycle check looks for", () => {
  const text = renderRestore(
    restore({ restored: [{ id: "s1" } as never] }),
    plain,
  );
  assert.match(text, /reopened 1 session from the last run/);
  assert.equal(renderRestore(restore(), plain), "", "a clean empty restore prints nothing");
});
