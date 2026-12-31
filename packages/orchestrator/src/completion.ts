/**
 * The single Pi-record completion adapter.
 *
 * This is the only production module that reads Pi's completion-related fields (`agent_settled`, `message_end`,
 * `stopReason`, `aborted`). The rest of the product consumes only the internal `SessionCompletion` contract, so a
 * future Pi version that changes how completion is signalled changes this module and nothing else.
 *
 * Completion is gated on `agent_settled`, never `agent_end` (C8): retries, compaction, steering and queued
 * follow-ups can all follow `agent_end`.
 */
import type { CompletionOutcome, PiRecord, SessionCompletion } from "@pi-central/protocol";

export interface CompletionTracker {
  /** Whether an `agent_start` opened a run whose `agent_settled` has not yet arrived. */
  runActive: boolean;
  /** The last assistant `message_end` seen since the current run started. */
  lastAssistant?: { stopReason?: string; text: string } | undefined;
}

export interface CompletionSession {
  id: string;
  name: string;
  cwd: string;
}

export interface CompletionOptions {
  now: () => number;
  newId: () => string;
}

/** The maximum excerpt size in UTF-8 bytes, including the ellipsis when truncated. */
const EXCERPT_MAX_BYTES = 200;

/** One UTF-8 ellipsis, three bytes. */
const ELLIPSIS_BYTES = 3;

/** A code point's UTF-8 byte length, without allocating an encoder per character. */
function utf8Bytes(codePoint: number): number {
  if (codePoint <= 0x7f) return 1;
  if (codePoint <= 0x7ff) return 2;
  if (codePoint <= 0xffff) return 3;
  return 4;
}

/**
 * Cut a string to at most `maxBytes` UTF-8 bytes, never splitting a code point.
 *
 * Iterates code points rather than UTF-16 code units so an astral character (an emoji, say) is never split into
 * half a surrogate pair.
 */
export function truncateUtf8(text: string, maxBytes: number): string {
  let bytes = 0;
  let out = "";
  for (const character of text) {
    const width = utf8Bytes(character.codePointAt(0) ?? 0);
    if (bytes + width > maxBytes) break;
    bytes += width;
    out += character;
  }
  return out;
}

/**
 * Extract the final-answer prose from an assistant message: only `text` content blocks (or a plain string), never
 * thinking or tool-call payloads.
 */
function assistantText(message: unknown): string {
  if (typeof message !== "object" || message === null) return "";
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block !== "object" || block === null) continue;
    const candidate = block as { type?: unknown; text?: unknown };
    if (candidate.type === "text" && typeof candidate.text === "string") parts.push(candidate.text);
  }
  return parts.join(" ");
}

/** Collapse whitespace to single spaces, trim, and bound to 200 UTF-8 bytes with an ellipsis when cut. */
export function buildExcerpt(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (Buffer.byteLength(collapsed, "utf8") <= EXCERPT_MAX_BYTES) return collapsed;
  const cut = truncateUtf8(collapsed, EXCERPT_MAX_BYTES - ELLIPSIS_BYTES);
  return `${cut}…`;
}

function outcomeFor(abortedRecord: boolean, stopReason: string | undefined, excerpt: string): CompletionOutcome {
  if (abortedRecord || stopReason === "aborted") return "aborted";
  if (stopReason === "stop" && excerpt !== "") return "completed";
  if (stopReason === "length" && excerpt !== "") return "truncated";
  return "failed";
}

/**
 * Observe one Pi record and decide whether a session-level run completed.
 *
 * Pure: time and identity are injected, and the input tracker is never mutated. Unknown record types and unknown
 * `stopReason` values never produce `completed`.
 */
export function observeCompletion(
  tracker: CompletionTracker,
  record: PiRecord,
  session: CompletionSession,
  options: CompletionOptions,
): { tracker: CompletionTracker; completion?: SessionCompletion } {
  switch (record.type) {
    case "agent_start":
      return { tracker: { runActive: true } };

    case "message_end": {
      const message = record.message;
      if (typeof message !== "object" || message === null) return { tracker };
      const role = (message as { role?: unknown }).role;
      if (role !== "assistant") return { tracker };
      const stopReason = (message as { stopReason?: unknown }).stopReason;
      return {
        tracker: {
          ...tracker,
          lastAssistant: {
            ...(typeof stopReason === "string" ? { stopReason } : {}),
            text: assistantText(message),
          },
        },
      };
    }

    case "agent_settled": {
      if (!tracker.runActive) return { tracker };
      const last = tracker.lastAssistant;
      const excerpt = buildExcerpt(last?.text ?? "");
      const outcome = outcomeFor(record.aborted === true, last?.stopReason, excerpt);
      const name = session.name.trim() === "" ? session.id : session.name;
      const completion: SessionCompletion = {
        completionId: options.newId(),
        sessionId: session.id,
        sessionName: name,
        cwd: session.cwd,
        outcome,
        excerpt,
        finishedAt: options.now(),
      };
      return { tracker: { runActive: false }, completion };
    }

    default:
      return { tracker };
  }
}
