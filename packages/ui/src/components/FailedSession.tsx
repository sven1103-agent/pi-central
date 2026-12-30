/**
 * A session whose process failed, shown where the conversation would be.
 *
 * The empty transcript used to say "No messages yet." while the composer sat disabled saying "Retry it
 * from the rail." — a dead surface that pointed at a control elsewhere and said nothing about what
 * happened. The recovery surface states the failure and offers the actions in the same order as
 * `StoppedSession`: Retry first (continuing the work), then Forget and Delete transcript.
 *
 * Only the FIRST line of the error appears here, with a count of the rest: the full stderr stays in the
 * Session panel, the rule the composer's own comment records ("the error is everywhere" was reported when
 * one multi-line failure was printed in four places). A prompt submitted from the no-session landing that
 * has not been sent yet is named, because a Retry sends it once the session starts.
 */
import type { LiveSession } from "@pi-central/protocol";
import type { SessionControlCaps } from "./SessionControlBar.tsx";

export function FailedSession({
  session,
  hasConversation,
  parkedPrompt,
  controls,
}: {
  session: LiveSession;
  /** Whether the session already has a transcript to read, which changes the title from "failed to start". */
  hasConversation: boolean;
  /** The first prompt typed on the landing, still waiting for this session to start. */
  parkedPrompt?: string | undefined;
  controls?: SessionControlCaps | undefined;
}) {
  const [reason, ...detail] = (session.error ?? "The session process stopped without reporting why.").split("\n");
  const retryAvailable = controls?.retryAvailable !== false;
  return (
    <section className="failed-session" aria-label="Session failure">
      <h2 className="failed-title">{hasConversation ? "This session failed." : "This session failed to start."}</h2>
      <p className="failed-reason" role="alert">
        {reason}
        {detail.length > 0 && (
          <span className="failed-more">
            {" "}
            (+{detail.length} more line{detail.length === 1 ? "" : "s"} — see the Session panel)
          </span>
        )}
      </p>
      {parkedPrompt !== undefined && (
        <p className="failed-parked">
          Your prompt is saved and will be sent once this session starts:{" "}
          <span className="failed-parked-text">{parkedPrompt}</span>
        </p>
      )}
      <div className="failed-actions">
        {controls?.onRetry !== undefined && (
          <button
            type="button"
            className="btn failed-retry"
            disabled={!retryAvailable}
            title={
              retryAvailable
                ? "Try this session again in the same directory"
                : "Restart the orchestrator to retry: it speaks an older protocol"
            }
            onClick={controls.onRetry}
          >
            Retry
          </button>
        )}
        {controls?.onForget !== undefined && (
          <button
            type="button"
            className="btn"
            title="Remove from the rail. The session file is not deleted."
            onClick={controls.onForget}
          >
            Forget
          </button>
        )}
        {controls?.onDelete !== undefined && (
          <button
            type="button"
            className="btn btn-danger"
            title={session.scratch
              ? "Delete this scratch session from disk: transcript, subagent records and its scratch workspace. This cannot be undone."
              : "Delete this session's transcript and subagent records from disk. The project directory is not touched. This cannot be undone."}
            onClick={controls.onDelete}
          >
            Delete session
          </button>
        )}
      </div>
    </section>
  );
}
