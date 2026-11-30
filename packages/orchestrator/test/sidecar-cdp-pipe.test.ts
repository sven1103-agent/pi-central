import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { deflateSync, crc32 } from "node:zlib";
import { CdpPage, pngSize } from "../src/sidecar-cdp-pipe.ts";

/**
 * The pipe transport, exercised against synthetic frames.
 *
 * This is the only way to test it without a browser, and the properties worth testing are exactly the ones
 * that bit: where `sessionId` goes, how frames are split, and that a command with no answer fails instead of
 * hanging. Each was a real defect, so each gets an assertion rather than a comment.
 *
 * The capture tests added for issue #321 are behavioural rather than static, on purpose. The static file
 * (`sidecar-cdp.test.ts`) guards the one rule that must never change — no caller input becomes source — and
 * it passed green through every day this defect shipped, because it never looked at a PARAMETER or a reply.
 * What a fake browser can check is exactly what was wrong: which CDP parameters a request produces, and what
 * size the reply claims.
 */

/** A fake browser: collects what the client writes, answers what the test tells it to. */
function fakeBrowser() {
  const toBrowser = new PassThrough();
  const fromBrowser = new PassThrough();
  const written: string[] = [];
  toBrowser.on("data", (chunk) => written.push(String(chunk)));
  const child = { stdio: [null, null, null, toBrowser, fromBrowser] } as never;

  /**
   * Reply as soon as a command is WRITTEN, rather than on a timer.
   *
   * The handshake used to be `setImmediate` for the first answer and `setTimeout(…, 5)` for the rest, which
   * is a race rather than a script: `Target.attachToTarget` is only written after the client has received AND
   * processed the answer to `Target.getTargets`, so a reply due 5 ms after the test started could fire before
   * the command it was answering existed. Measured on `main`, untouched: 3 failures in 15 runs, with
   * `CDP Target.attachToTarget did not answer within 500 ms`. Hooking the write removes the timing entirely.
   */
  const listeners: (() => void)[] = [];
  const write = toBrowser.write.bind(toBrowser);
  toBrowser.write = ((chunk: string, ...rest: unknown[]): boolean => {
    const result = write(chunk, ...(rest as []));
    for (const listener of listeners) listener();
    return result;
  }) as typeof toBrowser.write;

  return {
    child,
    written,
    /** Called after every command the client writes. */
    onWrite: (listener: () => void) => listeners.push(listener),
    /** Send one raw frame TO the client. */
    reply: (frame: unknown) => fromBrowser.write(JSON.stringify(frame) + "\0"),
    frames: () => written.join("").split("\0").filter((f) => f !== "").map((f) => JSON.parse(f)),
  };
}

type FakeBrowser = ReturnType<typeof fakeBrowser>;

/**
 * Bring a fake browser up as an open page, answering each command the moment it is written.
 *
 * Every handshake below is this, and none of them has a timer in it: a reply is computed from the frame that
 * was actually sent, so there is nothing to race.
 */
async function openFakePage(
  options: { documentSize?: { width: number; height: number }; viewport?: { width: number; height: number } } = {},
) {
  const documentSize = options.documentSize ?? { width: 1280, height: 2400 };
  const viewport = options.viewport ?? { width: 1280, height: 800 };
  const browser = fakeBrowser();
  const seen = new Set<number>();
  const sweep = (): void => {
    for (const frame of browser.frames()) {
      if (seen.has(frame.id)) continue;
      seen.add(frame.id);
      let result: unknown = {};
      if (frame.method === "Target.getTargets") {
        result = { targetInfos: [{ type: "page", targetId: "T1" }] };
      } else if (frame.method === "Target.attachToTarget") {
        result = { sessionId: "S1" };
      } else if (frame.method === "Page.getLayoutMetrics") {
        result = { cssContentSize: { x: 0, y: 0, ...documentSize }, cssLayoutViewport: { ...viewport } };
      } else if (frame.method === "Page.captureScreenshot") {
        const clip = frame.params["clip"] as { width: number; height: number } | undefined;
        result = { data: png(clip?.width ?? viewport.width, clip?.height ?? viewport.height) };
      } else if (frame.method === "Runtime.evaluate") {
        result = { result: { value: viewport } };
      }
      browser.reply({ id: frame.id, result });
    }
  };
  // Listening BEFORE the first command, and one sweep as well: `open` writes `Target.getTargets` while this
  // function is still synchronously constructing it, so a listener registered afterwards would miss it.
  browser.onWrite(sweep);
  sweep();
  const page = await CdpPage.open({ child: browser.child, timeoutMs: 500 });
  return {
    page,
    browser,
    shotFrames: () => browser.frames().filter((frame) => frame.method === "Page.captureScreenshot"),
    done: () => page.close(),
  };
}

