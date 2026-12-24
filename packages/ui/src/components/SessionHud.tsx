/**
 * The session HUD: the wide instrument strip above the transcript, carrying everything that used to sit in the
 * margin companions as well as the live turn.
 *
 * The centered top row identifies the session — name, scratch chip, and the editable title — with the workspace path
 * beneath it. The live row holds the live action on the left, meaningful status chips in the center and the
 * model/reasoning trigger on the right. A dedicated third row carries only the context-usage gauge; lifecycle
 * controls sit at the top-right corner and warnings along the bottom.
 *
 * On a narrow container (and in reading focus) the same DOM folds to a dense form: session title centered with a
 * Details button, the workspace remains under the title, and lifecycle controls are revealed downward when Details is
 * pressed. The disclosure is not modal: it expands in the layout, Escape closes it and returns focus
 * to the button, and nothing is removed from the keyboard order while closed.
 */
import { useId, useRef, useState, type KeyboardEvent } from "react";
import { Canopy } from "./Canopy.tsx";
import type { LiveTurnState } from "../live-turn.ts";
import type { ToolExecution } from "../transcript.ts";

export function SessionHud({
  liveTurn,
  lastTurn,
  toolCalls = [],
  onOpenTool,
  onOpenTrace,
  stateWord = "idle",
  controls,
  sessionLabel,
  title,
  workspace,
  metrics,
  context,
  actions,
  warnings = [],
}: {
  liveTurn: LiveTurnState | undefined;
  /** The previous run's stats, shown when the idle HUD is expanded. */
  lastTurn?: LiveTurnState | undefined;
  toolCalls?: readonly ToolExecution[];
  onOpenTool?: ((toolCallId: string) => void) | undefined;
  onOpenTrace?: (() => void) | undefined;
  stateWord?: string;
  controls?: React.ReactNode;
  sessionLabel: string;
  /** Centered session title (editable name + scratch chip). */
  title?: React.ReactNode;
  /** Workspace path and sibling action; centered under the title in every form. */
  workspace?: React.ReactNode;
  /** Small status chips beside the live turn in row two (queued work and meaningful states). */
  metrics?: React.ReactNode;
  /** The dedicated third row: context usage only. */
  context?: React.ReactNode;
  /** Lifecycle actions pinned to the top-right on wide screens and revealed in the narrow drawer. */
  actions?: React.ReactNode;
  warnings?: readonly string[];
}) {
  const [open, setOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const baseId = useId();
  const workspaceId = `${baseId}-workspace`;
  const actionsId = `${baseId}-actions`;
  const active = liveTurn !== undefined || stateWord === "working";

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || !open) return;
    event.stopPropagation();
    setOpen(false);
    toggleRef.current?.focus();
  };

  return (
    <section
      className={`hud${open ? " is-open" : ""}${active ? " is-active" : ""}`}
      aria-label={`Session HUD for ${sessionLabel}`}
      onKeyDown={onKeyDown}
    >
      {active && <span className="hud-progress" aria-hidden="true" />}
      <div className="hud-head">
        <div className="hud-title">{title}</div>
        <div className="hud-head-tools">
          <div id={actionsId} className="hud-actions">
            {actions}
          </div>
          <button
            ref={toggleRef}
            type="button"
            className="hud-toggle"
            aria-expanded={open}
            aria-controls={actionsId}
            aria-label={open ? "Hide session controls" : "Show session controls"}
            title={open ? "Collapse session controls" : "Show session controls"}
            onClick={() => setOpen((was) => !was)}
          >
            <span className="hud-toggle-text">{open ? "Less" : "Details"}</span>
            <svg
              className="hud-toggle-chevron"
              viewBox="0 0 12 12"
              width={10}
              height={10}
              aria-hidden="true"
              focusable="false"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.4}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M2.5 4.5 6 8l3.5-3.5" />
            </svg>
          </button>
        </div>
      </div>

      <div id={workspaceId} className="hud-workspace">
        {workspace}
      </div>

      <div className="hud-main">
        <Canopy
          liveTurn={liveTurn}
          lastTurn={lastTurn}
          toolCalls={toolCalls}
          onOpenTool={onOpenTool}
          onOpenTrace={onOpenTrace}
          stateWord={stateWord}
          controls={controls}
          metrics={metrics}
          sessionLabel={sessionLabel}
        />
      </div>

      {context !== undefined && <div className="hud-context-row">{context}</div>}

      {warnings.length > 0 && (
        <div className="warnings hud-warnings" role="note">
          {warnings.map((warning, index) => (
            <span key={index}>⚠ {warning}</span>
          ))}
        </div>
      )}
    </section>
  );
}
