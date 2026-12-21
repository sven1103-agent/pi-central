/**
 * Jump-to-latest tests (issue #6).
 *
 * **Why these mount a real DOM rather than rendering to a string.** The behaviour is entirely
 * about scroll position: when the control appears, what activating it does, and whether following
 * resumes. Every one of those is invisible to `renderToString`. But jsdom also cannot scroll —
 * it reports `scrollHeight`, `scrollTop` and `clientHeight` as 0 for every element — so the
 * numbers are stubbed on the container. That is the honest combination: a real mount, real
 * React effects, real event dispatch, with the one thing jsdom lacks supplied by hand.
 *
 * The pure predicate is tested separately as well, because it is the rule both the component and
 * these tests depend on, and a rule asserted only through its caller is a rule that can be
 * changed in the caller.
 */
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://local.invalid/" });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
// React 19 refuses to run effects outside an act() environment, which is what makes the mount
// deterministic instead of timing-dependent.
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });

/**
 * jsdom does not implement `scrollIntoView` at all, so every element is missing it. In a real
 * browser it is always present on `Element`, so this is a gap in the test environment rather than
 * a case the component should defend against — the defence belongs here, not in production code
 * that would then be written around a limitation no browser has. Individual tests replace this
 * with their own spy to observe the call.
 */
dom.window.Element.prototype.scrollIntoView = function scrollIntoView() {};

let server;
let TranscriptView, isAtBottom, FOLLOW_THRESHOLD_PX;

before(async () => {
  server = await createServer({
    root: new URL("..", import.meta.url).pathname,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "error",
  });
  ({ TranscriptView, isAtBottom, FOLLOW_THRESHOLD_PX } = await server.ssrLoadModule("/src/components/Transcript.tsx"));
});

after(async () => {
  await server?.close();
});

/** A transcript with enough turns that scrolling means something. */
function manyMessages(count) {
  return {
    messages: Array.from({ length: count }, (_, index) => ({
      id: `m${index}`,
      role: index % 2 === 0 ? "user" : "assistant",
      // `blocks`/`complete`/`streaming` are the real shapes: `planTranscript` walks the blocks,
      // so a hand-built message missing them throws before any scroll behaviour is reached.
      blocks: [{ kind: "text", text: `message number ${index}`, complete: true }],
      complete: true,
      streaming: false,
    })),
    tools: [],
  };
}

/**
 * Give an element scroll metrics jsdom does not compute.
 *
 * `scrollTop` is a real setter backed by a local, because the component assigns it and the test
 * needs to observe the assignment.
 */
function stubMetrics(el, { scrollHeight, clientHeight, scrollTop = 0 }) {
  let top = scrollTop;
  Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => scrollHeight });
  Object.defineProperty(el, "clientHeight", { configurable: true, get: () => clientHeight });
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (value) => {
      top = value;
    },
  });
  return {
    get scrollTop() {
      return top;
    },
  };
}

let container;
/** Every `scrollIntoView` call made during the current test, with the element it was made on. */
let intoViewCalls;
beforeEach(() => {
  document.body.innerHTML = "";
  container = document.createElement("div");
  document.body.appendChild(container);
  intoViewCalls = [];
  // Counted on the prototype so the spy cannot miss the element, which selecting it by
  // `:last-child` did — that matched a nested div instead of the end sentinel, and the assertion
  // then failed while the behaviour was correct.
  dom.window.Element.prototype.scrollIntoView = function scrollIntoView() {
    intoViewCalls.push(this);
  };
});

/** Mount the transcript and return the scroller plus a helper to fire scroll. */
function mount(transcript = manyMessages(30)) {
  const root = createRoot(container);
  act(() => {
    root.render(createElement(TranscriptView, {
      transcript,
      busy: true,
      sessionLabel: "s1",
    }));
  });
  const scroller = container.querySelector(".transcript");
  assert.ok(scroller, "the transcript scroller must render");
  const scroll = () => {
    act(() => {
      scroller.dispatchEvent(new dom.window.Event("scroll"));
    });
  };
  return { root, scroller, scroll, jumpButton: () => container.querySelector(".jump-latest") };
}

