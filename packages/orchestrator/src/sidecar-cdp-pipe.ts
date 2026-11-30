/**
 * CDP over a PIPE rather than a WebSocket (ADR-0018).
 *
 * ## Why the pipe, measured rather than preferred
 *
 * The WebSocket transport makes the sidecar talk to its own browser over loopback — and the sidecar's whole
 * point is that it may not use loopback except for one pinned port. Measured: with the fragment applied,
 * Chrome started and printed `DevTools listening on ws://127.0.0.1:60488/...`, and then every CDP call failed
 * because the sandbox denied the connection to its own browser. The two requirements are contradictory:
 * "reach only the dev server" and "reach the browser over TCP" cannot both hold.
 *
 * `--remote-debugging-pipe` removes the conflict at its root. CDP frames travel as NUL-delimited JSON over
 * two inherited descriptors (fd 3 to write, fd 4 to read), so there is **no port, no listening socket and no
 * `DevToolsActivePort` file** — which also removes the reason the profile had to be kept out of `/tmp`: that
 * file was a remote-control endpoint every session could read.
 *
 * The client is not a WebSocket any more; frames are NUL-separated. That is less code than the socket
 * version, not more, because the transport was never the complex part.
 *
 * **What a CDP capture actually does, measured** (issue #321). Three facts, none of them in the protocol docs
 * in a form a reader can act on, and each one a defect when assumed wrongly:
 *
 *   1. `captureBeyondViewport: true` alone changes NOTHING. Without a `clip`, `Page.captureScreenshot`
 *      returns the viewport whatever that flag says — measured as byte-identical PNGs with it on and off.
 *      A full-page capture is a clip over `Page.getLayoutMetrics`'s `cssContentSize`.
 *   2. A `clip` is in **document** coordinates, not viewport coordinates: `{y: 400}` is 400 px from the top
 *      of the document however far the page happens to be scrolled. Measured against a colour-banded page.
 *   3. A clip past the document's bottom fills with **transparent/white** rather than failing, and looks
 *      exactly like a page that failed to render. With the flag on it renders the real thing instead, so the
 *      flag is what decides whether an out-of-viewport clip is a lie or a picture.
 */
import type { ChildProcess } from "node:child_process";

export interface PipeOptions {
  /** The browser child, spawned with `--remote-debugging-pipe`. */
  child: ChildProcess;
  /** How long to wait for one response before failing the call. */
  timeoutMs?: number;
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export interface Screenshot {
  data: string;
  /**
   * The region that was actually captured, in document coordinates, when one was named.
   *
   * Absent means the viewport, which is the one case where "what was asked for" and "what came back" are the
   * same thing without saying so. A clip that had to be trimmed to fit the document reports the trimmed
   * region — the whole point of the field is that the caption cannot overstate the picture.
   */
  clip?: { x: number; y: number; width: number; height: number } | undefined;
  /**
   * The size of the PNG **that was produced**, read from its own IHDR.
   *
   * Derived, never declared. The caption a caller writes must come from this: a literal `"1280x800"` was
   * what hid a `fullPage` that did nothing for the whole life of the feature (issue #321), because a caller
   * using the `mcp({tool})` proxy — which returns the caption and discards the image — had no other way to
   * learn that the picture was the viewport rather than the page.
   */
  width: number;
  height: number;
}

/** The document's own size, in CSS pixels, from `Page.getLayoutMetrics`. */
export interface DocumentSize {
  width: number;
  height: number;
}

/** The part of `rect` that lies inside `within`, or undefined when the two do not meet at all. */
function intersect(
  rect: { x: number; y: number; width: number; height: number },
  within: { width: number; height: number },
): { x: number; y: number; width: number; height: number } | undefined {
  const left = Math.max(0, rect.x);
  const top = Math.max(0, rect.y);
  const right = Math.min(within.width, rect.x + rect.width);
  const bottom = Math.min(within.height, rect.y + rect.height);
  const width = Math.floor(right - left);
  const height = Math.floor(bottom - top);
  if (width <= 0 || height <= 0) return undefined;
  return { x: left, y: top, width, height };
}

/** A rectangle as one phrase, for a refusal that has to name what was asked for. */
function describeRect(rect: { x: number; y: number; width: number; height: number }): string {
  return rect.width + "x" + rect.height + " at " + rect.x + "," + rect.y;
}

export interface ProbeFinding {
  kind: string;
  selector: string;
  by?: number;
  detail?: string;
}

export interface ProbeVerdict {
  verdict: "ok" | "broken";
  viewport: { width: number; height: number };
  problems: ProbeFinding[];
}

/**
 * What `eval` came back with: the JSON, or a stated reason it could not be produced.
 *
 * A union rather than `unknown`, because the failure shapes here are the ones a caller must be able to tell
 * apart: a page expression that THREW, one that returned something with no JSON form, one that finished but
 * returned too much, and one that never finished at all. Collapsed into `null` or `undefined`, every one of
 * them reads as "the measurement was empty", which is a confident wrong answer.
 */
export type EvalOutcome =
  | { kind: "value"; json: string }
  | { kind: "threw"; message: string }
  | { kind: "unserialisable"; description: string }
  | { kind: "too-large"; chars: number; limit: number }
  | { kind: "timeout"; timeoutMs: number };

/** Chrome's pipe descriptors: write commands to 3, read replies from 4. */
const WRITE_FD = 3;
const READ_FD = 4;

export class CdpPage {
  #write: NodeJS.WritableStream;
  #sessionId: string | undefined;
  #nextId = 1;
  #pending = new Map<number, PendingCall>();
  #loadWaiters: (() => void)[] = [];
  #consoleErrors: string[] = [];
  #buffer = "";
  #viewport: { width: number; height: number } | undefined;

