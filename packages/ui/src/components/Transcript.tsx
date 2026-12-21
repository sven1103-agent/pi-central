/**
 * The transcript pane.
 *
 * **Prose first, then the work as ONE group.** The conversation is what a reader follows; tools are
 * evidence. The version before last rendered every tool call AFTER every message, so a real session put
 * 1138 frames below the conversation and the agent's actual output became unfindable. The version before
 * THIS one grouped tools but still gave every `thinking` block its own top-level bar and every
 * thinking-only message its own `Assistant` heading, so a run of internal steps rendered as
 * `Assistant · [Thinking] · 1 tool · Assistant · [Thinking] · …` with every row already collapsed
 * (`img_18.png`).
 *
 * So the unit is now ACTIVITY, planned in `activity.ts`: a contiguous stretch of thinking and tool work
 * between two spans of real prose is one disclosure, and the host owns whether it is open so the answer
 * survives a session switch. Opening it shows the recorded steps in order, each tool call with its
 * arguments, capped output and full result behind a second disclosure.
 *
 * Two accessibility rules, both deliberate:
 *
 * 1. **No live region on the streaming tail.** Announcing per delta would emit hundreds of
 *    utterances per turn.
 * 2. **`aria-busy` while streaming**, so assistive tech does not read a half-written subtree.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Companion, shortContext, toneOf } from "./Companion.tsx";
import type { Transcript as TranscriptModel } from "../transcript.ts";
import type { TranscriptMessage } from "../transcript.ts";
import { imageKey } from "../transcript.ts";
import { previewsFor } from "../references.ts";
import { fileAt, type FileState } from "../files.ts";
import { messageImages, messageTexts, planEntries, type PlannedEntry } from "../activity.ts";
import { liveTurnState } from "../live-turn.ts";
import { LiveTurnCard } from "./LiveTurn.tsx";
import { MessageBody } from "./MessageBody.tsx";
import { TranscriptImage } from "./TranscriptImage.tsx";
import { ReferencePreview } from "./ReferencePreview.tsx";
import {
  decideOnSessionChange,
  hasScrollableContent,
  isFollowing,
  isMeasured,
  shouldFollow,
  type ScrollSample,
  type SessionScroll,
} from "../scroll.ts";
import { readerMoved, shouldSettleInstantly, tailStep } from "../follow-scroll.ts";
import { RunNotices } from "./RunNotices.tsx";
import { FollowToggle } from "./FollowToggle.tsx";
import { Loader } from "./Loader.tsx";

/**
 * How close to the bottom still counts as "following the tail".
 *
 * A tolerance rather than equality because a fractional `scrollTop` (zoom, a device pixel ratio,
 * a smooth scroll in flight) puts the arithmetic a pixel or two off the true bottom forever; with
 * `=== 0` the app would silently stop following at random. 80px is also roughly one line of prose
 * plus a marker, so nudging the wheel without meaning to scroll does not unpin.
 */
export const FOLLOW_THRESHOLD_PX = 80;

/**
 * Whether a scrolled container is close enough to the end to keep following it.
 *
 * Pure and exported so the rule is testable without a layout engine. jsdom reports every
 * element's `scrollHeight`, `scrollTop` and `clientHeight` as 0, so a test that had to drive the
 * real event would be asserting on a DOM that cannot scroll — which is how `"at the bottom"`
 * would pass for the wrong reason. The component and the test therefore share this one function.
 *
 * `clientHeight === 0` means the container has not been laid out (or is hidden). That is reported
 * as pinned: an unmeasured box must not throw a "jump to latest" control onto the screen.
 */
export function isAtBottom(
  metrics: { scrollHeight: number; scrollTop: number; clientHeight: number },
  threshold = FOLLOW_THRESHOLD_PX,
): boolean {
  const { scrollHeight, scrollTop, clientHeight } = metrics;
  if (!Number.isFinite(scrollHeight) || !Number.isFinite(scrollTop) || !Number.isFinite(clientHeight)) {
    return true;
  }
  if (clientHeight <= 0) return true;
  return scrollHeight - scrollTop - clientHeight < threshold;
}

