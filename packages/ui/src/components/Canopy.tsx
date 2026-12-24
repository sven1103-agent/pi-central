/**
 * The live section of the session HUD: the live turn at a glance, and the steering control that belongs beside it.
 *
 * It sits above the transcript scroller inside the HUD, wider than the reading lane, so it stays visible while the
 * reader scrolls back through the conversation. The live turn card lives here now instead of at the transcript's
 * tail: one surface answers "what is happening right now", and it does not move as messages arrive.
 *
 * When no run is in flight it states the session's own state quietly. The model/reasoning trigger is the right-hand
 * control; the Session section keeps identity and workspace, so the same choices do not appear twice.
 */
import { LiveTurnCard, LiveTurnPlaceholder } from "./LiveTurn.tsx";
import type { LiveTurnState } from "../live-turn.ts";
import type { ToolExecution } from "../transcript.ts";

export function Canopy({
  liveTurn,
  lastTurn,
  toolCalls = [],
  onOpenTool,
  onOpenTrace,
  stateWord = "idle",
  controls,
  metrics,
  sessionLabel,
}: {
  liveTurn: LiveTurnState | undefined;
  /** The most recently finished run, shown in the expanded HUD until the next run starts. */
  lastTurn?: LiveTurnState | undefined;
  toolCalls?: readonly ToolExecution[];
  onOpenTool?: ((toolCallId: string) => void) | undefined;
  onOpenTrace?: (() => void) | undefined;
  /** The session's state in the app's words when no run is in flight — `idle`, `failed`, `stopped`, … */
  stateWord?: string;
  /** The model/reasoning trigger and its popover. Absent in embeddings with no controls. */
  controls?: React.ReactNode;
  /** Context, cost, queued work and any non-redundant state chip, placed between the live action and the trigger. */
  metrics?: React.ReactNode;
  sessionLabel: string;
}) {
  const live = liveTurn !== undefined;
  return (
    <section
      className={`canopy${live ? " is-live" : ""}`}
      aria-label={`Session flight strip for ${sessionLabel}`}
    >
      {live ? (
        <LiveTurnCard
          {...liveTurn}
          toolCalls={toolCalls}
          onOpenTool={onOpenTool}
          onOpenTrace={onOpenTrace}
        />
      ) : lastTurn !== undefined ? (
        <LiveTurnCard
          {...lastTurn}
          toolCalls={toolCalls}
          onOpenTool={onOpenTool}
          onOpenTrace={onOpenTrace}
        />
      ) : (
        <LiveTurnPlaceholder stateWord={stateWord} />
      )}
      {metrics !== undefined && <div className="canopy-metrics">{metrics}</div>}
      {controls !== undefined && <div className="canopy-controls">{controls}</div>}
    </section>
  );
}
