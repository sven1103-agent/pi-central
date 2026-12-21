/**
 * The first prompt typed on the no-session landing.
 *
 * The landing has no session to address a prompt to, so submitting starts a scratch session and parks the
 * message until that session can accept it. `starting` refuses prompts (see `composerMode`), and the session
 * handle does not exist until the `session` event that spends `expectNewSession` arrives — so the prompt
 * carries the decision of when it can be sent, and this file holds that decision as a pure function.
 *
 * Every branch is a state the reader can reach: `wait` while the process spawns, `send` once it is idle, and
 * `restore` when the start was refused or the session is gone, so the text goes back to the landing composer
 * rather than into a session it never asked for. A session that `failed` also waits: Retry reuses its handle,
 * so the parked prompt is sent once the retried session becomes idle — the same gesture as the first submit.
 */
import type { LiveSession, PromptImage } from "@pi-central/protocol";

export interface StartPrompt {
  message: string;
  images?: PromptImage[] | undefined;
  /** The newly started session's handle, absent until the session that spends `expectNewSession` arrives. */
  sessionId?: string | undefined;
  /** The start was refused, so the text belongs back in the landing composer. */
  refused?: boolean | undefined;
}

export type StartPromptDecision =
  | { action: "wait" }
  | { action: "send"; sessionId: string }
  | { action: "restore" };

export function startPromptDecision(
  pending: StartPrompt | undefined,
  live: readonly LiveSession[],
): StartPromptDecision | undefined {
  if (pending === undefined) return undefined;
  if (pending.refused === true) return { action: "restore" };
  if (pending.sessionId === undefined) return { action: "wait" };
  const session = live.find((candidate) => candidate.id === pending.sessionId);
  if (session === undefined) return { action: "restore" };
  if (session.state === "starting" || session.state === "failed") return { action: "wait" };
  if (session.state === "idle") return { action: "send", sessionId: session.id };
  return { action: "restore" };
}