export function TranscriptView({
  initialScroll,
  onScrollMemory,
  transcript,
  busy,
  centerEmptyComposer = false,
  sessionId,
  preview,
  previews,
  sessionLabel,
  followToken = 0,
  autoFollow = true,
  expectedCount = 0,
  loading = false,
  onOpenTool,
  onOpenTrace,
  showMarkers = true,
  activityOpen = {},
  onToggleActivity = () => {},
  onToggleAutoFollow,
  header,
  sessionCompanion,
  statusCompanion,
  statusStateWord,
  statusContextLabel,
  statusNearFull = false,
  footer,
  emptyState,
  historyError,
}: {
  /**
   * Where this session's transcript was left, if it has been read before (#80).
   *
   * Owned by `App`, NOT by this component, and that is forced by the shell: `SessionView` carries
   * `key={focused?.id}`, so it — and this pane inside it — **remounts on every session switch**. A
   * store kept here would be destroyed at exactly the moment it is needed. So the memory lives above
   * the remount boundary and is handed in.
   */
  initialScroll?: SessionScroll | undefined;
  /** Report the position back, so the owner can remember it for this session. */
  onScrollMemory?: (state: SessionScroll) => void;
  transcript: TranscriptModel;
  busy: boolean;
  /**
   * Centre the footer while this transcript is empty. The first recorded turn releases it to the dock.
   *
   * The parent supplies the intent; this pane also checks the transcript so a stale true prop can never
   * centre the composer beside an existing conversation.
   */
  centerEmptyComposer?: boolean | undefined;
  /**
   * Which session this transcript belongs to.
   *
   * Required rather than optional, because it is half of an image's identity (`imageKey`) and a default would have to
   * be invented. The reason it cannot be inferred from the transcript is that message ids are minted per transcript by
   * counting — every session has an `m0` — so a cache keyed without it would show one session another's screenshot.
   */
  sessionId: string;
  /**
   * Ask for an image a turn names by path, so the turn can preview it.
   *
   * Called from an effect rather than during render, because it dispatches: rendering must stay a pure function of
   * state. The receiver is expected to ignore a path it already knows, so a repeated call is cheap.
   */
  preview?: ((path: string) => void) | undefined;
  /**
   * What is known about each named image.
   *
   * Absent means the caller does not preview references at all — the correct behaviour for an embedding with no
   * filesystem access behind it, where showing "Reading…" would be a permanent promise nobody would keep.
   */
  previews?: ((path: string) => FileState) | undefined;
  sessionLabel: string;
  /**
   * Changes when the reader sends a prompt, which re-arms following (#86).
   *
   * Sending is an act: you want to watch the reply. Without this, any earlier scroll left the reader
   * un-pinned for ever, so the answer arrived off-screen — the reported symptom.
   */
  followToken?: number;
  /**
   * Whether the transcript scrolls itself to new output (#86).
   *
   * False means it never moves on its own, whatever the scroll position. The explicit *Jump to
   * latest* still works: that is the reader asking.
   */
  autoFollow?: boolean;
  /**
   * How many messages Pi says the session has.
   *
   * Passed so the empty state cannot CONTRADICT the header. A screenshot once showed
   * `634 msgs` in the header and "No messages yet." underneath — both from real data, and
   * visibly disagreeing. An empty transcript with a non-zero count is history that has not
   * arrived, not an empty session.
   */
  expectedCount?: number;
  /** True once the session is up and its history has been requested. */
  loading?: boolean;
  onOpenTool?: (toolCallId: string) => void;
  /**
   * Open the Trace panel on this turn's work, without selecting a call.
   *
   * The live card's trace mark uses it. Narrower than `onOpenTool` on purpose: the mark means "show me the trace",
   * and picking an arbitrary call for the reader would be answering a question they did not ask.
   */
  onOpenTrace?: (() => void) | undefined;
  /**
   * Whether activity groups are shown at all.
   *
   * The old control was `showMarkers` — "position markers for tool work", which is still what this
   * means: OFF is pure reading, and the trace panel remains the way to reach what ran. It is NOT a way
   * to hide failures: an activity group carrying a failed call, or one still running, is always
   * rendered, because the one line that needs attention cannot be behind a preference.
   */
  showMarkers?: boolean;
  /**
   * Which activity groups the reader has opened, by group key.
   *
   * Owned by the HOST, not by this pane: `SessionView` remounts per session (`key={focused?.id}`), so a
   * store here would be destroyed exactly when the reader comes back — the defect #108 reported for the
   * trace window, one level down. A group's key is derived from its first recorded part, so it is stable
   * across deltas, tool arrivals and streaming.
   */
  activityOpen?: Record<string, boolean>;
  onToggleActivity?: (key: string, open: boolean) => void;
  /**
   * Turn automatic following of new output on or off.
   *
   * Owned by `App` (the preference is app-wide, not per transcript), rendered here because the scroller's top
   * edge is where the behaviour it controls is visible. Omitted means no control — an embedding with no opinion
   * about following does not get a dead button.
   */
  onToggleAutoFollow?: (() => void) | undefined;
  /**
   * The composer (or the dialog dock that replaces it), rendered at the foot of the transcript.
   *
   * A slot rather than the component itself: this pane is about reading and scrolling, and it should not know
   * about prompts, queues or steering. `App` decides what occupies the Foot.
   */
  footer?: React.ReactNode;
  /**
   * What the lane shows instead of the generic "No messages yet." copy when the conversation is empty.
   *
   * The caller supplies the state that explains the emptiness — a failed session's recovery surface — rather
   * than this pane inventing a reason it does not know. The centred first-prompt surface still wins when it
   * is showing (`centerEmptyComposer`), because that is a field, not an empty transcript.
   */
  emptyState?: React.ReactNode;
  /**
   * The focused session's header.
   *
   * A SLOT, and placed by the transcript rather than by the shell, because the right placement depends on how much
   * room the transcript has. On a wide column it floats at the top right of the reading area as a companion to the
   * conversation — the review's point was that a full-width band above it reads as window chrome rather than as
   * something belonging to the session. Narrow, there is no room beside the prose, so it becomes a compact row above
   * the scroller.
   *
   * `container-type: inline-size` on this region is what makes that a container query rather than a guess about the
   * window: the same window can hold a wide transcript or a narrow one, depending on the panel.
   */
  header?: React.ReactNode;
  /**
   * The Session umbrella (name, workspace, model) as CONTENT.
   *
   * Rendered in the leading margin beside the centred lane on wide windows, and as a leading edge tab when there is
   * no room for a margin. It never occupies a band above the scroller.
   */
  sessionCompanion?: React.ReactNode;
  /** The Status card (state, usage, controls) as CONTENT — trailing margin or trailing edge tab. */
  statusCompanion?: React.ReactNode;
  /** The session's state, in the app's own words, for the Status edge tab. */
  statusStateWord?: string | undefined;
  /** `ctx 37%` for the Status edge tab — the one number that changes a decision. */
  statusContextLabel?: string | undefined;
  /** Is that measurement near the threshold? The Status tab's one colour change. */
  statusNearFull?: boolean | undefined;
  /**
   * Why the conversation could not be read, if it could not be.
   *
   * Passed so the pane can stop claiming to be loading. A failed read and an empty conversation
   * look identical from here, and rendering the failure as "Loading…" tells the reader to wait for
   * something that is never coming.
   */
  historyError?: string | undefined;
}) {
  const endRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  /** Whether this mount has already shown content, and whether its first turn is being anchored. */
  const hadContentRef = useRef(transcript.messages.length > 0 || transcript.tools.length > 0);
  const anchorFirstTurnRef = useRef(false);
  const pinnedRef = useRef(true);
  /**
   * The same fact as `pinnedRef`, in state.
   *
   * The ref is what the scroll effect reads (it must not re-subscribe on every scroll), but the
   * CONTROL's presence has to re-render. Using the ref alone would compute the button correctly
   * and never show it — a control that exists but is never visible.
   */
  const [pinned, setPinned] = useState(true);
  /**
   * Which ends of the scroller have content the reader cannot see (ADR-0017).
   *
   * Replaces the scrollbar, which drew a vertical rule longer than the message it belonged to. Held as one
   * object so a single measurement updates both ends together, and so the two can never report a state the
   * scroll position does not have.
   */
  const [overflow, setOverflow] = useState<{ up: boolean; down: boolean }>({ up: false, down: false });

  /** Which edge-tab companion is pinned open on a narrow transcript. Hover previews live inside each Companion. */
  const [pinnedRail, setPinnedRail] = useState<"leading" | "trailing" | null>(null);
  const pinLeading = useCallback((next: boolean) => setPinnedRail((current) => (next ? "leading" : current === "leading" ? null : current)), []);
  const pinTrailing = useCallback((next: boolean) => setPinnedRail((current) => (next ? "trailing" : current === "trailing" ? null : current)), []);

  /**
   * The memory callback, readable from the scroll handler.
   *
   * The listener is attached once on mount (it must not re-subscribe on every scroll), so it would
   * otherwise capture the first render's closure.
   */
  const memoryRef = useRef(onScrollMemory);
  memoryRef.current = onScrollMemory;
  /** The previous measurement, so growth can be told apart from the reader scrolling. */
  const sample = useRef<ScrollSample | undefined>(undefined);

  // Follow the tail only while the reader is already at the bottom. Auto-scrolling someone who
  // has scrolled up to read is the most common failure of a streaming transcript.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onScroll = () => {
      /* The first-turn anchor is ours, not a reader scrolling away from the answer. */
      if (anchorFirstTurnRef.current) {
        lastWritten.current = container.scrollTop;
        pinnedRef.current = true;
        setPinned(true);
        return;
      }
      const current: ScrollSample = {
        scrollTop: container.scrollTop,
        scrollHeight: container.scrollHeight,
        clientHeight: container.clientHeight,
      };
      const previous = sample.current;
      /*
       * THE SCROLL THAT MADE THE ANIMATION POSSIBLE (ADR-0017, and the reason #86 could be revisited).
       *
       * An intermediate position of our own glide is indistinguishable from the reader scrolling up by measurement
       * alone — that is exactly what made `scroll-behavior: smooth` un-pin the pane in #86. So before anything is
       * concluded, a position that matches what we last wrote is discarded: it is our own movement, it says nothing
       * about what the reader wants, and reporting it would stop the very animation producing it.
       *
       * The comparison is against what the browser REPORTED after the last assignment, not what was assigned, because
       * it clamps and rounds. A difference beyond the tolerance is a wheel notch, a keypress or a drag — the reader.
       */
      if (readerMoved(container.scrollTop, lastWritten.current)) {
        // The reader took control mid-glide: stop immediately rather than sliding out from under them.
        stopFrames();
      }
      lastWritten.current = null;
      // Only a real measurement may become the previous one: an unmeasured sample reads as enormous
      // growth and would cancel the reader's whole distance from the bottom (see `isMeasured`).
      if (isMeasured(current)) sample.current = current;
      // Growth since the last sample is discounted, because a scroll event arrives AFTER the browser
      // painted whatever arrived meanwhile. Without the discount, output outrunning the scroll looks
      // exactly like the reader scrolling away — which is the bug: the pane stopped following the
      // moment the stream got ahead of it.
      const following =
        previous !== undefined && isMeasured(previous)
          ? isFollowing(previous, current, FOLLOW_THRESHOLD_PX)
          : isAtBottom(container);
      /*
       * On MOUNT, the RESTORE DECISION wins over this measurement (issue #141).
       *
       * `onScroll()` is called once on mount to seed the control's state, and it measures a container
       * that has not been positioned yet: content present, `scrollTop` still 0. That reads as "not at the
       * bottom", so it set `pinnedRef = false` — the app had just decided to FOLLOW, and the measurement
       * silently overrode it before the follow effect ever ran. Which is why returning to a session you
       * were following left you at the top.
       *
       * `restoring` is true for exactly the mount tick and false ever after, so a real scroll — the reader
       * taking control — behaves as it always did.
       */
      /*
       * The two fades are driven from the SAME measurement as the follow decision (ADR-0017).
       *
       * With the scrollbar gone, "is there more above / below" is the only position information left, so it
       * must not be computed twice or from a second source. `up` is any scroll at all; `down` is the same
       * question `following` answers, and deriving it here rather than from `pinned` keeps a re-render from
       * being able to disagree with the ref the follow effect reads.
       *
       * SET BEFORE THE `restoring` GUARD, and that guard is the reason it was briefly broken: it returns on the
       * mount measurement, so every fade state computed after it was skipped exactly once — on the first paint,
       * which is the only paint a static render ever produces. Overflow is pure geometry, so unlike `pinned` it
       * has no #141 problem to inherit: an unpositioned box simply reports what it can see.
       */
      setOverflow({
        up: container.scrollTop > 1,
        down: !following,
      });

      if (restoring.current) return;
      // One measurement, two consumers, so the control and the follow behaviour cannot disagree
      // about whether the reader is at the bottom.
      pinnedRef.current = following;
      setPinned(following);
      /*
       * Do NOT record a position measured before there is content to scroll (issue #141, follow-up).
       *
       * The listener runs once on mount, and the pane mounts BEFORE its history is fetched — so the first
       * measurement is `{ scrollTop: 0, height: 0, client: 0 }` of an empty box. Writing that to memory
       * destroyed the offset the reader actually left at, and the next visit restored `scrollTop: 0`: the
       * transcript jumped to the BEGINNING.
       *
       * `isMeasured` already existed for the growth-discount; the same predicate is what distinguishes
       * "a real position" from "nothing to measure yet".
       */
      if (isMeasured(current)) {
        memoryRef.current?.({ scrollTop: current.scrollTop, pinned: following });
      }
    };
    container.addEventListener("scroll", onScroll, { passive: true });
    // Measured once on mount as well: a restored page or a re-render after resize can already be
    // scrolled away from the bottom, and the control would otherwise stay hidden until the first
    // scroll event — which, if the reader never scrolls again, is never.
    onScroll();
    // The seed is done; from here a scroll event is the reader moving, not the pane settling.
    restoring.current = false;
    return () => container.removeEventListener("scroll", onScroll);
  }, []);

  /**
   * Put the transcript back where this session was left, or open it at the end.
   *
   * A LAYOUT effect on purpose: it has to run before the follow effect below, which fires on every
   * render. Otherwise a restored position would be immediately overridden by a scroll to the end,
   * and the restore would be invisible — which is exactly the behaviour #80 reported.
   *
   * A session never opened has nothing to restore, and opens following the tail: an agent may have
   * produced a great deal since the last look (see `decideOnSessionChange`).
   */
  const pendingRestore = useRef<SessionScroll | undefined>(undefined);
  /**
   * True for the mount tick only.
   *
   * The listener seeds `pinned` from a measurement on mount, and at that moment the container has content
   * but no position yet — so the measurement says "not at the bottom" and would override the restore
   * decision. Cleared after the first measurement, so every later scroll is the reader's and is honoured.
   */
  const restoring = useRef(true);

  useLayoutEffect(() => {
    const decision = decideOnSessionChange(initialScroll);
    if (decision.kind === "follow-end") {
      pinnedRef.current = true;
      setPinned(true);
      return;
    }
    pinnedRef.current = decision.pinned;
    setPinned(decision.pinned);
    // HELD, not applied: the pane mounts before its history has been fetched, so the container is
    // empty for the first frames and an offset set now would be clamped to 0 — landing the reader at
    // the top, which is the bug this exists to fix. Applied by the effect below, once there is
    // something to scroll.
    pendingRestore.current = { scrollTop: decision.scrollTop, pinned: decision.pinned };
    // Mount-only: this pane is remounted per session by the shell's `key`, so a mount IS a session
    // switch, and `initialScroll` belongs to exactly one session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Apply a held restore as soon as the content can take it.
   *
   * A layout effect with no dependencies, so it runs on every render *before* the follow effect
   * below — the order matters, because a restore applied after the follow would be overridden by a
   * scroll to the end.
   */
  useLayoutEffect(() => {
    const pending = pendingRestore.current;
    if (!pending) return;
    const container = containerRef.current;
    if (!container) return;
    if (!hasScrollableContent(container.scrollHeight, container.clientHeight)) return;
    container.scrollTop = pending.scrollTop;
    pendingRestore.current = undefined;
  });


  /**
   * The one place that moves the scroller toward the tail (ADR-0017).
   *
   * ## What this replaces, and why
   *
   * Three separate paths used to move it, each with a direct assignment or `scrollIntoView`: this effect, the
   * `ResizeObserver` below, and the re-arm on send. Every one of them was a TELEPORT — an instant jump to a new
   * position, once per commit, with no interpolation. That is what the report describes: *"producing the tokens is
   * not the issue, it is how smooth the scrolling happens"*. Coalescing deltas changes how often a jump happens and
   * nothing about how each one looks.
   *
   * So all three call `followTail`, which glides. The arithmetic lives in `follow-scroll.ts`, tested without a DOM.
   *
   * ## Why animating is safe now, having been forbidden since #86
   *
   * #86 removed `scroll-behavior: smooth` because the animation's intermediate positions were read as "the reader
   * scrolled away", so the pane un-pinned itself and stopped following. The diagnosis was right; the conclusion was
   * too broad. The defect was MEASURING `pinned` from scroll events during our own animation.
   *
   * `lastWritten` closes that: the scroll handler compares what the browser reports with what we last assigned, and
   * a difference within `READER_SCROLL_TOLERANCE_PX` is ours. Only a real movement un-pins. That is the whole safety
   * argument, and it is one comparison rather than a re-design of the follow logic.
   */
  const lastWritten = useRef<number | null>(null);
  const frameRef = useRef<number | null>(null);

  /**
   * Does the reader want motion? Read live rather than captured, so a preference changed while the app is open is
   * honoured without a remount — and so a test can stub it.
   */
  const reducedMotion = useCallback((): boolean => {
    if (typeof matchMedia !== "function") return false;
    try {
      return matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
      return false;
    }
  }, []);

  /**
   * One frame, or immediately when there is no frame clock.
   *
   * `requestAnimationFrame` is not guaranteed: jsdom does not implement it, and a test that mounted this component
   * without one made every follow throw a `TypeError` — which surfaced as "the pane did not scroll", three layers
   * away from the cause. A follow that cannot animate must still FOLLOW, so the fallback runs the step once and
   * settles instantly, which is the reduced-motion behaviour and correct for any environment without a frame clock.
   */
  const onFrame = useCallback((step: () => void): number | null => {
    if (typeof requestAnimationFrame !== "function") {
      step();
      // Null rather than a fake id: there is no pending frame to cancel, and a sentinel number would have to be
      // special-cased at every `cancelAnimationFrame` call site.
      return null;
    }
    return requestAnimationFrame(step);
  }, []);

  /** Cancel a pending frame, whatever produced it. */
  const stopFrames = useCallback(() => {
    if (frameRef.current === null) return;
    if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
  }, []);

  const followTail = useCallback(
    (options: { force?: boolean; instant?: boolean } = {}) => {
      const container = containerRef.current;
      if (container === null || anchorFirstTurnRef.current) return;
      /*
       * The PINNED flag is read at call time, not captured — the rule the ResizeObserver already needed. A captured
       * value would leave following armed after the reader scrolled away, and the pane would keep pulling them back.
       */
      if (options.force !== true && !shouldFollow(autoFollow, pinnedRef.current)) return;

      const target = container.scrollHeight - container.clientHeight;
      const remaining = target - container.scrollTop;
      if (!Number.isFinite(remaining) || remaining === 0) return;

      /*
       * TWO reasons to arrive instead of gliding, and neither is a distance (ADR-0017).
       *
       * `instant` is set by the callers where the READER asked to be somewhere — a restore on open, the Jump to
       * latest pill. Animating a request shows them a delay they did not ask for. Content arriving underneath them
       * is the opposite case and always glides, however far it moved: that is the motion that was reported as
       * abrupt, and it was abrupt precisely because it used to take this branch.
       */
      if (options.instant === true || shouldSettleInstantly(reducedMotion())) {
        stopFrames();
        container.scrollTop = target;
        lastWritten.current = container.scrollTop;
        return;
      }

      // Already gliding: do NOT start a second loop. The running one reads `scrollHeight` each frame, so it is
      // already heading for the new target — which is exactly what "re-target each frame" means, with no extra state.
      if (frameRef.current !== null) return;

      const step = () => {
        const box = containerRef.current;
        if (box === null) {
          frameRef.current = null;
          return;
        }
        // Re-read both numbers EVERY frame: content arrives between frames, and a target captured once would be
        // stale by the time the glide got there.
        const live = box.scrollHeight - box.clientHeight - box.scrollTop;
        if (!shouldFollow(autoFollow, pinnedRef.current) || Math.abs(live) < 0.5) {
          box.scrollTop = box.scrollHeight - box.clientHeight;
          lastWritten.current = box.scrollTop;
          frameRef.current = null;
          return;
        }
        box.scrollTop = box.scrollTop + tailStep(live);
        // Read BACK, not the value assigned: the browser clamps and rounds, and the next comparison must be
        // against what it actually reports or the first clamped frame reads as the reader moving.
        lastWritten.current = box.scrollTop;
        // Through `onFrame`, never `requestAnimationFrame` directly — this was the one path left calling it raw
        // after the fallback was added, and it threw in jsdom while every other path was guarded.
        frameRef.current = onFrame(step);
      };
      frameRef.current = onFrame(step);
    },
    [autoFollow, reducedMotion, onFrame],
  );

  /*
   * Anchor the FIRST turn at the top for one frame, then resume ordinary tail following.
   *
   * Without this, the send re-arm and the first record both pull toward the tail before the reader has
   * seen where the conversation starts. The ref suppresses followTail and the scroll handler only until
   * the next frame; later deltas follow normally. Existing history never takes this path.
   */
  useLayoutEffect(() => {
    const hasContent = transcript.messages.length > 0 || transcript.tools.length > 0;
    if (!hasContent) {
      hadContentRef.current = false;
      return;
    }
    if (hadContentRef.current) return;
    hadContentRef.current = true;
    const container = containerRef.current;
    if (container === null) return;
    anchorFirstTurnRef.current = true;
    pinnedRef.current = true;
    setPinned(true);
    container.scrollTop = 0;
    lastWritten.current = 0;
    onFrame(() => {
      anchorFirstTurnRef.current = false;
    });
  }, [transcript, onFrame]);

  // Cancel on unmount, or a glide left running holds a container that is gone.
  useEffect(() => stopFrames, [stopFrames]);

  useEffect(() => {
    followTail();
  });

  /**
   * Keep following when the content grows AFTER paint.
   *
   * ## The bug this fixes, reported from use
   *
   * *"when you prompt with an image reference, the rendered message with the thumbnail is not shown completely, even
   * with auto-follow on. When the assistant starts to work, then the transcript goes back to the end and following."*
   *
   * The follow effect above runs on every render, but a render is not when the height arrives. React writes the DOM,
   * the browser lays it out, and only THEN does it fetch and decode a lazy image — so on the frame where a preview turns
   * from "Reading…" into a picture, the `<img>` occupies **zero height**. `scrollIntoView` faithfully scrolls to an end
   * that is about to move down by 12vh, and then nothing else happens: the next render is not due until the agent emits
   * its first delta. Which is exactly what was seen — an incomplete turn, then a jump to the bottom once work started.
   *
   * ## Why an observer rather than a better-timed effect
   *
   * No effect runs at the right moment. `useLayoutEffect` is too early (no image yet), `useEffect` is too early (decode
   * is async), and `img.onload` would have to be plumbed through every image, every collapsed disclosure and every
   * syntax-highlighted code block — because they ALL change height after paint, and the preview is merely the newest
   * member of that family. A `ResizeObserver` on the lane covers the whole class: anything that makes the conversation
   * taller, for any reason, moves the tail and this follows it.
   *
   * The cost is that it fires for non-tail changes too — expanding a disclosure far above the reader scrolls the bottom
   * by the same amount. That is correct behaviour for a pane that is following, and it is the same thing the existing
   * effect already does on every render.
   */
  /**
   * Sending a prompt re-arms following (#86).
   *
   * The reported symptom was that a reply arrived off-screen after a prompt, because an earlier
   * scroll had un-pinned the reader and nothing ever re-pinned them. Following is re-enabled BEFORE
   * the scroll for the same reason `jumpToLatest` does it: the scroll event fires a handler that
   * would otherwise immediately un-follow the reader again.
   *
   * The first run is skipped — the token starts at 0 and is only meaningful once it changes.
   */
  const rearmToken = useRef(followToken);
  useEffect(() => {
    if (rearmToken.current === followToken) return;
    rearmToken.current = followToken;
    pinnedRef.current = true;
    setPinned(true);
    // `force`, because the whole point of re-arming is that following was OFF a moment ago — the flag has just been
    // set, and reading it again inside `followTail` would be a second decision about the same fact.
    followTail({ force: true, instant: true });
  }, [followToken, followTail]);


  const laneRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const lane = laneRef.current;
    if (lane === null || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => {
      /*
       * The PINNED flag is read at fire time, not captured.
       *
       * A captured value would be the reader's choice as of the observer's first render, so scrolling away would leave
       * following armed and the pane would keep pulling them back — the opposite defect, and a much worse one. Reading
       * the ref means "the reader is following RIGHT NOW", which is the only question this should ask.
       */
      if (!shouldFollow(autoFollow, pinnedRef.current)) return;
      /*
       * Through `followTail` rather than a direct assignment (ADR-0017).
       *
       * The direct assignment here was correct about one thing and wrong about another: `scrollIntoView` can move an
       * ANCESTOR scroll port too, which on a growing transcript means the whole window jumping. `followTail` writes
       * `scrollTop` on this container only, so that protection is kept — and the move now glides instead of teleporting.
       *
       * This observer is also the path a lazy image takes when it decodes, which is the case that motivated it: the
       * height arrives after paint, so the correct response is to start moving rather than to have already moved.
       */
      followTail();
    });
    observer.observe(lane);
    return () => observer.disconnect();
    /*
     * `autoFollow` is a dependency because the callback closes over it and must respect a change without
     * re-subscribing being avoidable. `pinnedRef` deliberately is NOT: a ref is stable, and re-subscribing on every
     * pin change would tear down and rebuild the observer on every scroll.
     */
  }, [autoFollow]);

  /**
   * Return to the newest content and start following again.
   *
   * Re-enabling the follow BEFORE scrolling is the load-bearing order: `scrollIntoView` fires a
   * scroll event, and if the flag were still false when that event was handled, the handler would
   * immediately re-pin the reader to "not following" — the button would scroll once and then stop
   * following, which is the bug it exists to fix. Setting it first means the resulting event
   * agrees.
   */
  const jumpToLatest = useCallback(() => {
    // Re-pin BEFORE moving, and that order is load-bearing: the resulting scroll event runs the handler, which
    // would otherwise immediately un-follow the reader again — the bug this control exists to fix (#86).
    pinnedRef.current = true;
    setPinned(true);
    /*
     * THROUGH `followTail`, NOT `scrollIntoView` (ADR-0017).
     *
     * This used to be `scrollIntoView({ block: "end", behavior: "smooth" })` plus a direct assignment as
     * "belt and braces". Three things were wrong with that, and only the third was obvious:
     *
     *   - `scrollIntoView` can move an ANCESTOR scroll port, so a deliberate jump could move the whole window;
     *   - `behavior: "smooth"` is the browser's own animation, which this component cannot cancel when the reader
     *     takes over — and cannot re-target when the agent keeps emitting while it runs;
     *   - and the direct assignment overrode the smooth scroll immediately, so in practice this control TELEPORTED
     *     despite asking for an animation.
     *
     * `force: true`, because the reader has explicitly asked to go to the tail — `pinnedRef` has just been set, and
     * reading it again inside would be a second decision about a fact already decided here.
     */
    followTail({ force: true, instant: true });
  }, [followTail]);

  const isEmpty = transcript.messages.length === 0 && transcript.tools.length === 0;
  // An error is not "still loading": the attempt is over.
  const awaitingHistory = isEmpty && expectedCount > 0 && historyError === undefined;
  const failed = isEmpty && historyError !== undefined;
  const centeredComposer = centerEmptyComposer && isEmpty && !awaitingHistory && !failed && !loading && footer !== undefined;
  /*
   * Memoized on the TRANSCRIPT reference (issue #151).
   *
   * `transcript` comes from the store, which replaces the object only when that session's records change — so
   * this recomputes when the session is written to and not when unrelated state (panel width, a toast, another
   * session's streaming) re-renders the tree. It was a plain call, so the plan was rebuilt on every render.
   */
  const entries = useMemo(() => planEntries(transcript), [transcript]);
  const liveTurn = liveTurnState(transcript, busy);

  /**
   * The image paths the reader's own messages NAME, in message order.
   *
   * Only USER messages are scanned. An assistant message that says "I looked at img_17.png" is describing its own work,
   * and the picture is already inside the activity group for the `read` that produced it — previewing it here as well
   * would draw the same screenshot twice in one conversation and attribute the second copy to prose that merely
   * mentions it.
   */
  const referenced = useMemo(() => {
    const found: { messageId: string; paths: string[] }[] = [];
    for (const message of transcript.messages) {
      if (message.role !== "user") continue;
      const text = messageTexts(message, message.blocks.map((_, index) => index).filter((index) => {
        const block = message.blocks[index];
        return block?.kind === "text";
      })).join("\n");
      const paths = previewsFor(text);
      if (paths.length > 0) found.push({ messageId: message.id, paths });
    }
    return found;
  }, [transcript]);

  /**
   * The paths one message names, or `undefined`.
   *
   * A linear scan of a list that is almost always EMPTY, over at most a handful of entries — measured against the
   * alternative rather than assumed: this is cheaper than building a `Map` per render for a lookup that nearly always
   * misses, and it keeps the pane free of a store. The list being empty for almost every session is the fact that
   * decides it; a `Map` here would be an allocation to make the common case slower.
   *
   * `Transcript.tsx` is also held by a structural test that forbids a per-session store in this file (the pane remounts
   * on every session switch), so the absence of a cache is a documented property rather than an oversight.
   */
  const pathsFor = useCallback(
    (messageId: string): readonly string[] | undefined =>
      referenced.find((entry) => entry.messageId === messageId)?.paths,
    [referenced],
  );

  /**
   * Ask for what is not known yet.
   *
   * An effect rather than a call during planning because the receiver dispatches, and rendering must be pure. The
   * request is idempotent at the receiver (`unloaded` check), so the only cost of an extra run is one map lookup —
   * which matters because this runs on every record while a session streams.
   *
   * A session that is merely being READ (not running) still resolves these: `readFile` is served by the orchestrator
   * from its own process, and the history view is exactly where a reader names old screenshots.
   */
  useEffect(() => {
    if (preview === undefined) return;
    for (const { paths } of referenced) {
      for (const path of paths) preview(path);
    }
  }, [referenced, preview]);

  return (
    // The scroller and the control are SIBLINGS rather than parent and child, and that is
    // deliberate: an absolutely-positioned button inside a scrolling container scrolls away with
    // the content, which is exactly when it is needed. `.transcript-wrap` is the positioned
    // ancestor instead, so the button stays put while the conversation moves.
    //
    // The wrap also reserves the strip the button floats in (issue #71) — see the CSS. Being a
    // sibling is what makes that possible, and the reservation is what stops the button covering a
    // line of text at any scroll position.
    /*
      THREE ELEMENTS, and the outer one exists only to be a CONTAINER QUERY TARGET.
      
      A container cannot be styled by its own container query — an element with `container-type` is not matched by
      `@container` rules that name it. `.transcript-wrap` declares the container, so every `@container transcript`
      rule that named `.transcript-wrap.has-header` was silently ignored: the narrow layout never applied, and the
      wide row simply overflowed the window with the column pushed off-screen.
      
      So: `transcript-shell` is the query container (it declares `container-type` and nothing else), and
      `transcript-wrap` is the box the queries style. Two elements, one job each.
    */
    <div className={`transcript-shell${centeredComposer ? " is-composer-centered" : ""}`}>
    <div
      className={`transcript-wrap${
        sessionCompanion !== undefined || statusCompanion !== undefined ? " has-header" : ""
      }`}
    >
      {/*
        TWO COMPANIONS, two topics: Session (name, workspace, model) leading and Status (state, usage, controls)
        trailing. On a wide window each is a sticky card in the margin beside the centred lane; when the container
        is narrow enough that margins cannot hold them, each becomes an edge tab instead of a band above the
        scroller. The lane and its vertical space are unchanged in both shapes.
      */}
      {sessionCompanion !== undefined && (
        <Companion
          side="leading"
          label={`Session details for ${sessionLabel}`}
          pinned={pinnedRail === "leading"}
          onPinned={pinLeading}
          tab={
            <svg className="session-peek-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
              <path d="M2 4h6M12 4h2M2 8h2M8 8h6M2 12h7M13 12h1" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
              <circle cx="10" cy="4" r="1.6" fill="none" stroke="currentColor" strokeWidth="1.3" />
              <circle cx="6" cy="8" r="1.6" fill="none" stroke="currentColor" strokeWidth="1.3" />
              <circle cx="11" cy="12" r="1.6" fill="none" stroke="currentColor" strokeWidth="1.3" />
            </svg>
          }
        >
          {sessionCompanion}
        </Companion>
      )}
      {statusCompanion !== undefined && (
        <Companion
          side="trailing"
          label={`Session status for ${sessionLabel} — ${statusStateWord ?? ""}, ${statusContextLabel ?? ""}`}
          pinned={pinnedRail === "trailing"}
          onPinned={pinTrailing}
          tab={
            <>
              <svg className="session-peek-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
                <path d="M1.5 8h3l1.5-4 3 8 1.5-4h4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span className={`session-peek-dot is-${toneOf(statusStateWord ?? "")}`} aria-hidden="true" title={statusStateWord} />
              <span className={`session-peek-ctx mono${statusNearFull ? " is-full" : ""}`} aria-hidden="true">
                {shortContext(statusContextLabel ?? "")}
              </span>
            </>
          }
        >
          {statusCompanion}
        </Companion>
      )}
      {/*
        The reading column: scroller + composer, as ONE box.
        
        It exists so the centring has a single thing to centre. Centring via grid track sizes was unreliable — a
        `minmax(0, 72ch)` track plus `justify-content: center` left the pair pinned to the left edge on a wide window
        (`img_30.png`), and a layout whose centring depends on how track max-sizing resolves is a layout that will
        drift again. This wrapper is an ordinary block with an explicit width, centred by its parent.
      */}
      <div className="transcript-main">
      {/*
        The viewport: the scroller plus its floating control.
        
        A wrapper exists so the `Jump to latest` pill has something to be positioned against that is NOT the whole
        reading column. Anchored to the column it sat under the composer — 44px from a bottom edge that is below the
        input — so the control meant for the conversation appeared over the thing you type into.
      */}
      <div
        className="transcript-viewport"
        data-overflow={[overflow.up ? "up" : "", overflow.down ? "down" : ""].filter(Boolean).join(" ")}
      >
      {/*
        THE TWO FADES, which replace the scrollbar (ADR-0017).

        Decoration, so both are aria-hidden: the content still scrolls, the keyboard still moves it, and the
        "Jump to latest" pill still states in words that there is newer output below. A reader who cannot see a
        gradient loses no information, and a screen reader is not told twice.
      */}
      <div className="transcript-fade is-top" aria-hidden="true" />
      <div className="transcript-fade is-bottom" aria-hidden="true" />
      <div
        className="transcript"
        ref={containerRef}
        tabIndex={0}
        role="region"
        aria-label={`Transcript for ${sessionLabel}`}
        aria-busy={busy || undefined}
      >
        <div className="transcript-lane" ref={laneRef}>
        {failed ? (
        <div className="empty" style={{ padding: 0 }}>
          <h2>Could not load this session's history</h2>
          <p>{historyError}</p>
          <p className="dim">
            {`Pi reports ${expectedCount} message${expectedCount === 1 ? "" : "s"} in this session, `}
            so they exist — the request for them failed. Reconnect, or reload the page, to try again.
          </p>
        </div>
      ) : awaitingHistory || (isEmpty && loading) ? (
        <div className="empty transcript-loading" style={{ padding: 0 }}>
          <Loader size="large" text="Loading this session's history…" />
        </div>
      ) : isEmpty && !loading ? (
        centeredComposer ? null : (
          emptyState ?? (
            <div className="empty" style={{ padding: 0 }}>
              <h2>No messages yet.</h2>
              <p>
                This session works in its own scratch workspace. Anything it writes stays there.
                To work in a project, use <strong>Open in a directory</strong>.
              </p>
            </div>
          )
        )
      ) : (
        <>
          {/*
            The transcript renders the CONVERSATION ONLY.

            Tool and thinking detail lives in the Trace panel, and so does a failure. A banner per failed group was
            tried and removed: a tool call can take milliseconds, so the banner appeared, announced itself and vanished
            within a frame, moving every turn below it each time. The live card's warning badge carries the count for the
            turn that is running and does not move; a failure in a settled turn is found in the trace, beside the
            arguments and output it belongs to.
          */}
          {entries.map((entry) =>
            entry.kind === "message" ? (
              <Turn
                key={entry.key}
                entry={entry}
                sessionId={sessionId}
                previews={previews}
                referenced={pathsFor(entry.message.id)}
              />
            ) : null,
          )}
        </>
      )}
        {/*
          The notices are inside the LANE and OUTSIDE the branch: a compaction or a retry is part of what is
          happening whether or not there is a message to show yet, and an empty transcript with a retry in flight is
          exactly when a reader needs to see it. `aria-busy` on the region must not imply the notices are unfinished,
          which is why they sit below the conversation rather than inside it.
        */}
        {liveTurn !== undefined && (
          <LiveTurnCard
            {...liveTurn}
            toolCalls={transcript.tools}
            onOpenTool={onOpenTool}
            onOpenTrace={onOpenTrace}
          />
        )}
        <RunNotices notices={transcript.notices} />
        </div>

        {/* The end sentinel stays INSIDE the scroller and outside the lane: it is a scroll anchor, not content. */}
        <div ref={endRef} />
      </div>

      {/*
        * Appears only while the reader is unpinned from the bottom, which is the only moment it
        * has a job. A control that is always present is noise; one that appears when it can do
        * nothing is a lie about the state.
        *
        * A real <button>, so it is reachable by Tab and activates on Enter/Space for free, rather
        * than a <div> with an onClick that would need a key handler added and kept in sync. It is
        * rendered BEFORE the composer in DOM order but never focused programmatically, so
        * activating it with the mouse or by tabbing does not move focus out of the composer.
        */}
      {!pinned && (
        <button
          type="button"
          className="jump-latest"
          onClick={jumpToLatest}
          title="Scroll to the newest message and follow along again"
        >
          {/* The arrow is decorative: the label carries the meaning, so the glyph is hidden from
              assistive tech rather than read out as "downwards arrow". */}
          <span aria-hidden="true">↓</span> Jump to latest
        </button>
      )}
      </div>

      {/*
        THE COMPOSER LIVES HERE.

        It used to be a separate band below the transcript: its own top border, its own padding, its own width. A
        review called the horizontal and vertical separation the biggest problem — the conversation, the writing
        surface and the trace each occupied a different strip, so the workspace read as three panels stacked rather
        than one conversation.

        As the transcript's own bottom edge it is one region: the prose scrolls, the composer sits at the foot of it,
        and both share the lane's left edge and width without a second container re-deriving them. `autoFollow`
        joins it here too, because the control belongs with the scroller it governs rather than on a row of its own
        above the conversation.
      */}
      {/*
        THE COMPOSER IS THE TRANSCRIPT'S FOOT, AND HAS NO BAND OF ITS OWN.

        It used to be a strip with a top border and a `--panel` fill, which drew a hard rule across the column and
        made the composer read as a separate panel — the separation a review called the biggest problem in the
        layout, twice. `.transcript-footer` now fades the transcript into it instead of ruling it off, so the
        composer looks like it rests on the conversation while still occupying its own height.

        In the flow, not overlaid: the dock grows by 60–100px when a mode strip or a queue appears, so an overlay
        would need a reservation that is wrong in exactly the states where the reader is at the bottom, leaving the
        last message permanently behind the input.
      */}
      {footer !== undefined && (
        /*
          The follow control is handed INTO the footer rather than stacked above it.
          
          As a pill over the field it straddled the focus ring and shifted the gap to the text depending on focus
          (`img_40` vs `img_41`). It now lives in the composer's own chrome row, sharing the field's left edge — the
          reviewer's recommendation, and it fixes the overlap, the left-edge stagger and the "two pill systems" problem in
          one move.
        */
        <div className="transcript-footer">
          <div className="composer-dock">{footer}</div>
        </div>
      )}
      {/* The reading column closes here, AFTER the composer: the column is scroller + composer, and a close before
          the footer made the composer a THIRD flex child of the row — which put it in its own column on the right
          (`img_31.png`). */}
      </div>
    </div>
    </div>
  );
}