/** Answer only the frames a test did not want answered, so a deliberate silence stays possible. */
function replyTo(browser: FakeBrowser, match: (frame: { method: string; id: number }) => boolean, result: unknown): void {
  const answered = new Set<number>();
  const sweep = (): void => {
    for (const frame of browser.frames()) {
      if (answered.has(frame.id) || !match(frame)) continue;
      answered.add(frame.id);
      browser.reply({ id: frame.id, result });
    }
  };
  browser.onWrite(sweep);
  sweep();
}

/**
 * A real PNG of a known size, built rather than stubbed.
 *
 * Handing the driver a base64 blob with a fabricated header would test the parser against its own fixture
 * and nothing else; this is a valid image, so `pngSize` is reading bytes a browser could have produced
 * and a wrong offset fails the assertion rather than agreeing with itself.
 */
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
  header[8] = 8; // bit depth
  header[9] = 2; // truecolour
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) raw[y * (1 + width * 3)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}

test("sessionId rides the envelope, never inside params", async () => {
  // The defect: with `flatten: true`, a sessionId inside `params` addresses the BROWSER target, which has no
  // page methods — and the answer is "'Page.enable' wasn't found", which reads like a version mismatch.
  const { page, browser } = await openFakePage();
  const frames = browser.frames();
  const enable = frames.find((frame) => frame.method === "Page.enable");
  assert.ok(enable !== undefined, "Page.enable must have been sent");
  assert.equal(enable.sessionId, "S1", "the session id belongs in the envelope");
  assert.equal(enable.params.sessionId, undefined, "and MUST NOT be inside params");
  // The bootstrap calls carry no session: Target.* belongs to the browser target.
  assert.equal(frames[0].sessionId, undefined, "Target.getTargets is addressed to the browser");
  await page.close();
});

test("frames are split on NUL, not on newline", async () => {
  // A CDP payload can contain a newline inside a string (a page title, a verdict message). Splitting on LF
  // would corrupt it, which is why the separator is the protocol's own.
  const { page } = await openFakePage();
  const result = await page.capture();
  // The frame carries no newline, so what this proves is that the client RESOLVED — i.e. the NUL split found
  // the frame rather than waiting for a newline that never comes. The image is a real PNG because `capture`
  // now parses the header: a fabricated blob would make this a test of the parser instead.
  assert.deepEqual(pngSize(result.data), { width: 1280, height: 800 });
  await page.close();
});

test("isAt compares parsed URLs, so a spelling difference cannot force a reload (issue #288)", async () => {
  // The reload the fix removes was invisible while every verb navigated. Its return would be silent, so the
  // rule is asserted rather than described: what the page reports and what the caller wrote are normalised
  // the same way, and a query or a fragment is a DIFFERENT address rather than decoration.
  const browser = fakeBrowser();
  const locations = new Map<number, unknown>();
  let nextLocation: unknown;
  /** Answer each evaluation with whatever the CURRENT expectation says a page at that address would report. */
  browser.onWrite(() => {
    for (const frame of browser.frames()) {
      if (frame.id === undefined || locations.has(frame.id)) continue;
      let result: unknown;
      if (frame.method === "Target.getTargets") result = { targetInfos: [{ type: "page", targetId: "T1" }] };
      else if (frame.method === "Target.attachToTarget") result = { sessionId: "S1" };
      else if (frame.method === "Runtime.evaluate") result = { result: { value: nextLocation } };
      else result = {};
      locations.set(frame.id, result);
      browser.reply({ id: frame.id, result });
    }
  });
  const page = await CdpPage.open({ child: browser.child, timeoutMs: 500 });

  /** Answer the next evaluation with a location, as a page at that address would. */
  const isAt = (href: string, location: unknown): Promise<boolean> => {
    nextLocation = location;
    return page.isAt(href);
  };

  assert.equal(await isAt("http://localhost:4173/", "http://localhost:4173/"), true);
  assert.equal(
    await isAt("http://localhost:4173/", "http://localhost:4173/settings"),
    false,
    "a different path is a different page",
  );
  assert.equal(
    await isAt("http://localhost:4173/settings?tab=general", "http://localhost:4173/settings"),
    false,
    "a query names state the caller asked for, so it must be navigated to",
  );
  assert.equal(
    await isAt("http://localhost:4173/a b", "http://localhost:4173/a%20b"),
    true,
    "the same address spelled two ways is the same address: a string test would reload here",
  );
  assert.equal(
    await isAt("http://localhost:4173/", undefined),
    false,
    "a page that cannot report its address is not assumed to be the right one",
  );
  await page.close();
});

