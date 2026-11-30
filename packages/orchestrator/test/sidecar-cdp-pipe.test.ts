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
  return {
    child,
    written,
    /** Send one raw frame TO the client. */
    reply: (frame: unknown) => fromBrowser.write(JSON.stringify(frame) + "\0"),
    frames: () => written.join("").split("\0").filter((f) => f !== "").map((f) => JSON.parse(f)),
  };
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

test("sessionId rides the envelope, never inside params", () => {
  // The defect: with `flatten: true`, a sessionId inside `params` addresses the BROWSER target, which has no
  // page methods — and the answer is "'Page.enable' wasn't found", which reads like a version mismatch.
  const browser = fakeBrowser();
  const opened = CdpPage.open({ child: browser.child, timeoutMs: 500 });

  // Answer the two bootstrap calls, then the two enable calls.
  setImmediate(() => browser.reply({ id: 1, result: { targetInfos: [{ type: "page", targetId: "T1" }] } }));
  setTimeout(() => browser.reply({ id: 2, result: { sessionId: "S1" } }), 5);
  setTimeout(() => browser.reply({ id: 3, result: {} }), 10);
  setTimeout(() => browser.reply({ id: 4, result: {} }), 15);

  return opened.then(async (page) => {
    const frames = browser.frames();
    const enable = frames.find((frame) => frame.method === "Page.enable");
    assert.ok(enable !== undefined, "Page.enable must have been sent");
    assert.equal(enable.sessionId, "S1", "the session id belongs in the envelope");
    assert.equal(enable.params.sessionId, undefined, "and MUST NOT be inside params");
    // The bootstrap calls carry no session: Target.* belongs to the browser target.
    assert.equal(frames[0].sessionId, undefined, "Target.getTargets is addressed to the browser");
    await page.close();
  });
});

test("frames are split on NUL, not on newline", () => {
  // A CDP payload can contain a newline inside a string (a page title, a verdict message). Splitting on LF
  // would corrupt it, which is why the separator is the protocol's own.
  const browser = fakeBrowser();
  const opened = CdpPage.open({ child: browser.child, timeoutMs: 500 });
  setImmediate(() => browser.reply({ id: 1, result: { targetInfos: [{ type: "page", targetId: "T1" }] } }));
  setTimeout(() => browser.reply({ id: 2, result: { sessionId: "S1" } }), 5);
  setTimeout(() => browser.reply({ id: 3, result: {} }), 10);
  setTimeout(() => browser.reply({ id: 4, result: {} }), 15);

  return opened.then(async (page) => {
    const shot = page.capture();
    setTimeout(() => {
      browser.reply({ id: 5, result: { data: png(7, 3) } });
    }, 5);
    const result = await shot;
    // The stub data has no newline, so what this proves is that the client RESOLVED — i.e. the NUL split
    // found the frame rather than waiting for a newline that never comes. The image is a real PNG because
    // `capture` now parses the header: a fabricated blob would make this test about the parser instead.
    assert.equal(result.data, png(7, 3));
    await page.close();
  });
});

