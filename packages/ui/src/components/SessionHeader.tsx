/**
 * The session's two HUD sections, grouped by topic.
 *
 * - **Session**: identity and workspace. Model and reasoning live in the HUD's Live section, beside the live turn
 *   they affect, so this section keeps the standing facts that do not change with a run.
 * - **Status**: what is true now and what can be done — state, context, cost, lifecycle controls, warnings.
 *
 * Both render inside `SessionHud`: side by side in a wide HUD; the workspace row stays visible while lifecycle
 * controls fold into its Details drawer on narrow windows and in reading focus.
 */
import type { ContextComposition, LiveSession } from "@pi-central/protocol";
import { displayName, formatCost, headerLocation } from "../format.ts";
import { stateLabel } from "../store.ts";
import { InlineRename } from "./InlineRename.tsx";
import { ContextMeter, ContextTiles } from "./ContextMeter.tsx";
import { SessionControlBar, type SessionControlCaps } from "./SessionControlBar.tsx";
import { SessionControlMenu } from "./SessionControlMenu.tsx";

export function SessionUmbrella({
  session,
  home,
  onRename,
}: {
  session: LiveSession;
  home: string | undefined;
  onRename: (name: string) => void;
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
          </div>
        )}
      </div>
    </section>
  );
}

/** The centered session name on top of the HUD; double-click still renames it in place. */
export function SessionTitle({
  session,
  onRename,
}: {
  session: LiveSession;
  onRename: (name: string) => void;
}) {
  return (
    <h2 className="hud-session-title">
      <InlineRename
        value={displayName(session)}
        label="Session name"
        className="session-name"
        onCommit={onRename}
      />
      {session.scratch && <span className="chip chip-scratch">scratch</span>}
    </h2>
  );
}

/** The workspace path, centered under the title in every form, with its quick actions beside it. */
export function SessionWorkspace({
  session,
  home,
  onCopyWorkspace,
  workspaceCopy,
  onRevealWorkspace,
}: {
  session: LiveSession;
  home: string | undefined;
  onCopyWorkspace?: (() => void) | undefined;
  workspaceCopy?: "idle" | "copied" | "failed" | undefined;
  onRevealWorkspace?: (() => void) | undefined;
}) {
  if (session.scratch !== false || session.cwd === undefined) return null;
  return (
    <div className="where-row">
      <span className="where" title={session.cwd}>
        {headerLocation(session, home)}
      </span>
      {onCopyWorkspace !== undefined && (
        <>
          <button
            type="button"
            className="copy where-action"
            onClick={onCopyWorkspace}
            title={`Copy workspace path ${session.cwd}`}
            aria-label={`Copy workspace path ${session.cwd}`}
          >
            {workspaceCopy === "copied" ? "Copied" : workspaceCopy === "failed" ? "Copy failed" : "Copy path"}
          </button>
          <span className="visually-hidden" role="status" aria-live="polite">
            {workspaceCopy === "copied"
              ? "Workspace path copied"
              : workspaceCopy === "failed"
                ? "Could not copy workspace path"
                : ""}
          </span>
        </>
      )}
      {onRevealWorkspace !== undefined && (
        <button
          type="button"
          className="btn btn-quiet where-action"
          onClick={onRevealWorkspace}
          title={`Show ${session.cwd} in the file manager`}
          aria-label="Show the working directory in the file manager"
        >
          Show in file manager
        </button>
      )}
    </div>
  );
}

/**
 * The dedicated third HUD row: context usage only, as the deterministic tile gauge with no `ctx N%` text.
 *
 * Exact values (percentage, tokens/window and the estimated composition) live in the hover/focus card and in
 * the meter's accessible value; cost is a lookup and lives in the Session panel instead of the HUD.
 */
export function SessionMetrics({
  session,
  composition,
  compositionError,
  onRequestComposition,
}: {
  session: LiveSession;
  composition?: ContextComposition | undefined;
  compositionError?: string | undefined;
  onRequestComposition?: (() => void) | undefined;
}) {
  return (
    <ContextTiles
      percent={session.contextPercent}
      tokens={session.contextTokens}
      contextWindow={session.contextWindow}
      composition={composition}
      compositionError={compositionError}
      onRequestComposition={onRequestComposition}
      showLabel={false}
    />
  );
}

/**
 * The small status chips that stay beside the live turn in row two: queued work and the states that add
 * information beyond the live sentence (`needs you`, `failed`, `stopped`, `starting`). No cost or context
 * telemetry here — the context gauge has its own row, and cost lives in the Session panel.
 */
export function SessionBadges({ session }: { session: LiveSession }) {
  const showState = session.state !== "idle" && session.state !== "streaming";
  if (session.pending <= 0 && !showState) return null;
  return (
    <div className="header-stats hud-metrics">
      {session.pending > 0 && <span className="chip chip-pending">+{session.pending} queued</span>}
      {showState && <span className={`chip chip-${session.state}`}>{stateLabel(session)}</span>}
    </div>
  );
}

/** The session controls wheel: opens the icon-and-label menu of every action available for this session. */
export function SessionActions({
  session,
  controls,
  onNewInDirectory,
}: {
  session: LiveSession;
  controls?: SessionControlCaps | undefined;
  onNewInDirectory?: ((cwd: string) => void) | undefined;
}) {
  return <SessionControlMenu session={session} {...(controls ?? {})} onNewInDirectory={onNewInDirectory} />;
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
  /*
   * Context and resource actions live once, in the composer's helm row. The status card keeps lifecycle actions
   * (`Stop`, `Resume`, `Retry`, `Forget`, `Delete`) so the instrument does not repeat the controls beside the field.
   */
  const cardControls = controls === undefined ? undefined : { ...controls, onCompact: undefined };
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
        <SessionControlBar session={session} {...(cardControls ?? {})} />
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
