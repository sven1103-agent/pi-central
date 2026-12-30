/**
 * A notice is an error or warning the reader can read, dismiss, and act on.
 *
 * ## Why this is an object rather than a string
 *
 * The reducer used to keep `errors: string[]`: no identity, no severity, no session, no
 * repetition count. That forced one in-flow strip showing only the newest string, so a second
 * error was invisible until the first was dismissed, and the strip pushed the page down every
 * time one arrived.
 *
 * A notice carries what the UI needs to present an event without parsing its prose again:
 *
 *   - `id` so dismissing removes exactly the one the reader pointed at;
 *   - `severity` so the surface can style and announce it honestly;
 *   - `sessionId` so a notice can name the session it belongs to (the wire already carries it);
 *   - `count` so a repeated refusal collapses instead of stacking identical toasts.
 *
 * The fields `code`, `operation` and `retryable` come from the structured `notice` wire event (v22).
 * A legacy `{ kind: "error" }` event still arrives from local connection or malformed-envelope
 * failures; it becomes a notice with no code, so the two paths share one presentation without
 * pretending the old event carried information it never had.
 */
import type { NoticeCode, NoticeSeverity as WireNoticeSeverity } from "@pi-central/protocol";

export type NoticeSeverity = WireNoticeSeverity;

/** Where a notice came from. Kept so a test and a surface can tell a wire event from a local refusal. */
export type NoticeSource = "orchestrator" | "local" | "connection";

export interface Notice {
  id: string;
  severity: NoticeSeverity;
  /** The full text, newlines included. Surfaces show the reason and count the detail lines. */
  message: string;
  source: NoticeSource;
  /** The session this notice is about, when it names one. */
  sessionId?: string | undefined;
  /** Closed cause from the wire, when the event carried one. Absent on legacy errors. */
  code?: NoticeCode | undefined;
  /** The control that produced the refusal, e.g. `start`, when the wire names it. */
  operation?: string | undefined;
  /** Whether asking again could succeed. Absent means the peer did not say. */
  retryable?: boolean | undefined;
  /** How many identical notices arrived since this one was shown. One means a single event. */
  count: number;
}

/** How many notices to retain. Enough to diagnose, few enough not to bury the window. */
export const MAX_NOTICES = 20;

/** What the reducer needs to mint a notice; the id is assigned from the state's sequence. */
export interface IncomingNotice {
  severity?: NoticeSeverity | undefined;
  message: string;
  source?: NoticeSource | undefined;
  sessionId?: string | undefined;
  code?: NoticeCode | undefined;
  operation?: string | undefined;
  retryable?: boolean | undefined;
}

/**
 * Add one notice, collapsing an identical repeat into the existing entry.
 *
 * Identical means the complete identity: severity, message, session, code, source, operation,
 * and retryability. A repeat moves the entry to the front (newest first) rather than duplicating
 * it, so the count is the evidence of repetition.
 */
export function addNotice(
  notices: readonly Notice[],
  incoming: IncomingNotice,
  nextId: () => string,
): Notice[] {
  const severity = incoming.severity ?? "error";
  const duplicate = notices.findIndex(
    (notice) =>
      notice.severity === severity &&
      notice.message === incoming.message &&
      notice.sessionId === incoming.sessionId &&
      notice.code === incoming.code &&
      notice.source === (incoming.source ?? "orchestrator") &&
      notice.operation === incoming.operation &&
      notice.retryable === incoming.retryable,
  );
  if (duplicate >= 0) {
    const existing = notices[duplicate]!;
    const bumped: Notice = { ...existing, count: existing.count + 1 };
    return [bumped, ...notices.slice(0, duplicate), ...notices.slice(duplicate + 1)].slice(0, MAX_NOTICES);
  }
  const notice: Notice = {
    id: nextId(),
    severity,
    message: incoming.message,
    source: incoming.source ?? "orchestrator",
    ...(incoming.sessionId === undefined ? {} : { sessionId: incoming.sessionId }),
    ...(incoming.code === undefined ? {} : { code: incoming.code }),
    ...(incoming.operation === undefined ? {} : { operation: incoming.operation }),
    ...(incoming.retryable === undefined ? {} : { retryable: incoming.retryable }),
    count: 1,
  };
  return [notice, ...notices].slice(0, MAX_NOTICES);
}

/**
 * Split the first line (the reason) from the rest (the detail).
 *
 * The rule the old error strip established and the toast keeps: the first line is what the
 * orchestrator writes as the cause; the remaining lines are diagnostic noise like provider
 * notices, and `role="alert"` reading all of them aloud is hostile.
 */
export function noticeReason(message: string): { reason: string; detailLines: number; detail: string } {
  const [reason = "", ...rest] = message.split("\n");
  return { reason, detailLines: rest.length, detail: rest.join("\n") };
}