/** Open a page against a fake browser, answering the four bootstrap calls. */
async function openedPage() {
  const browser = fakeBrowser();
  const opened = CdpPage.open({ child: browser.child, timeoutMs: 500 });
  setImmediate(() => browser.reply({ id: 1, result: { targetInfos: [{ type: "page", targetId: "T1" }] } }));
  setTimeout(() => browser.reply({ id: 2, result: { sessionId: "S1" } }), 5);
  setTimeout(() => browser.reply({ id: 3, result: {} }), 10);
  setTimeout(() => browser.reply({ id: 4, result: {} }), 15);
  return { browser, page: await opened };
}

test("eval sends the caller's expression, keeps the HANDLE, and does not pre-flatten a promise", async () => {
  // The first version sent `returnByValue: true`, which is what turned every pending promise into `{}`: the
  // serialiser has no other way to describe one. A handle is what keeps the promise's identity — and its
  // rejection — for the second round trip to find. Asserted on the frame because that is where it is observable.
  //
  // Driven by reacting to the frames the driver has SENT, not by a timer schedule. The first version answered on a
  // 5/15/30 ms schedule and went flaky: under load the read-out reply could arrive before the read-out call
  // existed, so it carried the probe's already-consumed id and the evaluation never settled. A fake that answers
  // what it is asked is deterministic.
  const { browser, page } = await openedPage();
  /**
   * Answer the oldest call THIS TEST is waiting on.
   *
   * Scoped to `evaluate` and `callFunctionOn`, and that scoping is load-bearing: the first version walked every
   * frame in the buffer, so it re-answered `Target.getTargets`, `Page.enable` and the rest of the bootstrap —
   * whose ids the client had already consumed — and the evaluation never settled. A fake browser has a history;
   * a test that answers "the next frame" answers the wrong one.
   */
  const answered = new Set<string>();
  const pump = (): void => {
    const frames = browser.frames();
    const next = frames.find(
      (frame) =>
        !answered.has(String(frame.id)) &&
        (frame.method === "Runtime.evaluate" || frame.method === "Runtime.callFunctionOn"),
    );
    if (next === undefined) return;
    answered.add(String(next.id));
    const probes = frames.filter((frame) => frame.method === "Runtime.callFunctionOn").length;
    if (next.method !== "Runtime.callFunctionOn") {
      browser.reply({ id: next.id, result: { result: { type: "object", objectId: "obj-1" } } });
    } else if (probes === 1) {
      // The promise probe: not promise-like, so the next call reads the same handle out by value.
      browser.reply({ id: next.id, result: { result: { type: "boolean", value: false } } });
    } else {
      browser.reply({ id: next.id, result: { result: { type: "object", value: { w: 960 } } } });
    }
  };

  const pending = page.evaluate("(() => ({ w: 960 }))()", 1_000, 1024);
  // One pump per round trip: the driver issues the next call only after the previous answer is parsed.
  for (let turn = 0; turn < 3; turn += 1) {
    await new Promise<void>((done) => setTimeout(done, 2));
    pump();
  }

  const outcome = await pending;
  const evaluate = browser.frames().find((frame) => frame.method === "Runtime.evaluate");
  assert.ok(evaluate !== undefined);
  assert.equal(evaluate.params.expression, "(() => ({ w: 960 }))()", "the caller's text is what is evaluated");
  assert.equal(evaluate.params.returnByValue, false, "a handle is requested, or a promise cannot be recognised");
  assert.equal(evaluate.params.awaitPromise, false, "the first call must not await: it asks what this IS");
  assert.equal(evaluate.params.timeout, 1_000, "the page gets the caller's deadline, not a fixed one");
  assert.deepEqual(outcome, { kind: "value", json: '{"w":960}' });
  await page.close();
});