  private constructor(write: NodeJS.WritableStream, read: NodeJS.ReadableStream) {
    this.#write = write;
    read.on("data", (chunk) => this.#onData(String(chunk)));
  }

  /** Attach to the page target. Throws with a stated cause, never a silent hang. */
  static async open(options: PipeOptions): Promise<CdpPage> {
    const write = options.child.stdio[WRITE_FD];
    const read = options.child.stdio[READ_FD];
    if (write === null || write === undefined || read === null || read === undefined) {
      throw new Error(
        "the browser exposes no CDP pipe on fd 3/4: it must be spawned with --remote-debugging-pipe " +
          "and two extra 'pipe' entries in stdio",
      );
    }

    const page = new CdpPage(write as NodeJS.WritableStream, read as NodeJS.ReadableStream);
    // No sessionId: the browser target owns Target.* — that is how a page session is obtained in the first place.
    const bootstrap = (await page.#send("Target.getTargets", {}, undefined, options.timeoutMs)) as {
      targetInfos?: { type: string; targetId: string }[];
    };
    const target = (bootstrap.targetInfos ?? []).find((info) => info.type === "page");
    if (target === undefined) throw new Error("the browser exposed no page target");
    const attached = (await page.#send(
      "Target.attachToTarget",
      { targetId: target.targetId, flatten: true },
      undefined,
      options.timeoutMs,
    )) as { sessionId?: string };
    page.#sessionId = attached.sessionId;
    // The caller's timeout applies to these too. They used to fall through to the 20 s default, which made a
    // bounded open() unbounded — a test that asked for 60 ms waited 20 seconds and still passed, hiding it.
    await page.#call("Page.enable", {}, options.timeoutMs);
    await page.#call("Runtime.enable", {}, options.timeoutMs);
    return page;
  }

  /**
   * Split on NUL, not on LF.
   *
   * A CDP payload can contain a newline inside a string (a page title, a verdict's message), so splitting on LF
   * would corrupt it. The separator is the protocol's own.
   */
  #onData(chunk: string): void {
    this.#buffer += chunk;
    let index;
    while ((index = this.#buffer.indexOf("\0")) !== -1) {
      const frame = this.#buffer.slice(0, index);
      this.#buffer = this.#buffer.slice(index + 1);
      if (frame.trim() !== "") this.#onFrame(frame);
    }
  }

  #onFrame(frame: string): void {
    let message: { id?: number; method?: string; result?: unknown; error?: { message: string }; params?: unknown };
    try {
      message = JSON.parse(frame);
    } catch {
      return;
    }
    if (message.id !== undefined) {
      const pending = this.#pending.get(message.id);
      if (pending === undefined) return;
      this.#pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result);
      return;
    }
    if (message.method === "Page.loadEventFired") {
      const waiters = this.#loadWaiters;
      this.#loadWaiters = [];
      for (const waiter of waiters) waiter();
      return;
    }
    if (message.method === "Runtime.consoleAPICalled") {
      const params = message.params as { type?: string; args?: { value?: unknown }[] } | undefined;
      if (params?.type === "error") {
        const text = (params.args ?? []).map((arg) => String(arg.value ?? "")).join(" ");
        this.#consoleErrors.push(text.slice(0, 500));
      }
    }
  }