/**
 * One turn, memoized (issue #151).
 *
 * Without this, a delta in the LAST message re-rendered every turn above it — with streaming that is dozens of
 * times a second, over the whole conversation. `message` is replaced only for the message being written to, so
 * reference equality is the right comparison.
 *
 * ## Why the comparison is now written down, which it deliberately was not
 *
 * The note above used to say *"there is no custom `areEqual`: the props are the message and nothing else, and a
 * hand-written comparison is how memoization silently stops working"*. That was true when it was written and it
 * stopped being true when `planEntries` grew a second block list: the entry object is allocated FRESH on every
 * re-plan (`activity.ts`), and `Transcript.tsx` re-plans whenever the transcript object changes — during a run,
 * once per streaming record. So `{ entry }` was reference-unequal every time and `memo` never once short-circuited.
 *
 * That was invisible while a turn was a heading plus some text, and it is not invisible with an image in it: a child
 * that rebuilt its blob URL per render would revoke and recreate it dozens of times a second, and every
 * `loading="lazy"` decode in the conversation would be restarted. So the comparison is written down, and it compares
 * the things that actually change what is drawn: the message (for prose), and the two index lists (for which blocks
 * this entry owns).
 */
const Turn = memo(function Turn({
  entry,
  sessionId,
  previews,
  referenced,
}: {
  entry: Extract<PlannedEntry, { kind: "message" }>;
  /** Namespaces the blob-URL identity: message ids are minted per transcript, so `m0` exists in every session. */
  sessionId: string;
  previews?: ((path: string) => FileState) | undefined;
  /** Image paths THIS message names. Undefined when it names none, which is almost every message. */
  referenced?: readonly string[] | undefined;
}) {
  const { message } = entry;
  const label = message.role === "user" ? "You" : message.role === "assistant" ? "Assistant" : message.role;
  /*
   * ONLY the prose spans this entry owns.
   *
   * Thinking blocks are planned into an activity group above or below, so rendering "all the text of the
   * message" here would move prose that was recorded AFTER a thought above it. The indexes come from the
   * planner, which is the only place that ordering rule is written down.
   */
  const texts = messageTexts(message, entry.textIndexes);
  const images = messageImages(message, entry.imageIndexes);

  // The planner never emits an empty message entry; this keeps a heading above nothing impossible even if
  // a future caller builds one by hand.
  if (texts.length === 0 && images.length === 0) return null;

  return (
    // The ROLE is a class, so the two kinds of turn can be told apart by looking (issue #88). Before
    // this the only difference was the text of the label below — two small dim words — which does not
    // survive a glance down a long column.
    <article className={`turn measure turn-${message.role}`}>
      <div className="role">
        <span>{label}</span>
        {message.streaming && (
          <>
            <span className="live-dot" aria-hidden="true" />
            {/* The state word, not only the dot: colour and motion are never the sole signal. */}
            <span>responding…</span>
          </>
        )}
      </div>

      {/* Through MessageBody rather than Prose directly: prose still goes to the one sanitized
          insertion site, while a fenced code block becomes React elements and contributes no HTML
          to sanitize (issue #4). A message with no code takes the Prose path unchanged. */}
      {texts.map((text, index) => (
        <MessageBody
          key={`${entry.key}:${entry.textIndexes[index] ?? index}`}
          text={text}
          streaming={message.streaming && index === texts.length - 1}
        />
      ))}

      {/*
        Images, after the prose they accompany and in recorded order.

        The image's identity is built from the SESSION, the message and the block index — never from the entry, which
        is a fresh object on every re-plan. That is what lets the URL cache answer without work on a re-render.
      */}
      {images.map(({ index, block }) => (
        <TranscriptImage
          key={`${entry.key}:image:${index}`}
          block={block}
          identity={imageKey(sessionId, message.id, index)}
          role={message.role}
        />
      ))}

      {/*
        The images this message NAMES, previewed after the prose that names them.

        After rather than before, because the sentence is the point and the picture is the annotation: "what is wrong
        with this spacing?" followed by the spacing. `ReferencePreview` renders nothing while a file is unrequested, so
        a turn that mentions a path costs no layout until the bytes arrive.
      */}
      {referenced !== undefined &&
        previews !== undefined &&
        referenced.map((path) => (
          <ReferencePreview
            key={`${entry.key}:ref:${path}`}
            path={path}
            state={previews(path)}
            identity={`${sessionId}\u0000${message.id}\u0000ref\u0000${path}`}
          />
        ))}
    </article>
  );
}, sameTurn);