test("a promise is AWAITED, and its settled value is the answer (the defect a reviewer found)", async () => {
  // Measured before the fix: all three of these came back as `{}` in 2-3 ms, including one that awaited a 2000 ms
  // sleep under a 1000 ms bound — which is what proves nothing was awaiting anything. The record `void` would have
  // been the cheap fix and it is not enough: `(async () => { await tick(); return 1 })()` also returns undefined.
  const { browser, page } = await openedPage();
  const pending = page.evaluate("(async () => { await tick(); return { resolved: true } })()", 1_000, 1024);
  setTimeout(() => {
    const frame = browser.frames().filter((entry) => entry.method === "Runtime.evaluate").pop();
    browser.reply({ id: frame.id, result: { result: { type: "object", subtype: "promise", objectId: "prom-1" } } });
  }, 5);
  setTimeout(() => {
    const frame = browser.frames().find((entry) => entry.method === "Runtime.callFunctionOn");
    assert.ok(frame !== undefined, "the driver must ask whether the handle is promise-like");
    assert.equal(frame.params.objectId, "prom-1");
    browser.reply({ id: frame.id, result: { result: { type: "boolean", value: true } } });
  }, 15);
  setTimeout(() => {
    const frame = browser.frames().find((entry) => entry.method === "Runtime.awaitPromise");
    assert.ok(frame !== undefined, "a promise-like handle must be awaited, not read as a value");
    assert.equal(frame.params.promiseObjectId, "prom-1");
    assert.equal(frame.params.returnByValue, true, "awaiting must also serialise the settled value");
    browser.reply({ id: frame.id, result: { result: { type: "object", value: { resolved: true } } } });
  }, 25);
  const outcome = await pending;
  assert.deepEqual(outcome, { kind: "value", json: '{"resolved":true}' });
  await page.close();
});

test("a promise that REJECTS reports the rejection, not success", async () => {
  // The second lie in the same family: with `returnByValue` the rejection was never observed, so a rejected
  // promise read as a successful `{}`. `Runtime.awaitPromise` carries `exceptionDetails` for a rejection — but
  // only if the second response is checked, which is why the two round trips share one `problem()`.
  const { browser, page } = await openedPage();
  const pending = page.evaluate("Promise.reject(new Error('nope'))", 1_000, 1024);
  setTimeout(() => {
    const frame = browser.frames().filter((entry) => entry.method === "Runtime.evaluate").pop();
    browser.reply({ id: frame.id, result: { result: { type: "object", subtype: "promise", objectId: "prom-2" } } });
  }, 5);
  setTimeout(() => {
    const frame = browser.frames().find((entry) => entry.method === "Runtime.callFunctionOn");
    browser.reply({ id: frame.id, result: { result: { type: "boolean", value: true } } });
  }, 15);
  setTimeout(() => {
    const frame = browser.frames().find((entry) => entry.method === "Runtime.awaitPromise");
    browser.reply({
      id: frame.id,
      result: {
        result: { type: "object", subtype: "error" },
        exceptionDetails: { text: "Uncaught (in promise)", exception: { description: "Error: nope" } },
      },
    });
  }, 25);
  const outcome = await pending;
  assert.equal(outcome.kind, "threw", "a rejection is a failure, never a value");
  if (outcome.kind === "threw") assert.match(outcome.message, /nope/);
  await page.close();
});

test("the caller's bound covers the WHOLE evaluation, not each round trip", async () => {
  // Awaiting makes one call into as many as three. A per-call budget would let a caller ask for 60 ms and be made
  // to wait 180 — the bound being decorative, which is the one thing it must not be.
  //
  // The assertion has teeth only because each round trip ANSWERS: all three resolve immediately, and the deadline
  // still expires before the third. A test that stayed silent throughout would be measuring the transport timeout
  // instead, which is a different guard — found by reverting to a per-call budget and watching this pass.
  const { browser, page } = await openedPage();
  const started = Date.now();
  const pending = page.evaluate("Promise.resolve(1)", 60, 1024);
  // Each answer arrives promptly; the total is what must not.
  for (let ordinal = 0; ordinal < 3; ordinal += 1) {
    setTimeout(() => {
      const frames = browser.frames();
      const target = frames[frames.length - 1];
      if (target === undefined) return;
      if (target.method === "Runtime.evaluate") {
        browser.reply({ id: target.id, result: { result: { type: "object", subtype: "promise", objectId: "prom-3" } } });
      } else if (target.method === "Runtime.callFunctionOn") {
        browser.reply({ id: target.id, result: { result: { type: "boolean", value: true } } });
      } else {
        browser.reply({ id: target.id, result: { result: { type: "number", value: 1 } } });
      }
    }, 45 + ordinal * 45);
  }
  const outcome = await pending;
  const elapsed = Date.now() - started;
  assert.equal(outcome.kind, "timeout", "an evaluation that outlives its one deadline is a stated timeout");
  assert.ok(elapsed < 2000, "the whole verb must stay inside the caller's bound; took " + elapsed + " ms");
  await page.close();
});