  /**
   * Send one command, optionally addressed to an attached session.
   *
   * **`sessionId` is a sibling of `method`, never a member of `params`.** With `flatten: true` the protocol puts
   * it in the envelope; putting it inside `params` sends the command to the BROWSER target instead, which does
   * not implement page methods — and the answer is `'Page.enable' wasn't found`, which reads like a version
   * mismatch rather than a misplaced field. Measured: that is exactly how the first pipe version failed after
   * `attachToTarget` had already succeeded.
   */
  #send(
    method: string,
    params: Record<string, unknown>,
    sessionId?: string,
    timeoutMs = 20_000,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = this.#nextId++;
      // A response that never comes must fail the CALL, not hang the sidecar. The socket version could hang
      // too, and a silent hang is the least diagnosable failure shape there is.
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error("CDP " + method + " did not answer within " + timeoutMs + " ms"));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      const envelope = { id, method, params, ...(sessionId === undefined ? {} : { sessionId }) };
      this.#write.write(JSON.stringify(envelope) + "\0");
    });
  }

  #call(method: string, params: Record<string, unknown> = {}, timeoutMs = 20_000): Promise<unknown> {
    return this.#send(method, params, this.#sessionId, timeoutMs);
  }

  /** Set the viewport, and remember it: the size a capture reports has to be the size it rendered at. */
  async setViewport(viewport: { width: number; height: number }): Promise<void> {
    await this.#call("Emulation.setDeviceMetricsOverride", {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    this.#viewport = { width: viewport.width, height: viewport.height };
  }

  /**
   * Apply `viewport` unless one is already in force, and say which one is.
   *
   * The distinction is what makes `probe` and `capture` agree: a measurement at 640×480 has to be followed
   * by a picture at 640×480, so a later verb must not quietly reset it to a default of its own (issue #321).
   * The first verb of a session still gets a defined size, because a browser window's size is not a decision
   * anyone made.
   */
  async ensureViewport(viewport: { width: number; height: number }): Promise<{ width: number; height: number }> {
    if (this.#viewport === undefined) await this.setViewport(viewport);
    return this.#viewport ?? viewport;
  }

  /** The size this page was told to render at, or undefined before any verb has named one. */
  currentViewport(): { width: number; height: number } | undefined {
    return this.#viewport;
  }

  /** The viewport the page is actually laid out in, as the page reports it rather than as it was asked for. */
  async viewport(): Promise<{ width: number; height: number }> {
    const measured = (await this.#call("Runtime.evaluate", {
      expression: VIEWPORT_EXPRESSION,
      returnByValue: true,
    })) as { result?: { value?: { width?: number; height?: number } } };
    const value = measured.result?.value;
    if (typeof value?.width !== "number" || typeof value?.height !== "number") {
      throw new Error("the page reported no viewport");
    }
    return { width: value.width, height: value.height };
  }

  /**
   * Navigate, and wait for the load — or for the bound, whichever comes first.
   *
   * Resolves `false` when the bound expired first, which is not decoration: an address that never loads leaves
   * the browser on its own error page (`chrome-error://chromewebdata`), and every verb after that measures a page
   * nobody wrote. Measured: a `nohup` dev server that never started produced a `capture` of *This site can't be
   * reached* and a `probe` reporting `verdict: ok` on it. A caller that is told the load did not complete can say
   * so instead of reporting the browser's error screen as the reader's page.
   */
  async navigate(url: string, timeoutMs: number): Promise<boolean> {
    this.#consoleErrors = [];
    let landed = false;
    const loaded = new Promise<void>((done) => this.#loadWaiters.push(() => { landed = true; done(); }));
    await this.#call("Page.navigate", { url });
    await Promise.race([loaded, new Promise<void>((done) => setTimeout(done, timeoutMs))]);
    // A short grace for late layout: fonts and images shift boxes after loadEventFired, and measuring the
    // pre-shift render reports an overflow the reader never sees.
    await new Promise<void>((done) => setTimeout(done, 150));
    return landed;
  }

  /**
   * Is the page already at this address?
   *
   * The comparison is done **host-side, on parsed URLs**, never by string: the browser's own spelling of the
   * address it is showing can differ from the one a caller wrote (`http://localhost:4173` versus `…:4173/`),
   * and a string test would reload a page that is already there — the defect this method exists to prevent,
   * one spelling further along. A query or a fragment IS a difference: those name state the caller asked for.
   *
   * `false` on anything unreadable, so the caller navigates rather than assuming: a page that cannot report its
   * address is not the page that was asked for.
   */
  async isAt(href: string): Promise<boolean> {
    const measured = (await this.#call("Runtime.evaluate", {
      expression: LOCATION_EXPRESSION,
      returnByValue: true,
    })) as { result?: { value?: unknown } };
    const here = measured.result?.value;
    if (typeof here !== "string") return false;
    try {
      // BOTH sides are normalised here rather than trusting the caller to have done it: "the same address
      // spelled two ways" is a property of URLs, and a method that only reads one side of the comparison with
      // care would be correct for exactly the callers that remembered to be.
      return new URL(here).href === new URL(href).href;
    } catch {
      return false;
    }
  }

  /** The document's size in CSS pixels. What a full-page capture must be clipped to. */
  async documentSize(): Promise<DocumentSize> {
    const metrics = (await this.#call("Page.getLayoutMetrics")) as {
      cssContentSize?: { width?: number; height?: number };
      contentSize?: { width?: number; height?: number };
    };
    // `cssContentSize` is the CSS-pixel size; `contentSize` is device pixels. The clip is expressed in CSS
    // pixels, so the first is the one. The fallback is not a nicety: an older browser without the field would
    // otherwise turn "capture the page" into "capture nothing".
    const size = metrics.cssContentSize ?? metrics.contentSize;
    const width = Math.ceil(size?.width ?? 0);
    const height = Math.ceil(size?.height ?? 0);
    if (width <= 0 || height <= 0) {
      throw new Error("the browser reported no document size to capture");
    }
    return { width, height };
  }

  /**
   * The pixel. Returns bytes, the size **of those bytes**, and the region actually captured.
   *
   * Every rule here is a measurement from issue #321, and each one was a defect when assumed wrongly:
   *
   * - `fullPage` becomes a CLIP over the document size, because `captureBeyondViewport` alone returns the
   *   viewport — measured as a byte-identical PNG with the flag on and off.
   * - Every clip sets `captureBeyondViewport`, because a clip is in DOCUMENT coordinates while the browser
   *   otherwise renders only what is scrolled into view. Measured: a 200 px band at document y=0 rendered as
   *   pure white once the page had been scrolled to y≈1248, and as the real band with the flag set. For a
   *   clip inside the current view the two are byte-identical, so the flag costs nothing when it is not
   *   needed and is the difference between a picture and a blank square when it is.
   * - A clip is intersected with the document, because the browser fills anything past the end with
   *   transparent white rather than failing — a correctly-sized rectangle that looks like a page that failed
   *   to render. If nothing survives the intersection there is no honest picture to return, so it is a
   *   stated refusal naming the document's size.
   *
   * A full page and a clip together are a contradiction the caller cannot have meant, so they are refused
   * rather than resolved by picking one.
   */
  async capture(
    clip?: { x: number; y: number; width: number; height: number },
    fullPage = false,
  ): Promise<Screenshot> {
    if (fullPage && clip !== undefined) {
      throw new Error("a clip and fullPage together are contradictory; ask for one or the other");
    }
    const params: Record<string, unknown> = { format: "png" };
    let captured: { x: number; y: number; width: number; height: number } | undefined;
    if (fullPage) {
      captured = { x: 0, y: 0, ...(await this.documentSize()) };
    } else if (clip !== undefined) {
      const document = await this.documentSize();
      captured = intersect(clip, document);
      if (captured === undefined) {
        throw new Error(
          "the clip " + describeRect(clip) + " is outside the document, which is " +
            document.width + "x" + document.height + "; nothing there can be captured",
        );
      }
    }
    if (captured !== undefined) {
      params["clip"] = { ...captured, scale: 1 };
      params["captureBeyondViewport"] = true;
    }
    const result = (await this.#call("Page.captureScreenshot", params)) as { data?: string };
    if (typeof result.data !== "string" || result.data.length === 0) {
      throw new Error("the browser returned no screenshot data");
    }
    const size = pngSize(result.data);
    if (size === undefined) throw new Error("the browser returned something that is not a PNG");
    return { data: result.data, width: size.width, height: size.height, clip: captured };
  }

  /** Run the fixed measurement battery. `checks` SELECTS; it never parameterises an expression. */
  async probe(checks: readonly string[]): Promise<ProbeVerdict> {
    const problems: ProbeFinding[] = [];
    let viewport = { width: 0, height: 0 };

    if (checks.includes("overflow")) {
      const value = (await this.#call("Runtime.evaluate", {
        expression: OVERFLOW_EXPRESSION,
        returnByValue: true,
      })) as { result?: { value?: { viewport?: { width: number; height: number }; problems?: ProbeFinding[] } } };
      viewport = value.result?.value?.viewport ?? viewport;
      problems.push(...(value.result?.value?.problems ?? []));
    }
    if (checks.includes("contrast")) {
      const value = (await this.#call("Runtime.evaluate", {
        expression: CONTRAST_EXPRESSION,
        returnByValue: true,
      })) as { result?: { value?: { problems?: ProbeFinding[] } } };
      problems.push(...(value.result?.value?.problems ?? []));
    }
    if (checks.includes("overlap")) {
      const value = (await this.#call("Runtime.evaluate", {
        expression: OVERLAP_EXPRESSION,
        returnByValue: true,
      })) as { result?: { value?: { problems?: ProbeFinding[] } } };
      problems.push(...(value.result?.value?.problems ?? []));
    }
    if (checks.includes("console")) {
      for (const text of this.#consoleErrors.slice(0, 10)) {
        problems.push({ kind: "console-error", selector: "(page)", detail: text });
      }
    }
    if (viewport.width === 0) {
      const value = (await this.#call("Runtime.evaluate", {
        expression: VIEWPORT_EXPRESSION,
        returnByValue: true,
      })) as { result?: { value?: { width: number; height: number } } };
      viewport = value.result?.value ?? viewport;
    }
    return { verdict: problems.length === 0 ? "ok" : "broken", viewport, problems: problems.slice(0, 25) };
  }

  /**
   * Evaluate a caller-supplied expression in the loaded page and return its JSON, or why there is none.
   *
   * This is the one method whose expression is not a constant. What bounds it is around the call, never
   * inside it:
   *
   *   - **the caller's timeout, handed to the page AND to the transport** — an expression that never returns is
   *     a rejected CDP call, not a wedged sidecar, which is the same rule every other call here lives by.
   *   - **`MAX_EVAL_RESULT_CHARS` on the serialised answer** — checked here, because the size is only known
   *     after the page has answered.
   *
   * ## A promise is awaited, and this used to be the opposite
   *
   * The first version sent `awaitPromise: false` on the argument that "awaiting would let the page decide when
   * the call returns". That was half-true and it produced a **confident wrong answer**, which is the defect class
   * this repository treats as a bug rather than a limitation. Measured by a reviewer: all three of
   *
   *     (async () => { await tick(); return { resolved: true } })()
   *     new Promise((r) => requestAnimationFrame(() => r({ raf: true })))
   *     (async () => { await sleep(2000); return "done" })()   // with a 1000 ms bound
   *
   * came back as `{}` in two or three milliseconds. The third is what gives it away: it cannot have resolved that
   * fast, so nothing was awaiting anything — `returnByValue` serialised the **pending** promise to `{}` and the
   * verb reported that as a result. A rejected promise reported success by the same route.
   *
   * The page deciding when to return is not a danger, it is the thing being asked for, and it is bounded by
   * exactly the same two deadlines as everything else: the page's own `timeout` and the transport's. So the rule
   * is now **detect, then await**:
   *
   *   1. Evaluate with `awaitPromise: false` and `returnByValue: false`, which yields a HANDLE and therefore
   *      keeps the promise's identity, including its rejection, instead of flattening it to `{}`.
   *   2. Ask the handle whether it is promise-like (`Promise.await`). Not `objectId`-based alone: a plain object
   *      also has one, and awaiting a resolved measurement would be a behaviour change for no reason.
   *   3. If it is, await it `by objectId`; otherwise read it out by value. Both go through `Runtime.awaitPromise`
   *      with `returnByValue: true`, which is also what serialises the settled value.
   *
   * Everything else about the answer is unchanged: `returnByValue` still reports an unserialisable result as
   * `{type, description}` with **no `value` key**, so the absent key is still detected as such rather than read
   * as `undefined` — the silent `null` [#322] asks not to happen.
   */
  async evaluate(expression: string, timeoutMs: number, maxChars: number): Promise<EvalOutcome> {
    /**
     * One deadline for the whole evaluation, shared by every round trip it takes.
     *
     * Awaiting a promise turns one call into as many as three, and a per-call budget would let a caller ask for
     * 300 ms and be made to wait 900 — the bound would then be decorative, which is the one thing it must not be.
     */
    const deadline = Date.now() + timeoutMs;
    const remaining = (): number => Math.max(0, deadline - Date.now());
    /** The margin is added once, here, so the page's own timeout still reports an expired expression first. */
    const budget = (): number => remaining() + EVAL_TIMEOUT_MARGIN_MS;

    type Response = {
      result?: { value?: unknown; description?: string; type?: string; subtype?: string; objectId?: string };
      exceptionDetails?: { text?: string; exception?: { description?: string; value?: unknown } };
    };

    /**
     * One round trip, with the deadline enforced before it begins and the two non-value responses filtered.
     *
     * `method` is deliberately NOT a parameter here — it is inlined at each call site below. The driver's own
     * invariant is that no public path takes a CDP method name, and the guard that enforces it (`sidecar-cdp.test.ts`,
     * "#call must take a literal method") caught the first version of this helper, which had exactly that shape.
     * A private method whose argument is a literal at every call site is the same thing as a literal.
     */
    const roundTrip = async (send: () => Promise<unknown>): Promise<Response | EvalOutcome> => {
      /**
       * The deadline is ENFORCED, not merely passed down.
       *
       * Shrinking each call's timeout is not enough: every round trip can answer promptly and the total still
       * overrun — measured, three answers at 45 ms intervals produced a `value` under a 60 ms bound, because no
       * single call had timed out. A caller who asks for 60 ms is promised 60 ms for the verb, so a round trip that
       * begins after the deadline never begins.
       */
      if (remaining() <= 0) return { kind: "timeout", timeoutMs };
      try {
        return (await send()) as Response;
      } catch (error) {
        const message = (error as Error).message;
        // A timeout is the caller's bound expiring, whichever layer noticed it. Reporting it as "the expression
        // threw" would invite a caller to hunt a bug in an expression that is merely unfinished.
        if (/did not answer within/.test(message)) return { kind: "timeout", timeoutMs };
        return { kind: "threw", message };
      }
    };

    /**
     * Filter every response through the two shapes that are not a value: a page exception, and an expiry.
     *
     * Written once because both round trips need it, and the second one used to be the only one checked — which is
     * how `new Promise((_, reject) => reject(new Error("no")))` reported success.
     */
    const problem = (response: Response): EvalOutcome | undefined => {
      if ("kind" in response) return response as unknown as EvalOutcome;
      const thrown = response.exceptionDetails;
      if (thrown === undefined) return undefined;
      // The page's own error, quoted rather than summarised: "TypeError: x is null" names the defect, and a
      // wrapper sentence around it would only add a layer to read through.
      const description = thrown.exception?.description ?? String(thrown.exception?.value ?? thrown.text ?? "");
      const message = description.trim() === "" ? "the expression threw, and the page gave no description" : description;
      return { kind: "threw", message: message.split("\n").slice(0, 6).join("\n") };
    };

    /**
     * Step 1: a HANDLE, not a value, so a promise keeps its identity.
     *
     * `returnByValue: true` here is what turned every pending promise into `{}`: the serialiser has no other way
     * to describe one. Asking for the handle costs a second round trip only when the answer is promise-like.
     */
    const first = await roundTrip(() =>
      this.#call(
        "Runtime.evaluate",
        {
          expression,
          returnByValue: false,
          awaitPromise: false,
          // Termination is the page's own job too, not only the transport's: a renderer that ignores the pipe's
          // deadline still stops evaluating here.
          timeout: timeoutMs,
        },
        budget(),
      ),
    );
    const firstProblem = problem(first as Response);
    if (firstProblem !== undefined) return firstProblem;

    const handle = (first as Response).result;
    if (handle === undefined) return { kind: "unserialisable", description: "no result" };

    /**
     * Step 2: is it promise-like?
     *
     * `Runtime.awaitPromise` is the only thing that settles it, and it must not be applied to a plain object:
     * awaiting a resolved measurement would be a behaviour change with no gain. This is a FIXED expression taking
     * `args[0]`, so nothing the caller wrote is ever interpolated into one — the same rule `click` follows.
     */
    const PROMISE_PROBE = "function () { return typeof this?.then === \"function\"; }";
    const objectId = handle.objectId;
    let isPromise = false;
    if (objectId !== undefined) {
      const probe = await roundTrip(() =>
        this.#call(
          "Runtime.callFunctionOn",
          { objectId, functionDeclaration: PROMISE_PROBE, returnByValue: true },
          budget(),
        ),
      );
      const probeProblem = problem(probe as Response);
      if (probeProblem !== undefined) return probeProblem;
      isPromise = (probe as Response).result?.value === true;
    }

    /**
     * Step 3: settle it, or read it out.
     *
     * `returnByValue: true` on both, because that is also what serialises the answer — and an unserialisable one
     * still arrives without a `value` key, which is the distinction the whole verb turns on.
     */
    const settled =
      objectId === undefined
        ? (first as Response)
        : await roundTrip(() =>
            isPromise
              ? this.#call(
                  "Runtime.awaitPromise",
                  { promiseObjectId: objectId, returnByValue: true, generatePreview: false },
                  budget(),
                )
              : this.#call(
                  "Runtime.callFunctionOn",
                  { objectId, functionDeclaration: "function () { return this; }", returnByValue: true },
                  budget(),
                ),
          );
    const settledProblem = problem(settled as Response);
    if (settledProblem !== undefined) return settledProblem;

    const result = (settled as Response).result;
    if (result === undefined || !("value" in result)) {
      return { kind: "unserialisable", description: result?.description ?? result?.type ?? "no result" };
    }

    let json: string;
    try {
      json = JSON.stringify(result.value) ?? "null";
    } catch (error) {
      return { kind: "unserialisable", description: (error as Error).message };
    }
    if (json.length > maxChars) return { kind: "too-large", chars: json.length, limit: maxChars };
    return { kind: "value", json };
  }

  /**
   * Click the first element matching a selector.
   *
   * The selector is the only caller-controlled value that reaches a page, so how it arrives is the whole
   * design: as `args[0]` to a fixed `functionDeclaration` via `Runtime.callFunctionOn`, never concatenated into
   * expression source. `Runtime.evaluate` cannot carry an argument, which is why this is the one call needing
   * the other method — and why the socket version's click was left unwired rather than quietly interpolated.
   *
   * A real mouse event at the element's centre, not `element.click()`: a synthetic click bypasses hit-testing
   * and reports success for an interaction a human could not have performed.
   */
  async click(selector: string): Promise<void> {
    const document = (await this.#call("Runtime.evaluate", {
      expression: DOCUMENT_EXPRESSION,
      objectGroup: "sidecar",
    })) as { result?: { objectId?: string } };
    const objectId = document.result?.objectId;
    if (objectId === undefined) throw new Error("the page exposed no document to click in");

    const located = (await this.#call("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: LOCATE_FUNCTION,
      arguments: [{ value: selector }],
      returnByValue: true,
    })) as { result?: { value?: { x: number; y: number } | null } };

    const point = located.result?.value;
    if (point === null || point === undefined) {
      throw new Error("no element matched " + JSON.stringify(selector));
    }
    for (const type of ["mousePressed", "mouseReleased"]) {
      await this.#call("Input.dispatchMouseEvent", {
        type,
        x: point.x,
        y: point.y,
        button: "left",
        clickCount: 1,
      });
    }
    // Layout settles after an interaction; measuring immediately reports the pre-click render.
    await new Promise<void>((done) => setTimeout(done, 150));
  }

  async close(): Promise<void> {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("the page was closed"));
    }
    this.#pending.clear();
  }
}

