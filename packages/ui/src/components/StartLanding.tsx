/**
 * The no-session landing: the same first-prompt surface a fresh scratch session opens on.
 *
 * It used to be an explanation with two buttons, which meant a reader landing here (after forgetting a
 * session, or on a reload whose automatic start was already claimed) had to press **New session** before
 * they could type. Submitting the field here starts that scratch session for them and parks the prompt
 * until the new session is idle, so typing and pressing Enter is the whole gesture either way.
 */
import { Composer, type QueueBehavior } from "./Composer.tsx";
import type { Attachment } from "../attachments.ts";
import type { UiState } from "../store.ts";

const noRestored: string[] = [];
const noRestoredDone = () => {};

export function StartLanding({
  state,
  draft,
  onDraftChange,
  attachments,
  onAttach,
  onRemoveAttachment,
  attachNotice,
  onStartSession,
  onChooseDirectory,
  onSend,
  onClearQueueAndStop,
}: {
  state: UiState;
  draft: string;
  onDraftChange: (draft: string) => void;
  attachments: readonly Attachment[];
  onAttach: (files: readonly File[]) => void;
  onRemoveAttachment: (id: string) => void;
  attachNotice: string | undefined;
  onStartSession: () => void;
  onChooseDirectory: () => void;
  /** Submit the first prompt — starts a scratch session and sends it when the session is ready. */
  onSend: (message: string, behavior: QueueBehavior) => void;
  onClearQueueAndStop: () => void;
}) {
  return (
    <div className="transcript-shell is-composer-centered landing-shell">
      <div className="transcript-wrap">
        <div className="transcript-main">
          <div className="transcript-footer">
            <div className="composer-dock">
              <Composer
                session={undefined}
                state={state}
                start
                autoFocus
                onStartSession={onStartSession}
                onChooseDirectory={onChooseDirectory}
                unavailableReason={undefined}
                onSend={onSend}
                onClearQueueAndStop={onClearQueueAndStop}
                onRestored={noRestoredDone}
                restored={noRestored}
                draft={draft}
                onDraftChange={onDraftChange}
                attachments={attachments}
                onAttach={onAttach}
                onRemoveAttachment={onRemoveAttachment}
                notice={attachNotice}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