test("a result with no value is unserialisable, never undefined read as an empty measurement", async () => {
  // The defect this exists to prevent, and it is invisible in the happy path: `returnByValue` answers an
  // unserialisable result as {type, description} with NO `value` key. Reading `result.value` then yields
  // `undefined`, `JSON.stringify` yields `undefined`, and a caller receives "no measurement" for a
  // measurement that was refused. #322 asks for the opposite by name.
  const { browser, page } = await openedPage();
  const pending = page.evaluate("document.body", 1_000, 1024);
  setTimeout(() => {
    const frame = browser.frames().filter((entry) => entry.method === "Runtime.evaluate").pop();
    browser.reply({ id: frame.id, result: { result: { type: "object", subtype: "node", description: "body" } } });
  }, 5);
  const outcome = await pending;
  assert.equal(outcome.kind, "unserialisable");
  if (outcome.kind === "unserialisable") assert.match(outcome.description, /body/);
  await page.close();
});

test("an expression that throws reports the page's own message, not a wrapper", async () => {
  const { browser, page } = await openedPage();
  const pending = page.evaluate("nope.value", 1_000, 1024);
  setTimeout(() => {
    const frame = browser.frames().filter((entry) => entry.method === "Runtime.evaluate").pop();
    browser.reply({
      id: frame.id,
      result: {
        result: { type: "object", subtype: "error" },
        exceptionDetails: { text: "Uncaught", exception: { description: "TypeError: nope is undefined" } },
      },
    });
  }, 5);
  const outcome = await pending;
  assert.deepEqual(outcome, { kind: "threw", message: "TypeError: nope is undefined" });
  await page.close();
});

test("eval's size cap is enforced on the serialised answer", async () => {
  const { browser, page } = await openedPage();
  const pending = page.evaluate("huge()", 1_000, 20);
  setTimeout(() => {
    const frame = browser.frames().filter((entry) => entry.method === "Runtime.evaluate").pop();
    browser.reply({ id: frame.id, result: { result: { type: "string", value: "x".repeat(200) } } });
  }, 5);
  const outcome = await pending;
  assert.equal(outcome.kind, "too-large");
  if (outcome.kind === "too-large") {
    assert.equal(outcome.chars, 202, "the JSON, quotes included, is what was measured");
    assert.equal(outcome.limit, 20);
  }
  await page.close();
});

test("an eval that never finishes is a stated timeout, within the caller's bound plus the margin", async () => {
  // The bound that matters is wall-clock, and the falsification is the elapsed assertion: with the transport
  // left on its 20 s default, this test still passes but takes twenty seconds — which is exactly how the
  // earlier `open()` defect was found. 60 + 500 ms of margin is the ceiling here.
  const { browser, page } = await openedPage();
  const started = Date.now();
  const outcome = await page.evaluate("while(true){}", 60, 1024);
  const elapsed = Date.now() - started;
  assert.deepEqual(outcome, { kind: "timeout", timeoutMs: 60 });
  assert.ok(elapsed < 2500, "the caller's 60 ms bound must apply, not a default; took " + elapsed + " ms");
  await page.close();
});

test("a command with no answer fails the call, within the timeout the CALLER asked for", async () => {
  // The failure shape this repository has produced twice: a process that never writes anything and never
  // exits. A timeout turns that into a stated error with the method named in it.
  //
  // The elapsed-time assertion is the part that has teeth. The first version of this test only awaited the
  // rejection, so it passed in 20 SECONDS — the default timeout — because open() ignored the caller's value.
  // A test that reports 20 s for a 60 ms request is telling you something; assert it rather than noticing it.
  const browser = fakeBrowser();
  const started = Date.now();
  const opened = CdpPage.open({ child: browser.child, timeoutMs: 60 });
  setImmediate(() => browser.reply({ id: 1, result: { targetInfos: [{ type: "page", targetId: "T1" }] } }));
  setTimeout(() => browser.reply({ id: 2, result: { sessionId: "S1" } }), 5);
  // Deliberately silent for the enable calls.
  await assert.rejects(opened, /Page\.enable did not answer/);
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 3000, "the caller's 60 ms timeout must apply; open() took " + elapsed + " ms");
});