/**
 * The width and height from a PNG's own header, or undefined if those bytes are not a PNG.
 *
 * Read from the bytes rather than remembered from the request, because the request is exactly what was
 * found to be untrustworthy: `fullPage: true` was answered with the viewport and the caption said
 * `1280x800` for a 1280-by-300 image and a 1280x1600 one alike (issue #321). A caption derived from the
 * request can only ever restate the request.
 *
 * The IHDR chunk is required by the format to be first, so its fixed offsets are the whole parse:
 * 8 bytes of signature, 4 of length, 4 of type, then width and height as big-endian 32-bit.
 */
export function pngSize(data: string): { width: number; height: number } | undefined {
  const head = Buffer.from(data.slice(0, 32), "base64");
  if (head.length < 24) return undefined;
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let index = 0; index < signature.length; index++) {
    if (head[index] !== signature[index]) return undefined;
  }
  if (head.toString("latin1", 12, 16) !== "IHDR") return undefined;
  const width = head.readUInt32BE(16);
  const height = head.readUInt32BE(20);
  if (width === 0 || height === 0) return undefined;
  return { width, height };
}

// --- The fixed measurements. Constants: nothing here is built from caller input. -----------------

const VIEWPORT_EXPRESSION = `({ width: window.innerWidth, height: window.innerHeight })`;

