/**
 * The session's two companion cards, grouped by topic.
 *
 * - **Session** (leading): the standing choices — name, workspace, model and thinking.
 * - **Status** (trailing): what is true now and what can be done — state, context, cost, controls, warnings.
 *
 * The transcript places each card in the horizontal margin beside the centred reading lane on wide windows and as an
 * edge tab on narrow ones. Neither card ever stacks above the scroller, so the conversation keeps its height.
 */
import type { LiveSession } from "@pi-central/protocol";
import { displayName, formatCost, headerLocation } from "../format.ts";
import { stateLabel } from "../store.ts";
import { InlineRename } from "./InlineRename.tsx";
import { ModelPicker } from "./ModelPicker.tsx";
import { ThinkingPicker } from "./ThinkingPicker.tsx";
import { ContextMeter } from "./ContextMeter.tsx";
import { SessionControlBar, type SessionControlCaps } from "./SessionControlBar.tsx";

export interface SessionChoicesProps {
  session: LiveSession;
  models: Parameters<typeof ModelPicker>[0]["models"];
  modelError: string | undefined;
  onRequestModels: () => void;
  onSelectModel: (provider: string, modelId: string) => void;
  scope: Parameters<typeof ModelPicker>[0]["scope"];
  onManageModels: Parameters<typeof ModelPicker>[0]["onManageModels"];
  thinking: { levels: string[] | undefined; error: string | undefined };
  onRequestThinkingLevels: () => void;
  onSelectThinkingLevel: (level: string) => void;
}

/**
 * The session's standing model and thinking controls.
 *
 * Shared by the Session companion and the first-prompt composer so the first screen and the HUD cannot
 * drift apart. The first-prompt surface mounts only one of them at a time: while the composer is centered
 * it owns the choices, and when the first transcript turn arrives the companion takes them over.
 */
export function SessionChoices({
  session,
  models,
  modelError,
  onRequestModels,
  onSelectModel,
  scope,
  onManageModels,
  thinking,
  onRequestThinkingLevels,
  onSelectThinkingLevel,
}: SessionChoicesProps) {
  return (
    <div className="picker picker-grid">
      <ModelPicker
        session={session}
        models={models}
        error={modelError}
        onRequest={onRequestModels}
        onSelect={onSelectModel}
        scope={scope}
        onManageModels={onManageModels}
        thinking={
          <ThinkingPicker
            session={session}
            levels={thinking.levels}
            error={thinking.error}
            onRequest={onRequestThinkingLevels}
            onSelect={onSelectThinkingLevel}
          />
        }
      />
    </div>
  );
}

export function SessionUmbrella({
  session,
  home,
  models,
  modelError,
  onRequestModels,
  onSelectModel,
  scope,
  onManageModels,
  thinking,
  onRequestThinkingLevels,
  onSelectThinkingLevel,
  onRename,
  onNewInDirectory,
  showChoices = true,
}: {
  session: LiveSession;
  home: string | undefined;
  models: Parameters<typeof ModelPicker>[0]["models"];
  modelError: string | undefined;
  onRequestModels: () => void;
  onSelectModel: (provider: string, modelId: string) => void;
  scope: Parameters<typeof ModelPicker>[0]["scope"];
  onManageModels: Parameters<typeof ModelPicker>[0]["onManageModels"];
  thinking: { levels: string[] | undefined; error: string | undefined };
  onRequestThinkingLevels: () => void;
  onSelectThinkingLevel: (level: string) => void;
  onRename: (name: string) => void;
  onNewInDirectory?: ((cwd: string) => void) | undefined;
  /**
   * Whether the model and thinking pickers belong in this card.
   *
   * The centered first-prompt composer owns them until the first turn arrives; showing a second pair in the
   * margin would mount two controls and two sets of requests for the same session.
   */
  showChoices?: boolean | undefined;
}) {
  return (
    <section className="session-header session-umbrella">
      <h3 className="companion-heading">Session</h3>
      <div className="title">
        <h2>
          <InlineRename
            value={displayName(session)}
            label="Session name"
            className="session-name"
            onCommit={onRename}
          />
          {session.scratch && <span className="chip chip-scratch">scratch</span>}
        </h2>
        {session.scratch === false && session.cwd !== undefined && (
          <div className="where-row">
            <span className="where" title={session.cwd}>
              {headerLocation(session, home)}
            </span>
            {onNewInDirectory !== undefined && (
              <button
                type="button"
                className="btn btn-quiet new-in-dir"
                title={`Start a new session in ${session.cwd}`}
                aria-label={`New session in ${session.cwd}`}
                onClick={() => onNewInDirectory(session.cwd)}
              >
                New session here
              </button>
            )}
          </div>
        )}
      </div>

      {showChoices && (
        <div className="header-lower">
          <SessionChoices
            session={session}
            models={models}
            modelError={modelError}
            onRequestModels={onRequestModels}
            onSelectModel={onSelectModel}
            scope={scope}
            onManageModels={onManageModels}
            thinking={thinking}
            onRequestThinkingLevels={onRequestThinkingLevels}
            onSelectThinkingLevel={onSelectThinkingLevel}
          />
        </div>
      )}
    </section>
  );
}

export function SessionStatus({
  session,
  controls,
  busy,
  warnings = [],
}: {
  session: LiveSession;
  controls?: SessionControlCaps | undefined;
  busy?: boolean;
  warnings?: readonly string[];
}) {
  return (
    <section className="session-header session-status">
      <div className="run-track">{busy && <div className="run-bar" style={{ width: "100%" }} />}</div>
      <h3 className="companion-heading">Status</h3>
      <div className="status-line">
        <span className={`chip chip-${session.state}`}>{stateLabel(session)}</span>
        {session.pending > 0 && <span className="chip chip-pending">+{session.pending} queued</span>}
      </div>
      <div className="header-stats">
        <ContextMeter percent={session.contextPercent} />
        <span className="header-cost mono" title="Total cost reported for this session">
          {formatCost(session.cost)}
        </span>
        <SessionControlBar session={session} {...(controls ?? {})} />
      </div>
      {warnings.length > 0 && (
        <div className="warnings" role="note">
          {warnings.map((warning, index) => (
            <span key={index}>⚠ {warning}</span>
          ))}
        </div>
      )}
    </section>
  );
}
