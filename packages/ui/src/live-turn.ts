/**
 * The live turn view: ReAct loop step, phase and start time. User prompts only gate whether a card exists.
 *
 * Pure projection over the transcript so the renderer cannot invent a phase the recorded events did not
 * establish. The reducer keeps `liveRun`; this module only picks the visible facts.
 */
import type { LivePhase, ToolExecution, Transcript } from "./transcript.ts";

export interface LiveTurnState {
  /** The ReAct loop iteration within the current run. */
  step: number;
  phase: LivePhase;
  /** Arrival time of the run's first event; absent for a mid-run snapshot with no live events. */
  startedAt?: number;
  /** Set once the run has settled, so the HUD can show its final duration without a timer. */
  endedAt?: number;
}

export function userTurnNumber(transcript: Transcript): number {
  let count = 0;
  for (const message of transcript.messages) {
    if (message.role !== "user") continue;
    const visible = message.blocks.some((block) =>
      block.kind === "text" ? block.text.trim().length > 0 : block.kind === "image",
    );
    if (visible || message.streaming) count += 1;
  }
  return count;
}

export function liveTurnState(transcript: Transcript, busy: boolean): LiveTurnState | undefined {
  if (!busy) return undefined;
  if (userTurnNumber(transcript) === 0) return undefined;
  const running = transcript.tools.some((tool) => tool.running);
  const phase: LivePhase = running ? "acting" : (transcript.liveRun?.phase ?? "reasoning");
  const startedAt = transcript.liveRun?.startedAt;
  return {
    step: Math.max(1, transcript.liveRun?.step ?? 1),
    phase,
    ...(startedAt !== undefined ? { startedAt } : {}),
  };
}

export function lastTurnState(transcript: Transcript): LiveTurnState | undefined {
  const run = transcript.lastRun;
  if (run === undefined) return undefined;
  return {
    step: run.step,
    phase: run.phase,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
  };
}

export type LiveTurnStatusTone = "thinking" | "working" | "failed" | "warning" | "done";

export interface LiveTurnStatus {
  label: string;
  tone: LiveTurnStatusTone;
}

/**
 * One honest status sentence for both densities. Observing is deliberately not a user-facing phase:
 * after a tool finishes, the card says Working until the next reasoning token arrives.
 *
 * The sentence names a failure but does not link to it: the turn's own failure notice already carries the
 * Trace action, it sits directly above the card, and it outlives the run. Two links to one call, 40px
 * apart, is an affordance the reader has to disambiguate rather than use.
 */
export function liveTurnStatus(
  phase: LivePhase,
  toolCalls: readonly ToolExecution[],
  step: number,
): LiveTurnStatus {
  const currentCalls = toolCalls.filter((tool) => tool.step === step);
  const failed = currentCalls.filter((tool) => tool.isError);
  if (failed.length > 0) {
    return { label: failed.length === 1 ? "Tool failed" : `${failed.length} tools failed`, tone: "failed" };
  }
  const missing = currentCalls.filter((tool) => tool.unfinished === true);
  if (missing.length > 0) {
    return {
      label: missing.length === 1 ? "Tool result missing" : `${missing.length} tool results missing`,
      tone: "warning",
    };
  }

  // A running call is the useful action signal, including when a step boundary arrived just before it.
  const running = toolCalls.filter((tool) => tool.running);
  if (running.length === 1) {
    return { label: `Running ${running[0]?.toolName || "tool"}`, tone: "working" };
  }
  if (running.length > 1) return { label: `${running.length} tools running`, tone: "working" };
  if (phase === "reasoning") return { label: "Thinking", tone: "thinking" };
  return { label: "Working", tone: "working" };
}