/**
 * The comparison this file used to argue against, now that the argument no longer holds.
 *
 * `entry.message` is the only thing whose CONTENT this component reads for prose, and it is reference-stable except
 * for the message being streamed into — so the common case is one cheap identity check. The two index arrays are
 * compared by length and element, because `planEntries` re-allocates them on every plan while their VALUES are
 * almost always identical; that is exactly the case a hand-written comparison exists for.
 *
 * `sessionId` is compared too, because a different session means a different namespace for the same message id.
 */
function sameTurn(previous: TurnProps, next: TurnProps): boolean {
  if (previous.sessionId !== next.sessionId) return false;
  if (previous.entry.message !== next.entry.message) return false;
  if (previous.previews !== next.previews) return false;
  /*
   * `referenced` is compared by REFERENCE, not by element.
   *
   * `referencedPaths` in `TranscriptView` is a `useMemo` over the transcript, so a message's array identity changes
   * only when the transcript does — which is exactly when this component should reconsider. Comparing elements would be
   * work done per turn per record to prove something the memo already guarantees.
   */
  if (previous.referenced !== next.referenced) return false;
  return (
    sameIndexes(previous.entry.textIndexes, next.entry.textIndexes) &&
    sameIndexes(previous.entry.imageIndexes, next.entry.imageIndexes)
  );
}

type TurnProps = {
  entry: Extract<PlannedEntry, { kind: "message" }>;
  sessionId: string;
  previews?: ((path: string) => FileState) | undefined;
  referenced?: readonly string[] | undefined;
};

function sameIndexes(a: readonly number[], b: readonly number[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
}
