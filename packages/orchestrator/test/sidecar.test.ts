import { test } from "node:test";
import assert from "node:assert/strict";
import { crc32, deflateSync } from "node:zlib";
import { handleRequest, toolDefinitions } from "../src/sidecar.ts";
import { PROBE_CHECKS, VERB_NAMES } from "../src/sidecar-control.ts";

/** A real PNG of a known size, so a caption can be checked against bytes rather than against a stub. */
function png(width: number, height: number): string {
  const chunk = (type: string, body: Buffer): Buffer => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    const typed = Buffer.concat([Buffer.from(type, "latin1"), body]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(typed) >>> 0);
    return Buffer.concat([length, typed, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const raw = Buffer.alloc(height * (1 + width * 3));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}

/**
 * The sidecar's transport layer (ADR-0018). Pure: `handleRequest` is given a page thunk, so a test can
 * assert what the transport does WITHOUT a browser — which is the point of splitting it from the driver.
 *
 * The significant assertions are the negatives: `info` must not launch, and a refused target must not
 * launch either. A transport that starts a 200 MB process to answer "what do you serve?" or to refuse a
 * URL is a transport that can be made to spend resources by asking it for nothing.
 */

/**
 * The first TEXT block of a result.
 *
 * Narrowing rather than casting: `capture` now returns an IMAGE block followed by text, and a test that
 * assumed text would silently read undefined from a perfectly good result. Making the union explicit is what
 * forces each test to say which block it means.
 */
function firstText(result: { content: { type: string }[] }): string {
  const block = result.content.find((entry) => entry.type === "text") as { text?: string } | undefined;
  return block?.text ?? "";
}

const config = { executable: "/nonexistent/chrome", profileDir: "/nonexistent/profile", origin: "http://localhost:4173", token: "t", port: 0 };

/** A page thunk that records whether it was called, and fails loudly if the transport reaches for it. */
function pageGate(): { page: () => Promise<never>; called: () => boolean } {
  let called = false;
  return {
    page: async () => {
      called = true;
      throw new Error("the transport reached for a browser when it should not have");
    },
    called: () => called,
  };
}

test("the tool list is exactly the closed verb set", () => {
  const names = toolDefinitions().map((tool) => tool.name).sort();
  assert.deepEqual(names, [...VERB_NAMES].sort(), "a tool without a verb is a verb by another name");
});

test("the probe schema advertises a closed enum of checks, not free text", () => {
  // A free-text field would let a model propose an assertion; the enum is what makes "the agent chooses
  // WHICH checks, never authors one" true of the schema as well as of the parser.
  const probe = toolDefinitions().find((tool) => tool.name === "probe");
  assert.ok(probe !== undefined);
  const properties = probe.inputSchema["properties"] as Record<string, { items?: { enum?: string[] } }>;
  assert.deepEqual(properties["checks"]?.items?.enum, [...PROBE_CHECKS]);
});

test("info answers without launching a browser", () => {
  const gate = pageGate();
  return handleRequest(config, gate.page, "info", {}).then((result) => {
    assert.equal(gate.called(), false, "info must not spend a browser process to report a constant");
    const body = JSON.parse(firstText(result)) as { origin?: string; verbs?: string[] };
    assert.equal(body.origin, config.origin);
    assert.deepEqual(body.verbs, [...VERB_NAMES]);
  });
});

test("a refused target answers without launching a browser", async () => {
  for (const url of ["file:///etc/passwd", "http://localhost:9999/", "https://example.com/"]) {
    const gate = pageGate();
    const result = await handleRequest(config, gate.page, "capture", { url });
    assert.equal(gate.called(), false, `${url} must be refused before any browser work`);
    const body = JSON.parse(firstText(result)) as { kind?: string };
    assert.equal(body.kind, "refused", url);
  }
});

test("an unknown verb is refused and does not launch", async () => {
  const gate = pageGate();
  const result = await handleRequest(config, gate.page, "browser_evaluate", { expression: "1+1" });
  assert.equal(gate.called(), false);
  const body = JSON.parse(firstText(result)) as { kind?: string; reason?: string };
  assert.equal(body.kind, "refused");
  assert.equal(body.reason, "unknown-verb");
});

test("a verb carrying a smuggled CDP field is refused before the browser", async () => {
  const gate = pageGate();
  const result = await handleRequest(config, gate.page, "capture", {
    url: config.origin,
    method: "Runtime.evaluate",
  });
  assert.equal(gate.called(), false);
  const body = JSON.parse(firstText(result)) as { kind?: string; message?: string };
  assert.equal(body.kind, "refused");
  assert.match(body.message ?? "", /method/);
});

test("a refused call is not an MCP error", async () => {
  // `isError` is for the sidecar failing, not for the caller asking for something the policy forbids.
  // Marking a refusal as an error teaches a model to retry it; a structured refusal is an ANSWER.
  const gate = pageGate();
  const result = await handleRequest(config, gate.page, "capture", { url: "http://example.com/" });
  assert.notEqual(result.isError, true);
});

/**
 * A page that remembers, in order, what was done to it.
 *
 * One instance for a whole test, because that is what a sidecar has: `page()` is memoised, so a verb
 * revisits the same page rather than opening a new one. `at` models the page's own address, so `isAt`
 * answers about the page that exists instead of about the last URL it was told — which is the whole defect.
 */
function recordingPage() {
  const calls: string[] = [];
  let at: string | undefined;
  return {
    calls,
    page: {
      setViewport: async () => {
        calls.push("setViewport");
      },
      ensureViewport: async () => ({ width: 1280, height: 800 }),
      isAt: async (href: string) => {
        calls.push("isAt");
        return at === href;
      },
      navigate: async (url: string) => {
        calls.push("navigate");
        at = url;
        // `true` is the load completing. A refused load is a separate test below, because a fake that could not
        // say so made the refusal unreachable — the same shape as the defect it guards.
        return true;
      },
      capture: async () => {
        calls.push("capture");
        return { data: png(1280, 800), width: 1280, height: 800 };
      },
      viewport: async () => ({ width: 1280, height: 800 }),
      probe: async () => {
        calls.push("probe");
        return { verdict: "ok", viewport: { width: 1280, height: 800 }, problems: [] };
      },
      click: async () => {
        calls.push("click");
      },
      evaluate: async (expression: string) => {
        calls.push("evaluate");
        return { kind: "value", json: JSON.stringify({ expression, w: 60 * 16 }) };
      },
    },
  };
}

/** The gestures that reach the page. `setViewport` and `isAt` are bookkeeping, not events. */
const gestures = (calls: readonly string[]) =>
  calls.filter((call) => ["navigate", "capture", "probe", "click", "evaluate"].includes(call));

test("act does not reload a page the sidecar is already showing, so the click outlives it (issue #288)", async () => {
  // The defect stated as a sequence: every verb navigated first, so the click landed on a document the next
  // capture had already discarded. Revert the fix and this reads [navigate, capture, navigate, click,
  // navigate, capture] — the three loads and zero surviving clicks measured in the issue.
  const recorder = recordingPage();
  const page = async () => recorder.page as never;
  const url = config.origin + "/settings";

  const captured = await handleRequest(config, page, "capture", { url });
  assert.equal(captured.content[0]?.type, "image", "precondition: the first capture produced a picture");
  await handleRequest(config, page, "act", { url, clickSelector: "#open-settings" });
  await handleRequest(config, page, "probe", { url });
  await handleRequest(config, page, "capture", { url });

  assert.deepEqual(
    gestures(recorder.calls),
    ["navigate", "capture", "click", "probe", "capture"],
    "one load for the whole sequence: the click is followed by the page it changed",
  );
});

test("a different address on the same origin is still navigated to", async () => {
  // The fix must not become "never navigate": a verb naming another page has to reach it, or the sidecar
  // silently measures whichever page it happens to be on.
  const recorder = recordingPage();
  const page = async () => recorder.page as never;

  await handleRequest(config, page, "capture", { url: config.origin + "/" });
  await handleRequest(config, page, "capture", { url: config.origin + "/settings" });
  await handleRequest(config, page, "act", { url: config.origin + "/settings", clickSelector: "#save" });

  assert.deepEqual(gestures(recorder.calls), ["navigate", "capture", "navigate", "capture", "click"]);
});

test("eval returns the page's JSON, and does not reload a page it is already on", async () => {
  // `eval` is a measurement, so the sequence it exists for is measure → measure: a second expression that
  // discarded the first one's document would be the #288 defect in a new verb. Also asserted: the expression
  // reaches the driver, rather than being replaced by a fixed one.
  const recorder = recordingPage();
  const page = async () => recorder.page as never;
  const url = config.origin + "/";

  const first = await handleRequest(config, page, "eval", { url, expression: "document.title" });
  const second = await handleRequest(config, page, "eval", { url, expression: "document.body.clientWidth" });

  assert.deepEqual(gestures(recorder.calls), ["navigate", "evaluate", "evaluate"], "one load, two measurements");
  const body = JSON.parse(firstText(first)) as { expression?: string };
  assert.equal(body.expression, "document.title", "the caller's expression is what was evaluated");
  assert.equal(JSON.parse(firstText(second)).expression, "document.body.clientWidth");
});

test("eval's four failure shapes are four different, actionable errors (issue #322)", async () => {
  // The acceptance criterion is "a clear error naming the problem, not null". Collapsing these into one message
  // — or into an empty value — is the defect the issue reports about `probe`: a caller cannot tell "the
  // measurement was zero" from "the measurement could not be taken".
  const shapes: Record<string, { outcome: Record<string, unknown>; expect: RegExp }> = {
    threw: { outcome: { kind: "threw", message: "TypeError: x is null" }, expect: /TypeError: x is null/ },
    unserialisable: {
      outcome: { kind: "unserialisable", description: "HTMLDivElement" },
      expect: /no JSON form.*HTMLDivElement/,
    },
    tooLarge: { outcome: { kind: "too-large", chars: 400_000, limit: 262_144 }, expect: /400000 characters.*262144/ },
    timeout: { outcome: { kind: "timeout", timeoutMs: 5_000 }, expect: /did not finish within 5000 ms/ },
  };

  for (const [label, { outcome, expect }] of Object.entries(shapes)) {
    const page = async () =>
      ({
        setViewport: async () => {},
        ensureViewport: async () => {},
        isAt: async () => true,
        evaluate: async () => outcome,
      }) as never;
    const result = await handleRequest(config, page, "eval", { url: config.origin + "/", expression: "1" });
    assert.equal(result.isError, true, label + ": a failed measurement is an error, not an empty value");
    const body = firstText(result);
    assert.match(body, expect, label);
    // Half of "clear" is that it is not read as a refusal or as data: a JSON body here would look like a result.
    assert.equal(body.startsWith("{"), false, label + ": the error is prose, not a JSON payload");
  }
});

test("a successful eval is a value and NOT an error", async () => {
  // The other side of the line above. Marking a good measurement as an error teaches the model to retry it.
  const page = async () =>
    ({
      setViewport: async () => {},
      ensureViewport: async () => {},
      isAt: async () => true,
      evaluate: async () => ({ kind: "value", json: JSON.stringify({ w: 960 }) }),
    }) as never;
  const result = await handleRequest(config, page, "eval", { url: config.origin + "/", expression: "({})" });
  assert.notEqual(result.isError, true);
  assert.deepEqual(JSON.parse(firstText(result)), { w: 960 });
});

test("a verb that names no viewport does not reset the one a probe asked for (issue #322)", async () => {
  // The sequence the issue recorded as a "possible viewport leak": a phone-width probe, then a capture, then
  // a desktop probe, and the capture came back at the wrong width. It did — every non-probe verb silently set
  // 1280x800, so the capture a reader looked at described a layout no probe had asked for. The defect is the
  // RESET, not a leak: the fix is that only `probe` says anything about size.
  const recorder = recordingPage();
  const page = async () => recorder.page as never;
  const url = config.origin + "/";

  await handleRequest(config, page, "probe", { url, viewport: { width: 390, height: 844 }, checks: ["overflow"] });
  await handleRequest(config, page, "capture", { url });
  await handleRequest(config, page, "eval", { url, expression: "innerWidth" });

  const sized = recorder.calls.filter((call) => call === "setViewport").length;
  assert.equal(sized, 1, "only the probe may set a viewport; found " + sized + " resets");
  assert.deepEqual(gestures(recorder.calls), ["navigate", "probe", "capture", "evaluate"]);
});

test("a page that never loaded is a REFUSAL, not a clean verdict on the error page (reviewer report)", async () => {
  // The defect: a dev server that never started left the browser on *This site can't be reached*, and `capture`
  // returned a picture of it while `probe` said `verdict: ok` — an error page has no overflow, no low contrast and
  // no overlapping boxes. Two verbs, one clean-looking answer about a page the session did not write.
  //
  // The positive arm matters: a refusal that fired on every load would also pass the negative one.
  const pageFor = (landed: boolean) => {
    const calls: string[] = [];
    const page = {
      setViewport: async () => {},
      ensureViewport: async () => {},
      isAt: async () => false,
      navigate: async () => landed,
      capture: async () => ({ data: "aGVsbG8=", width: 1280, height: 800 }),
      probe: async () => ({ verdict: "ok", viewport: { width: 1280, height: 800 }, problems: [] }),
      evaluate: async () => ({ kind: "value", json: "1" }),
      viewport: async () => ({ width: 1280, height: 800 }),
    };
    return { page: async () => page as never, calls };
  };

  for (const verb of ["probe", "capture", "eval"] as const) {
    const failed = pageFor(false);
    const args = verb === "eval" ? { url: config.origin + "/", expression: "document.title" } : { url: config.origin + "/" };
    const result = await handleRequest(config, failed.page, verb, args);
    const body = JSON.parse(firstText(result)) as { kind?: string; message?: string };
    assert.equal(body.kind, "refused", verb + " must refuse a page that did not load");
    assert.match(body.message ?? "", /did not finish loading/, verb + " must name the cause");
    assert.match(body.message ?? "", /5000|15000/, "and the bound it waited");
    assert.notEqual(result.isError, true, verb + ": a refusal is an ANSWER, not an MCP error — an error teaches a model to retry it");
  }

  const loaded = pageFor(true);
  const ok = await handleRequest(config, loaded.page, "probe", { url: config.origin + "/" });
  const body = JSON.parse(firstText(ok)) as { verdict?: string };
  assert.equal(body.verdict, "ok", "a page that loaded is measured normally");
});

test("capture returns an IMAGE content block, not base64 inside a text block", async () => {
  // The difference is the whole user-visible feature. Pi forwards an `image` block as an image, so the picture
  // appears in the transcript. The same bytes wrapped in a text block arrive as a wall of base64: thousands of
  // tokens spent on a string nobody can look at. A test asserting `content[0].type` is the only thing that
  // holds this, because both shapes "work" from the model's point of view.
  const config = { executable: "/nonexistent/chrome", profileDir: "/nonexistent/profile", origin: "http://localhost:4173", token: "t", port: 0 };
  const fakePage = {
    setViewport: async () => {},
    ensureViewport: async () => ({ width: 1280, height: 800 }),
    // Nowhere yet, so this capture navigates: the surface under test here is the content block, not the reuse.
    isAt: async () => false,
    navigate: async () => true,
    capture: async () => ({ data: png(1280, 800), width: 1280, height: 800 }),
  };
  const result = await handleRequest(config, (async () => fakePage) as never, "capture", {
    url: "http://localhost:4173/",
  });
  assert.equal(result.content[0]?.type, "image", "the first block must be an image");
  const image = result.content[0] as unknown as { data?: string; mimeType?: string };
  assert.equal(image.data, png(1280, 800), "the bytes pass through unchanged");
  assert.equal(image.mimeType, "image/png");
  // And a text block accompanies it, so the transcript says WHAT was captured.
  assert.equal(result.content[1]?.type, "text");
});

/**
 * A page that ANSWERS like a driver, so the caption can be checked against a picture of a known size.
 *
 * `handleRequest` is the seam the caption lives behind: it builds the reply from whatever `capture` returned,
 * so a fake driver returning a 1280x2412 image is enough to ask whether the sentence agrees with it — which
 * is precisely the question the shipped literal could never be asked (issue #321).
 */
function answeringPage(shot: {
  width: number;
  height: number;
  clip?: { x: number; y: number; width: number; height: number };
}) {
  /**
   * The fake keeps the driver's own rule — `setViewport` always applies, `ensureViewport` only when nothing
   * has been named — so it can tell the two apart. A fake that ignored the difference would make the viewport
   * test pass whichever method the transport chose, which is the "a guard cannot fail" shape this repository
   * keeps finding.
   */
  const applied: { width: number; height: number }[] = [];
  let current: { width: number; height: number } | undefined;
  return {
    get viewports() {
      return applied;
    },
    page: {
      setViewport: async (viewport: { width: number; height: number }) => {
        applied.push(viewport);
        current = viewport;
      },
      ensureViewport: async (viewport: { width: number; height: number }) => {
        if (current === undefined) {
          applied.push(viewport);
          current = viewport;
        }
        return current;
      },
      isAt: async () => true,
      navigate: async () => {},
      capture: async () => ({ data: png(shot.width, shot.height), ...shot }),
      probe: async () => ({ verdict: "ok", viewport: { width: 1280, height: 800 }, problems: [] }),
      click: async () => {},
    },
  };
}

/** Any `1280x800`-shaped claim, so a caption can be checked for sizes it should not mention. */
const SIZE_PATTERN = /\d{2,5}x\d{2,5}/;

test("the caption names the dimensions the image ACTUALLY has (issue #321)", async () => {
  // Table 1 of the issue, as a test. Every row used to read "captured the viewport at 1280x800": a 1280x300
  // clip, a 1280x1600 clip, and a fullPage that returned the viewport were all described identically, so the
  // one caller that cannot see the image — the `mcp({tool})` proxy — had no way to notice a cropped picture.
  //
  // Falsified by restoring the literal: the first assertion then reads 1280x800 for a 1280x2412 image.
  const cases = [
    { args: {}, shot: { width: 1280, height: 800 }, expect: /1280x800/ },
    { args: { fullPage: true }, shot: { width: 1280, height: 2412 }, expect: /full page at 1280x2412/ },
    {
      args: { clip: { x: 0, y: 900, width: 1280, height: 300 } },
      shot: { width: 1280, height: 300, clip: { x: 0, y: 900, width: 1280, height: 300 } },
      expect: /region x=0 y=900 1280x300: 1280x300/,
    },
    {
      args: { clip: { x: 0, y: 0, width: 1280, height: 1600 } },
      shot: { width: 1280, height: 1600, clip: { x: 0, y: 0, width: 1280, height: 1600 } },
      expect: /1280x1600/,
    },
  ];
  for (const entry of cases) {
    const page = answeringPage(entry.shot);
    const result = await handleRequest(config, (async () => page.page) as never, "capture", {
      url: config.origin + "/",
      ...entry.args,
    });
    const text = firstText(result);
    assert.match(text, entry.expect, "the caption must describe " + JSON.stringify(entry.args));
    // The direct form of the defect: the caption must not name ANY size but the one the image has.
    assert.ok(
      !SIZE_PATTERN.test(text.replaceAll(entry.shot.width + "x" + entry.shot.height, "")),
      "the caption names a size the image does not have: " + text,
    );
  }
});

test("a caption and the image it accompanies always agree (issue #321)", async () => {
  // The general form of the defect, and the assertion that makes a regression impossible rather than merely
  // unlikely: whatever the driver produced, the sentence quotes it. This is what a caption IS.
  for (const shot of [
    { width: 640, height: 480 },
    { width: 1280, height: 2600 },
    { width: 733, height: 101 },
  ]) {
    const page = answeringPage(shot);
    const result = await handleRequest(config, (async () => page.page) as never, "capture", {
      url: config.origin + "/",
      fullPage: true,
    });
    assert.ok(
      firstText(result).includes(shot.width + "x" + shot.height),
      "the caption must quote the produced size " + shot.width + "x" + shot.height,
    );
  }
});

test("a clip that had to be trimmed says so, because it is not the picture that was asked for", async () => {
  const asked = { x: 0, y: 2000, width: 1280, height: 900 };
  const page = answeringPage({ width: 1280, height: 400, clip: { x: 0, y: 2000, width: 1280, height: 400 } });
  const result = await handleRequest(config, (async () => page.page) as never, "capture", {
    url: config.origin + "/",
    clip: asked,
  });
  const text = firstText(result);
  assert.match(text, /trimmed/, "a caller holding only the caption must learn that the region was cut");
  assert.match(text, /1280x400/);
});

test("a probe's viewport is the one a later capture keeps (issue #321)", async () => {
  // The transport hardcoded {1280,800} for every verb but `probe`, so a measurement at 640x480 was followed
  // by a picture at 1280x800 — and the caption said 1280x800 either way. Measured on the installed build:
  // `probe(viewport: 640x480)` then `capture` produced a 1280x800 image.
  const page = answeringPage({ width: 640, height: 480 });
  const session = (async () => page.page) as never;
  await handleRequest(config, session, "probe", { url: config.origin + "/", viewport: { width: 640, height: 480 } });
  await handleRequest(config, session, "capture", { url: config.origin + "/" });
  assert.deepEqual(page.viewports.at(-1), { width: 640, height: 480 }, "the capture renders at the size measured");
  assert.match(firstText(await handleRequest(config, session, "capture", { url: config.origin + "/" })), /640x480/);
});

test("clip and fullPage together are refused before a browser is touched", async () => {
  // A caller naming both is asking for two different pictures. Either answer would be a guess, and the
  // caption would then report that guess as a measurement.
  const gate = pageGate();
  const result = await handleRequest(config, gate.page, "capture", {
    url: config.origin + "/",
    clip: { x: 0, y: 0, width: 10, height: 10 },
    fullPage: true,
  });
  assert.equal(gate.called(), false, "refused before any browser work");
  const body = JSON.parse(firstText(result)) as { kind?: string; message?: string };
  assert.equal(body.kind, "refused");
  assert.match(body.message ?? "", /clip and fullPage cannot be combined/);
});