test("the size a capture reports is the PNG's, not the request's (issue #321)", async () => {
  // THE defect. The reply text read "captured the viewport at 1280x800" for every capture — derived from the
  // viewport the transport had hardcoded, never from the image. A caller using the `mcp({tool})` proxy gets
  // the caption and no image, so it could not learn that its 1280x2412 page had come back as 800 px.
  //
  // Falsified by returning `width: 0, height: 0` from `capture` instead of parsing the header: the assertion
  // below then reads 0x0 for a 1280x2412 image.
  const { page, done } = await openFakePage();
  const shot = await page.capture(undefined, false);
  assert.deepEqual({ width: shot.width, height: shot.height }, { width: 1280, height: 800 });
  const tall = await page.capture(undefined, true);
  assert.deepEqual({ width: tall.width, height: tall.height }, { width: 1280, height: 2400 });
  await done();
});

test("fullPage sends captureBeyondViewport AND a clip over the document size (issue #321)", async () => {
  // The flag alone changes nothing: measured, `captureBeyondViewport: true` with no clip returns byte-for-byte
  // the viewport. So the guard has to be on the CLIP, which is why this test asserts both parameters rather
  // than the flag. Revert `capture` to setting the flag alone and this fails on `clip === undefined` — the
  // shape that shipped and passed the whole suite.
  const { page, shotFrames, done } = await openFakePage({ documentSize: { width: 1280, height: 2600 } });
  await page.capture(undefined, true);
  const sent = shotFrames().at(-1);
  assert.ok(sent !== undefined, "precondition: a capture was sent");
  assert.equal(sent.params["captureBeyondViewport"], true, "the flag is set");
  assert.deepEqual(
    sent.params["clip"],
    { x: 0, y: 0, width: 1280, height: 2600, scale: 1 },
    "and the clip covers the whole document, which is what makes the flag mean anything",
  );
  await done();
});

test("a plain capture sends no clip and no flag, so it stays the viewport", async () => {
  // The other half of the fix: `fullPage` must not change what a plain call does. A driver that started
  // clipping every capture would silently turn "look at my page" into "look at the top 800 px of it".
  const { page, shotFrames, done } = await openFakePage();
  await page.capture();
  const sent = shotFrames().at(-1);
  assert.ok(sent !== undefined);
  assert.equal(sent.params["clip"], undefined, "no clip");
  assert.equal(sent.params["captureBeyondViewport"], undefined, "and no flag");
  await done();
});

test("a clip inside the document is sent exactly as asked (the behaviour that already worked)", async () => {
  const { page, shotFrames, done } = await openFakePage();
  const clip = { x: 10, y: 20, width: 100, height: 50 };
  const shot = await page.capture(clip);
  const sent = shotFrames().at(-1);
  assert.ok(sent !== undefined);
  assert.deepEqual(sent.params["clip"], { ...clip, scale: 1 });
  assert.deepEqual({ width: shot.width, height: shot.height }, { width: 100, height: 50 });
  assert.deepEqual(shot.clip, clip, "the result names the region, which is what the caption reads");
  await done();
});

test("a clip past the document's edge is trimmed, and the result says so (issue #321)", async () => {
  // Measured: the browser fills anything past the document with transparent white rather than refusing, so a
  // caller asking for 900 px starting 2000 px down a 2400 px page gets 400 px of picture and 500 px of white
  // in a correctly-sized rectangle. Trimmed, the image is the page.
  const { page, shotFrames, done } = await openFakePage({ documentSize: { width: 1280, height: 2400 } });
  const shot = await page.capture({ x: 0, y: 2000, width: 1280, height: 900 });
  assert.deepEqual(shot.clip, { x: 0, y: 2000, width: 1280, height: 400 }, "trimmed to the document");
  assert.deepEqual({ width: shot.width, height: shot.height }, { width: 1280, height: 400 });
  assert.deepEqual(shotFrames().at(-1)?.params["clip"], { x: 0, y: 2000, width: 1280, height: 400, scale: 1 });
  await done();
});

