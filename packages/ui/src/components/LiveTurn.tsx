/**
 * The live turn card shown while the agent is working on the current exchange.
 *
 * One card, one row: the step index and timer in a left gutter, then a status mark, one honest sentence, and two
 * controls — the Trace mark that opens the panel at this turn's work, and a warning badge when a call in this turn
 * failed. Routine tool detail is never rendered here.
 *
 * ## Why there is no tool list in the card, and no inline tool rows anywhere
 *
 * A tool call can take milliseconds. Any surface that appears with a call and disappears with its result flashes,
 * and the flash is worse than the information: it moves everything above it, it cannot be read, and it teaches the
 * reader to ignore that part of the screen. The Trace panel is the place for detail, and it is a deliberate visit.
 *
 * ## Why the card never changes height
 *
 * The card sits at the tail of a tail-pinned transcript. A height change moves the scroller's maximum scroll by the
 * same amount, so the whole card slides up out from under the pointer that just clicked it — measured at 22px of
 * glide over seven frames when an inline list used to open. So: no expanding section, the status sentence is clamped
 * to one line with ellipsis, and the warning badge is present only while failures exist rather than being revealed.
 *
 * ## The marks
 *
 * The trace mark is the app's own (`mode-trace` in `NavIcons.tsx`), so the control in the card and the bar item that
 * opens the same region are the same picture. The thinking mark is the brain, and it is the one animation here: a slow
 * opacity breathe, in the accent colour, only while the agent is actually reasoning. Nothing else pulses, and reduced
 * motion turns the breathe off.
 */
import { useEffect, useState } from "react";
import { formatDuration } from "../format.ts";
import { liveTurnStatus } from "../live-turn.ts";
import type { LivePhase, ToolExecution } from "../transcript.ts";
import type { LiveTurnState } from "../live-turn.ts";
import { NavIcon } from "./NavIcons.tsx";

/**
 * The thinking brain.
 *
 * Two hemispheres with a central fold, drawn in the same 16-unit box and 1.3 stroke as the bar marks. The breathing
 * is a class rather than an inline animation so the stylesheet owns the timing and reduced motion can silence it.
 */
function BrainIcon({ breathing }: { breathing: boolean }) {
  return (
    <svg
      className={breathing ? "live-turn-brain is-breathing" : "live-turn-brain"}
      viewBox="0 0 16 16"
      width={20}
      height={20}
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M8 3.1a2.15 2.15 0 0 0-3.7 1.4A2 2 0 0 0 3 8.1a2.1 2.1 0 0 0 .9 2.7A2.1 2.1 0 0 0 8 12.9" />
      <path d="M8 3.1a2.15 2.15 0 0 1 3.7 1.4A2 2 0 0 1 13 8.1a2.1 2.1 0 0 1-.9 2.7A2.1 2.1 0 0 1 8 12.9" />
      <path d="M8 3.1v9.8M5.4 6.2h1.5M5.6 9h1.5M9.1 6.2h1.5M8.9 9h1.5" />
    </svg>
  );
}

/** The working cog. Static: only thinking animates. */
function WorkIcon() {
  return (
    <svg
      className="live-turn-cog"
      viewBox="0 0 16 16"
      width={20}
      height={20}
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="8" cy="8" r="2.2" />
      <path d="M8 1.9v1.6M8 12.5v1.6M1.9 8h1.6M12.5 8h1.6M3.7 3.7l1.1 1.1M11.2 11.2l1.1 1.1M12.3 3.7l-1.1 1.1M4.8 11.2l-1.1 1.1" />
    </svg>
  );
}

function ClockIcon() {
  return (
    <svg
      className="live-turn-clock-icon"
      viewBox="0 0 16 16"
      width={13}
      height={13}
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 4.8V8l2.2 1.4" />
    </svg>
  );
}

/**
 * The warning badge: one triangle, one number.
 *
 * The number is the count of failed calls in this turn, not in this step, because the reader's question is "is
 * anything wrong with this turn" and a per-step count would change as the loop advanced — a number that updates on
 * its own is a number that flashes.
 */
function WarningBadge({ count, label }: { count: number; label: string }) {
  return (
    <span className="live-turn-warn" title={label}>
      <svg
        viewBox="0 0 16 16"
        width={16}
        height={16}
        aria-hidden="true"
        focusable="false"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.4}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M8 2.2 14 13H2Z" />
        <path d="M8 6v3.2" />
      </svg>
      <span className="live-turn-warn-count mono">{count}</span>
      <span className="visually-hidden">{label}</span>
    </span>
  );
}

/**
 * The same row geometry as the Live turn card, with placeholder fields for step, clock, status and trace. Keeping the
 * structure on screen while there is no active run stops the HUD from flashing between idle and activity: the fields
 * stay where they are and simply fill in when the run starts.
 */