/**
 * How much longer the transport may wait than the page's own evaluation budget.
 *
 * The page enforces the timeout the caller asked for; this is the allowance for the frame to arrive after it.
 * Both bounds exist because they answer different questions: the page's says "stop evaluating", the transport's
 * says "stop waiting", and only the second one survives a renderer that ignores the first.
 */
const EVAL_TIMEOUT_MARGIN_MS = 500;

/** Where the page is. A constant, like every other expression here: nothing is interpolated into it. */
const LOCATION_EXPRESSION = `location.href`;

const OVERFLOW_EXPRESSION = `(() => {
  const vw = window.innerWidth, vh = window.innerHeight;
  const out = [];
  for (const el of document.querySelectorAll("*")) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const name = el.id ? "#" + el.id : el.tagName.toLowerCase();
    if (r.right > vw + 1) out.push({ kind: "horizontal-overflow", selector: name, by: Math.round(r.right - vw) });
    if (r.bottom > vh + 1) out.push({ kind: "vertical-overflow", selector: name, by: Math.round(r.bottom - vh) });
  }
  return { viewport: { width: vw, height: vh }, problems: out.slice(0, 10) };
})()`;

const CONTRAST_EXPRESSION = `(() => {
  const parse = (c) => {
    const m = /rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/.exec(c);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };
  const lum = ([r, g, b]) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); const hi = Math.max(l1, l2), lo = Math.min(l1, l2);
    return (hi + 0.05) / (lo + 0.05); };
  const out = [];
  for (const el of document.querySelectorAll("body *")) {
    if (el.children.length > 0) continue;
    const text = (el.textContent || "").trim();
    if (text.length === 0 || text.length > 200) continue;
    const style = getComputedStyle(el);
    const fg = parse(style.color);
    const bg = parse(style.backgroundColor);
    if (!fg || !bg) continue;
    const r = ratio(fg, bg);
    const need = Number(style.fontSize.replace("px", "")) >= 24 ? 3 : 4.5;
    if (r < need) out.push({ kind: "contrast", selector: el.id ? "#" + el.id : el.tagName.toLowerCase(),
                               by: Math.round(r * 100) / 100, detail: "needs " + need + ":1" });
  }
  return { problems: out.slice(0, 10) };
})()`;