test("a clip wholly outside the document is a refusal, never a blank success (issue #321)", async () => {
  // The third defect, and the one that cost turns: a clip at y=1400 on a page whose visible area ends at 800
  // returned 1280x300 of pure white with a success caption, which looks exactly like a render that failed.
  // Triaged as either "scroll it into view" or "refuse". Refused, because scrolling changes which picture a
  // DOCUMENT coordinate names — the same y would then be a different part of the page, which is a worse
  // surprise than an error naming the document's size.
  const { page, shotFrames, done } = await openFakePage({ documentSize: { width: 1280, height: 1200 } });
  await assert.rejects(
    page.capture({ x: 0, y: 5000, width: 1280, height: 300 }),
    /outside the document, which is 1280x1200/,
    "the refusal must name the document's size, because that is the number the caller needs next",
  );
  assert.equal(shotFrames().length, 0, "and nothing was captured, so there is no blank image to misread");
  await done();
});

test("every clip asks for captureBeyondViewport, because a clip is a DOCUMENT coordinate (issue #321)", async () => {
  // Measured against a colour-banded page: with the page scrolled, a 200 px band at document y=0 came back
  // pure white — the region was above the viewport, and the browser only composites what is on screen. With
  // the flag it returned the real band. For a clip inside the current view the two are byte-identical, so the
  // flag costs nothing when it is not needed.
  //
  // This is the assertion that makes the "below the fold" defect impossible: without it, the failure depends
  // on how far the page happens to be scrolled, which is state no caller named.
  const { page, shotFrames, done } = await openFakePage();
  await page.capture({ x: 0, y: 0, width: 100, height: 100 });
  assert.equal(
    shotFrames().at(-1)?.params["captureBeyondViewport"],
    true,
    "a clip is in document coordinates, so it may name a region off screen",
  );
  await done();
});

test("a full page and a clip together are refused, not resolved by guessing", async () => {
  const { page, done } = await openFakePage();
  await assert.rejects(
    page.capture({ x: 0, y: 0, width: 10, height: 10 }, true),
    /contradictory/,
  );
  await done();
});

test("a document size that is not reported is a stated failure, not a zero-height image", async () => {
  const browser = fakeBrowser();
  const opened = CdpPage.open({ child: browser.child, timeoutMs: 500 });
  setImmediate(() => browser.reply({ id: 1, result: { targetInfos: [{ type: "page", targetId: "T1" }] } }));
  setTimeout(() => browser.reply({ id: 2, result: { sessionId: "S1" } }), 1);
  setTimeout(() => browser.reply({ id: 3, result: {} }), 2);
  setTimeout(() => browser.reply({ id: 4, result: {} }), 3);
  const page = await opened;
  const shot = page.capture(undefined, true);
  setTimeout(() => browser.reply({ id: 5, result: {} }), 5);
  await assert.rejects(shot, /no document size/);
  await page.close();
});

test("the viewport a probe set is the one a later verb keeps (issue #321)", async () => {
  // The transport hardcoded 1280x800 for every verb but `probe`, so measuring at 640x480 and then capturing
  // produced a picture at 1280x800 — and the caption said 1280x800 either way, which is why it went unnoticed.
  const { page, browser, done } = await openFakePage();
  await page.setViewport({ width: 640, height: 480 });
  await page.ensureViewport({ width: 1280, height: 800 });
  assert.deepEqual(page.currentViewport(), { width: 640, height: 480 }, "a default must not overwrite a choice");
  assert.equal(
    browser.frames().filter((frame) => frame.method === "Emulation.setDeviceMetricsOverride").length,
    1,
    "and it must not re-send the override either",
  );
  await done();
});

test("a page with no viewport yet gets the one it is given", async () => {
  const { page, done } = await openFakePage();
  assert.equal(page.currentViewport(), undefined, "precondition: nothing has named a size");
  assert.deepEqual(await page.ensureViewport({ width: 1280, height: 800 }), { width: 1280, height: 800 });
  assert.deepEqual(page.currentViewport(), { width: 1280, height: 800 });
  await done();
});

test("pngSize reads the header, and refuses bytes that are not a PNG", () => {
  assert.deepEqual(pngSize(png(1280, 2412)), { width: 1280, height: 2412 });
  assert.deepEqual(pngSize(png(1, 1)), { width: 1, height: 1 });
  assert.equal(pngSize("aGVsbG8="), undefined, "base64 that is not an image");
  assert.equal(pngSize(""), undefined);
  assert.equal(pngSize("iVBORw0KGgo="), undefined, "a signature with no IHDR is not enough");
});