test("isAt compares parsed URLs, so a spelling difference cannot force a reload (issue #288)", async () => {
  // The reload the fix removes was invisible while every verb navigated. Its return would be silent, so the
  // rule is asserted rather than described: what the page reports and what the caller wrote are normalised
  // the same way, and a query or a fragment is a DIFFERENT address rather than decoration.
  const browser = fakeBrowser();
  const opened = CdpPage.open({ child: browser.child, timeoutMs: 500 });
  setImmediate(() => browser.reply({ id: 1, result: { targetInfos: [{ type: "page", targetId: "T1" }] } }));
  setTimeout(() => browser.reply({ id: 2, result: { sessionId: "S1" } }), 5);
  setTimeout(() => browser.reply({ id: 3, result: {} }), 10);
  setTimeout(() => browser.reply({ id: 4, result: {} }), 15);

  const page = await opened;
  let asked = 0;
  /** Answer the n-th evaluation with a location, as a page at that address would. */
  const isAt = (href: string, location: unknown): Promise<boolean> => {
    const answer = page.isAt(href);
    const ordinal = asked++;
    setTimeout(() => {
      const frame = browser.frames().filter((entry) => entry.method === "Runtime.evaluate")[ordinal];
      assert.ok(frame !== undefined, "isAt must ask the page where it is");
      browser.reply({ id: frame.id, result: { result: { value: location } } });
    }, 5);
    return answer;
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

/**
 * Open a page against a fake browser that ANSWERS, so a capture can be followed to its parameters.
 *
 * The handshake is the same four frames every test above spells out; centralising it is what lets these tests
 * be about capture rather than about setup. `answer` receives each later frame and returns the result body,
 * so a test states what the browser says instead of timing a `setTimeout` by hand.
 */
async function openedPage(
  answer: (frame: { method: string; params: Record<string, unknown> }) => unknown,
  { documentSize = { width: 1280, height: 2400 }, viewport = { width: 1280, height: 800 } } = {},
) {
  const browser = fakeBrowser();
  const opened = CdpPage.open({ child: browser.child, timeoutMs: 500 });
  setImmediate(() => browser.reply({ id: 1, result: { targetInfos: [{ type: "page", targetId: "T1" }] } }));
  setTimeout(() => browser.reply({ id: 2, result: { sessionId: "S1" } }), 1);
  setTimeout(() => browser.reply({ id: 3, result: {} }), 2);
  setTimeout(() => browser.reply({ id: 4, result: {} }), 3);

  /**
   * Answering is driven by the frames the client WRITES, not by a timer.
   *
   * A 1 ms `setInterval` pump was the first version and it was a trap: a test that failed left the interval
   * alive, so the runner hung instead of reporting the failure, and the fault surfaced as a five-minute
   * timeout with no test named. `rewrap` writes to the stream synchronously, so hooking it answers every
   * command the moment it is sent and leaves nothing behind.
   */
  const seen = new Set<number>();
  const original = browser.frames;
  const pump = (): void => {
    for (const frame of original()) {
      if (seen.has(frame.id) || frame.id <= 4) continue;
      seen.add(frame.id);
      let result: unknown = { result: { value: viewport } };
      if (frame.method === "Page.getLayoutMetrics") {
        result = { cssContentSize: { x: 0, y: 0, ...documentSize }, cssLayoutViewport: { ...viewport } };
      } else if (frame.method === "Page.captureScreenshot") {
        const clip = frame.params["clip"] as { width: number; height: number } | undefined;
        result = { data: png(clip?.width ?? viewport.width, clip?.height ?? viewport.height) };
      } else {
        result = answer(frame) ?? result;
      }
      browser.reply({ id: frame.id, result });
    }
  };

  const toBrowser = (browser.child as unknown as { stdio: (PassThrough | null)[] }).stdio[3];
  assert.ok(toBrowser !== null && toBrowser !== undefined, "precondition: the fake browser's write end exists");
  const write = toBrowser.write.bind(toBrowser);
  toBrowser.write = ((chunk: string, ...rest: unknown[]): boolean => {
    const written = write(chunk, ...(rest as []));
    pump();
    return written;
  }) as typeof toBrowser.write;

  const page = await opened;
  return {
    page,
    browser,
    shotFrames: () => browser.frames().filter((frame) => frame.method === "Page.captureScreenshot"),
    done: async () => {
      await page.close();
    },
  };
}

test("the size a capture reports is the PNG's, not the request's (issue #321)", async () => {
  // THE defect. The reply text read "captured the viewport at 1280x800" for every capture — derived from the
  // viewport the transport had hardcoded, never from the image. A caller using the `mcp({tool})` proxy gets
  // the caption and no image, so it could not learn that its 1280x2412 page had come back as 800 px.
  //
  // Falsified by returning `width: 0, height: 0` from `capture` instead of parsing the header: the assertion
  // below then reads 0x0 for a 1280x2412 image.
  const { page, done } = await openedPage(() => undefined);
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
  const { page, shotFrames, done } = await openedPage(() => undefined, {
    documentSize: { width: 1280, height: 2600 },
  });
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
  const { page, shotFrames, done } = await openedPage(() => undefined);
  await page.capture();
  const sent = shotFrames().at(-1);
  assert.ok(sent !== undefined);
  assert.equal(sent.params["clip"], undefined, "no clip");
  assert.equal(sent.params["captureBeyondViewport"], undefined, "and no flag");
  await done();
});

test("a clip inside the document is sent exactly as asked (the behaviour that already worked)", async () => {
  const { page, shotFrames, done } = await openedPage(() => undefined);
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
  const { page, shotFrames, done } = await openedPage(() => undefined, {
    documentSize: { width: 1280, height: 2400 },
  });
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
  const { page, shotFrames, done } = await openedPage(() => undefined, {
    documentSize: { width: 1280, height: 1200 },
  });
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
  const { page, shotFrames, done } = await openedPage(() => undefined);
  await page.capture({ x: 0, y: 0, width: 100, height: 100 });
  assert.equal(
    shotFrames().at(-1)?.params["captureBeyondViewport"],
    true,
    "a clip is in document coordinates, so it may name a region off screen",
  );
  await done();
});

test("a full page and a clip together are refused, not resolved by guessing", async () => {
  const { page, done } = await openedPage(() => undefined);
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
  const { page, browser, done } = await openedPage(() => undefined);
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
  const { page, done } = await openedPage(() => undefined);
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