const OVERLAP_EXPRESSION = `(() => {
  const boxes = [...document.querySelectorAll("body *")]
    .map((el) => ({ el, r: el.getBoundingClientRect() }))
    .filter((x) => x.r.width > 0 && x.r.height > 0);
  const out = [];
  for (let i = 0; i < boxes.length && out.length < 10; i++) {
    for (let j = i + 1; j < boxes.length && out.length < 10; j++) {
      const a = boxes[i], b = boxes[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const dx = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
      const dy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      if (dx <= 1 || dy <= 1) continue;
      const name = (x) => (x.el.id ? "#" + x.el.id : x.el.tagName.toLowerCase());
      out.push({ kind: "overlap", selector: name(a) + " / " + name(b) });
    }
  }
  return { problems: out };
})()`;

/**
 * Locate an element by selector and return the centre of its box, or null.
 *
 * A constant `functionDeclaration`, not an expression: `args[0]` is the only way caller input enters, and it
 * enters as a value. `scrollIntoView` first, so a click on something below the fold lands on the element
 * rather than on whatever occupies its viewport coordinates.
 */
const LOCATE_FUNCTION = `function (selector) {
  const el = this.querySelector(selector);
  if (!el) return null;
  el.scrollIntoView({ block: "center", inline: "center" });
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
}`;

/** A handle on the document, for `Runtime.callFunctionOn`. */
const DOCUMENT_EXPRESSION = `document`;