export function LiveTurnPlaceholder({ stateWord = "idle" }: { stateWord?: string }) {
  return (
    <section className="live-turn is-idle" aria-label={`No active run — ${stateWord}`}>
      <div className="live-turn-index">
        <span className="live-turn-index-number" aria-hidden="true">—</span>
        <span className="live-turn-index-label">Step</span>
        <span className="live-turn-clock" aria-hidden="true">
          <ClockIcon />
          <span className="live-turn-time mono">—</span>
        </span>
      </div>
      <div className="live-turn-body">
        <div className="live-turn-status">
          <span className="live-turn-status-icon is-placeholder" aria-hidden="true">
            <span className="live-turn-idle-dot" />
          </span>
          <span className="live-turn-status-text">{stateWord}</span>
          <span className="live-turn-trace-placeholder" aria-hidden="true">
            <NavIcon name="mode-trace" />
          </span>
        </div>
      </div>
    </section>
  );
}

export function LiveTurnCard({
  step,
  phase,
  startedAt,
  endedAt,
  toolCalls = [],
  onOpenTool,
  onOpenTrace,
}: LiveTurnState & {
  /** Executed calls, each carrying the loop step that started it. */
  toolCalls?: readonly ToolExecution[];
  /** Open the whole trace, without selecting a call. */
  onOpenTrace?: (() => void) | undefined;
  /**
   * Open one call in the Trace panel.
   *
   * Kept for the warning badge: with failures present, opening the panel AT the first failed call is what the reader
   * means by clicking the warning. Without it the badge is still informative and the trace mark still works.
   */
  onOpenTool?: ((toolCallId: string) => void) | undefined;
}) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (startedAt === undefined || endedAt !== undefined) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [startedAt, endedAt]);

  const completed = endedAt !== undefined;
  const elapsed = startedAt === undefined ? undefined : formatDuration((completed ? endedAt : now) - startedAt);

  /*
   * Failures and unfinished calls are counted across the WHOLE turn, not just this step.
   *
   * `step` is the current loop iteration, so a failure from two steps ago would vanish from the badge the moment the
   * loop advanced — which is precisely the "it flashed and then I could not find it" experience the Trace icon exists
   * to replace. The set of failures only ever grows within a turn, so the badge is stable once shown.
   */
  const failedCalls = toolCalls.filter((tool) => tool.isError || tool.unfinished === true);
  const liveStatus = liveTurnStatus(phase, toolCalls, step);
  const status = completed && liveStatus.tone !== "failed" && liveStatus.tone !== "warning"
    ? { label: "Done", tone: "done" as const }
    : liveStatus;
  const failedCount = failedCalls.length;
  const firstFailure = failedCalls[0]?.toolCallId;
  const thinking = status.tone === "thinking";
  const warning = failedCount > 0;
  const warningLabel =
    failedCount === 1
      ? "1 tool call in this turn failed"
      : `${failedCount} tool calls in this turn failed`;

  const openTrace = () => {
    if (warning && firstFailure !== undefined && onOpenTool !== undefined) onOpenTool(firstFailure);
    else onOpenTrace?.();
  };

  return (
    <section
      className={`live-turn is-${status.tone}${warning ? " has-warning" : ""}`}
      aria-label={`Step ${step}`}
    >
      <div className="live-turn-index">
        <span className="live-turn-index-number">{step}</span>
        <span className="live-turn-index-label">Step</span>
        <span className="live-turn-clock">
          <ClockIcon />
          <span
            className="live-turn-time mono"
            title="Elapsed time for this run"
            aria-label={elapsed === undefined ? "Elapsed time unavailable" : `Elapsed ${elapsed}`}
          >
            {elapsed ?? "—"}
          </span>
        </span>
      </div>
      <div className="live-turn-body">
        <div className="live-turn-status">
          <span className={`live-turn-status-icon is-${status.tone}`}>
            {thinking ? <BrainIcon breathing /> : <WorkIcon />}
          </span>
          <span className="live-turn-status-text">{status.label}</span>
          <button
            type="button"
            className="live-turn-trace"
            aria-label="Open the trace for this turn"
            title="Open the trace for this turn"
            onClick={openTrace}
          >
            <NavIcon name="mode-trace" />
          </button>
          {warning && <WarningBadge count={failedCount} label={warningLabel} />}
        </div>
      </div>
      {/*
        One live region for the sentence, not for the badge.

        The status text changes a handful of times per turn and is worth announcing; the failure count would announce
        itself again every time the loop advanced, so the badge is deliberately outside it.
      */}
      <span className="visually-hidden" role="status" aria-live="polite">
        {`Step ${step}: ${status.label}`}
      </span>
    </section>
  );
}