test("isAtBottom treats the end, and a few pixels off it, as the bottom", () => {
  // The tolerance is load-bearing: a fractional scrollTop (zoom, DPR, a smooth scroll still in
  // flight) never lands exactly on the bottom, so an equality test would stop following at random.
  assert.equal(isAtBottom({ scrollHeight: 1000, scrollTop: 500, clientHeight: 500 }), true);
  assert.equal(isAtBottom({ scrollHeight: 1000, scrollTop: 500 - FOLLOW_THRESHOLD_PX + 1, clientHeight: 500 }), true);
  assert.equal(isAtBottom({ scrollHeight: 1000, scrollTop: 300, clientHeight: 500 }), false);
});

test("an unmeasured container counts as pinned, so no control appears before layout", () => {
  // jsdom reports 0 for everything, and so can a hidden pane. Reporting "unpinned" there would put
  // a "jump to latest" button on a transcript that has not been measured.
  assert.equal(isAtBottom({ scrollHeight: 0, scrollTop: 0, clientHeight: 0 }), true);
  assert.equal(isAtBottom({ scrollHeight: Number.NaN, scrollTop: 0, clientHeight: 100 }), true);
});

test("the control is absent while the reader is at the bottom", () => {
  const { jumpButton, scroller, scroll } = mount();
  stubMetrics(scroller, { scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
  scroll();
  assert.equal(jumpButton(), null, "a control that can do nothing must not be shown");
});

test("scrolling up reveals the control, and it is a real button", () => {
  const { jumpButton, scroller, scroll } = mount();
  stubMetrics(scroller, { scrollHeight: 2000, clientHeight: 500, scrollTop: 0 });
  scroll();
  const button = jumpButton();
  assert.ok(button, "scrolling away from the bottom must offer a way back");
  assert.equal(button.tagName, "BUTTON", "it must be keyboard-reachable for free");
  // The label carries the meaning, so the glyph is hidden from assistive tech rather than read out
  // as "downwards arrow".
  assert.match(button.textContent, /Jump to latest/);
  assert.equal(button.querySelector('[aria-hidden="true"]')?.textContent, "↓");
});

test("activating it scrolls to the newest content AND resumes following", () => {
  // The acceptance criterion that matters most, and the one an implementation gets wrong by
  // half: scrolling without re-pinning leaves the reader at the bottom of a pane that has stopped
  // following, so the next message arrives off-screen.
  const { root, jumpButton, scroller, scroll } = mount();
  const metrics = stubMetrics(scroller, { scrollHeight: 2000, clientHeight: 500, scrollTop: 0 });
  scroll();
  assert.ok(jumpButton());

  const before = intoViewCalls.length;
  act(() => {
    jumpButton().dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  });

  /*
   * THE ASSERTION IS ON scrollTop, NOT ON scrollIntoView (ADR-0017).
   *
   * This used to require a scrollIntoView call and pinned the target to the END sentinel. Both encoded the old
   * teleport: the component no longer calls scrollIntoView at all, because it glided by writing scrollTop — and
   * scrollIntoView can move an ANCESTOR scroll port, which on a growing transcript means the whole window jumping.
   *
   * The numbers were wrong too. The scrollport is 500px and the content 2000px, so the furthest the browser can
   * scroll is 1500; the old test demanded 2000, which the stub accepted only because it does not clamp. A real
   * browser would have stopped at 1500 the whole time.
   */
  assert.equal(metrics.scrollTop, 2000 - 500, "landing at the bottom means the maximum scrollable offset");
  assert.ok(
    intoViewCalls.length === before,
    "the glide writes scrollTop rather than calling scrollIntoView, so ancestors cannot be moved",
  );
  assert.equal(jumpButton(), null, "and the control must go away, because it is pinned again");

  /*
   * Following resumed, demonstrated rather than assumed.
   *
   * The OBSERVABLE is now scrollTop, not a scrollIntoView count, because the glide writes the offset (ADR-0017).
   * The mechanism is unchanged and still worth testing: the content grows, the follow effect runs on the render,
   * and the pane must move. Had jumpToLatest scrolled without re-pinning, pinnedRef would still be false and this
   * second move would not happen — the half-done implementation this test exists to catch.
   */
  const tailBefore = metrics.scrollTop;
  act(() => {
    // A new message arriving is what re-renders the pane during a run — and makes it taller.
    stubMetrics(scroller, { scrollHeight: 2600, clientHeight: 500, scrollTop: metrics.scrollTop });
    root.render(createElement(TranscriptView, {
      transcript: manyMessages(31), busy: true, sessionLabel: "s1",
    }));
  });
  assert.ok(
    scroller.scrollTop > tailBefore,
    `a new turn must move the tail again; it stayed at ${tailBefore}`
  );
});

test("a scroll event while pinned keeps the control hidden", () => {
  const { jumpButton, scroller, scroll } = mount();
  stubMetrics(scroller, { scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
  scroll();
  scroll();
  assert.equal(jumpButton(), null);
});

test("the control does not take focus", () => {
  // The criterion is explicit: activating it must not steal focus from the composer. Nothing in
  // the component calls focus(), so the assertion is that the click leaves focus where it was.
  const { jumpButton, scroller, scroll } = mount();
  stubMetrics(scroller, { scrollHeight: 2000, clientHeight: 500, scrollTop: 0 });
  scroll();

  const textarea = document.createElement("textarea");
  document.body.appendChild(textarea);
  textarea.focus();
  assert.equal(document.activeElement, textarea, "precondition: the composer has focus");

  act(() => {
    jumpButton().dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  });
  assert.equal(document.activeElement, textarea, "the jump control must not steal focus");
});

// --- Content that grows AFTER paint (the reported "thumbnail is cut off" bug) --------------------

/**
 * A `ResizeObserver` stand-in that a test can fire by hand.
 *
 * jsdom has no `ResizeObserver` at all, and even if it did, it would not model the thing this bug is about: an image
 * whose height arrives one frame after the DOM write. So the observer is replaced with one that records its callback
 * and the elements it observes, and the test fires it explicitly at the moment a browser would.
 */
function stubResizeObserver() {
  const instances = [];
  class Fake {
    constructor(callback) {
      this.callback = callback;
      this.targets = [];
      instances.push(this);
    }
    observe(target) {
      this.targets.push(target);
    }
    disconnect() {
      this.targets = [];
    }
    /** Fire as the browser would: after a layout change made the observed element a different size. */
    trigger() {
      act(() => {
        this.callback([], this);
      });
    }
  }
  const original = globalThis.ResizeObserver;
  globalThis.ResizeObserver = Fake;
  return {
    instances,
    restore: () => {
      globalThis.ResizeObserver = original;
    },
  };
}

test("the lane is OBSERVED, so a height that arrives after paint still moves the tail", () => {
  /*
   * The reported bug, in its mechanism.
   *
   * Following used to be a per-render effect, and a render is not when an image gets its height: React writes the DOM,
   * the browser lays out an `<img>` that is still loading — zero height — and the follow scrolls to an end that is
   * about to move down by 12vh. Nothing runs again until the agent emits a delta, so the reader's own turn sat
   * half-visible until the assistant started working and "went back to the end".
   */
  const observer = stubResizeObserver();
  try {
    const { scroller } = mount();
    stubMetrics(scroller, { scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });

    assert.equal(observer.instances.length, 1, "exactly one observer, on mount");
    const lane = container.querySelector(".transcript-lane");
    assert.ok(lane, "the lane exists");
    assert.deepEqual(observer.instances[0].targets, [lane], "it observes the LANE, which is what grows");

    // The image decodes: the lane got taller. The pane is following, so it must move with it.
    stubMetrics(scroller, { scrollHeight: 2600, clientHeight: 500, scrollTop: 1500 });
    observer.instances[0].trigger();
    /*
     * The scrollport is 500px tall and the content is now 2600px, so the FURTHEST the browser can scroll is 2100.
     * The old assertion demanded 2600, which the stub allowed only because it does not clamp — a real browser would
     * have stopped at 2100. So this assertion was passing on an impossible value, and the glide merely exposed it.
     */
    assert.equal(
      scroller.scrollTop,
      2600 - 500,
      "the tail was followed to the new height, without waiting for a render",
    );
  } finally {
    observer.restore();
  }
});

test("growth does NOT yank a reader who has scrolled away", () => {
  /*
   * The opposite defect, and the worse one: a captured `pinned` value would leave following armed after the reader
   * scrolled up, so an image decoding far below would drag them back. The flag is read at FIRE time for this reason.
   */
  const observer = stubResizeObserver();
  try {
    const { scroller, scroll } = mount();
    stubMetrics(scroller, { scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });

    // The reader scrolls up, which un-pins them.
    stubMetrics(scroller, { scrollHeight: 2000, clientHeight: 500, scrollTop: 200 });
    scroll();

    stubMetrics(scroller, { scrollHeight: 2600, clientHeight: 500, scrollTop: 200 });
    observer.instances[0].trigger();
    assert.equal(scroller.scrollTop, 200, "the reader stays where they were");
  } finally {
    observer.restore();
  }
});

test("with auto-follow OFF, growth never moves the pane", () => {
  // The reader's own setting is respected by the observer exactly as it is by the follow effect; a second code path is
  // a second place to forget it.
  const observer = stubResizeObserver();
  try {
    const root = createRoot(container);
    act(() => {
      root.render(createElement(TranscriptView, {
        transcript: manyMessages(30),
        busy: true,
        autoFollow: false,
        sessionId: "s1",
        sessionLabel: "s1",
      }));
    });
    const scroller = container.querySelector(".transcript");
    stubMetrics(scroller, { scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });

    stubMetrics(scroller, { scrollHeight: 2600, clientHeight: 500, scrollTop: 1500 });
    observer.instances[0].trigger();
    assert.equal(scroller.scrollTop, 1500, "no movement at all");
  } finally {
    observer.restore();
  }
});

test("the observer is disconnected on unmount, so a session switch cannot leak one", () => {
  const observer = stubResizeObserver();
  try {
    const { root } = mount();
    assert.equal(observer.instances[0].targets.length, 1);
    act(() => root.unmount());
    assert.deepEqual(observer.instances[0].targets, [], "disconnected");
  } finally {
    observer.restore();
  }
});

test("the first turn stays at the top for one frame, then following resumes", () => {
  /*
   * Falsification: removing the anchor lets the first record jump straight to the 1500px tail target.
   * The frame queue is explicit because jsdom has no frame clock; the browser supplies the same delay.
   */
  const originalRequest = globalThis.requestAnimationFrame;
  const originalCancel = globalThis.cancelAnimationFrame;
  const frames = [];
  globalThis.requestAnimationFrame = (callback) => {
    frames.push(callback);
    return frames.length;
  };
  globalThis.cancelAnimationFrame = () => {};
  const root = createRoot(container);
  try {
    act(() => {
      root.render(createElement(TranscriptView, {
        transcript: manyMessages(0), busy: true, sessionId: "s1", sessionLabel: "s1",
      }));
    });
    const scroller = container.querySelector(".transcript");
    const metrics = stubMetrics(scroller, { scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });

    act(() => {
      root.render(createElement(TranscriptView, {
        transcript: manyMessages(1), busy: true, sessionId: "s1", sessionLabel: "s1",
      }));
    });
    assert.equal(metrics.scrollTop, 0, "the first record must not jump to the tail");

    // Even a scroll event caused by our own anchor must not un-pin the reader.
    act(() => {
      scroller.dispatchEvent(new dom.window.Event("scroll"));
    });
    assert.equal(metrics.scrollTop, 0);

    act(() => {
      for (const frame of frames.splice(0)) frame();
    });
    assert.equal(metrics.scrollTop, 0, "clearing the anchor does not itself scroll to the tail");

    act(() => {
      root.render(createElement(TranscriptView, {
        transcript: manyMessages(2), busy: true, sessionId: "s1", sessionLabel: "s1",
      }));
    });
    act(() => {
      for (const frame of frames.splice(0)) frame();
    });
    assert.ok(metrics.scrollTop > 0, "the next output resumes ordinary tail following");
  } finally {
    act(() => root.unmount());
    globalThis.requestAnimationFrame = originalRequest;
    globalThis.cancelAnimationFrame = originalCancel;
  }
});
