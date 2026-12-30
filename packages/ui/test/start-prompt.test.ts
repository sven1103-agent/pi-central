/**
 * The first prompt typed on the no-session landing waits for the scratch session it started.
 *
 * Falsification: remove the `starting` guard and the prompt is sent while the session refuses it; attach the
 * prompt to whichever session is focused rather than the one the start created and the send test fails;
 * drop the `restore` branch and a refused start loses the reader's text; stop waiting through a `failed`
 * session and a retried session never receives the prompt the landing submitted.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { startPromptDecision } from "../src/start-prompt.ts";
import { initialState, reduce } from "../src/store.ts";
import type { LiveSession } from "@pi-central/protocol";

function live(over: Partial<LiveSession> = {}): LiveSession {
  return {
    id: "s1",
    name: "Scratch session",
    cwd: "/Users/you/.local/share/pi-central/workspaces/s1",
    state: "idle",
    mode: "sandboxed",
    isolation: "Safehouse workdir=/tmp/a",
    command: "safehouse -- pi --mode rpc",
    scratch: true,
    messageCount: 0,
    pending: 0,
    contextPercent: null,
    tokensTotal: null,
    cost: null,
    dialogs: [],
    warnings: [],
    startedAt: 0,
    ...over,
  };
}

test("nothing is decided before a landing prompt exists", () => {
  assert.equal(startPromptDecision(undefined, [live()]), undefined);
});

test("the prompt waits for the session handle and then for the session to leave starting", () => {
  assert.deepEqual(startPromptDecision({ message: "hello" }, [live()]), { action: "wait" });
  assert.deepEqual(
    startPromptDecision({ message: "hello", sessionId: "s1" }, [live({ state: "starting" })]),
    { action: "wait" },
  );
  assert.deepEqual(
    startPromptDecision({ message: "hello", sessionId: "s1" }, [live({ state: "idle" })]),
    { action: "send", sessionId: "s1" },
  );
});

test("a refused start or a session that is gone returns the text to the landing composer", () => {
  assert.deepEqual(startPromptDecision({ message: "hello", refused: true }, []), { action: "restore" });
  assert.deepEqual(
    startPromptDecision({ message: "hello", sessionId: "s1" }, [live({ state: "stopped" })]),
    { action: "restore" },
  );
  assert.deepEqual(
    startPromptDecision({ message: "hello", sessionId: "s1" }, []),
    { action: "restore" },
    "a session that vanished before answering cannot receive the prompt later",
  );
});

test("a failed session keeps the parked prompt, because Retry reuses its handle", () => {
  assert.deepEqual(
    startPromptDecision({ message: "hello", sessionId: "s1" }, [live({ state: "failed" })]),
    { action: "wait" },
  );
  assert.deepEqual(
    startPromptDecision({ message: "hello", sessionId: "s1" }, [live({ id: "s1", state: "idle" })]),
    { action: "send", sessionId: "s1" },
    "after Retry makes the same session idle, the prompt goes out",
  );
});

test("forgetting the session a parked prompt waits on returns the prompt to the landing", () => {
  let state = reduce(initialState(), { kind: "expectNewSession", operation: "start" });
  state = reduce(state, { kind: "queueStartPrompt", message: "hello" });
  state = reduce(state, {
    kind: "session",
    session: live({ id: "s1", state: "failed", sessionFile: "/sessions/s1.jsonl" }),
  });
  assert.equal(state.startPrompt?.sessionId, "s1");
  state = reduce(state, { kind: "forget", path: "/sessions/s1.jsonl" });
  assert.equal(state.startPrompt?.refused, true, "the parked prompt is released rather than left on a hidden row");
});

test("the parked prompt takes the handle of the session its start created, not an existing one", () => {
  let state = reduce(initialState(), {
    kind: "snapshot",
    live: [live({ id: "s9", state: "idle" })],
    history: [],
    historyTotal: 0,
    home: "/Users/you",
  });
  state = reduce(state, { kind: "focusRow", key: "s9" });
  state = reduce(state, { kind: "expectNewSession", operation: "start" });
  state = reduce(state, { kind: "queueStartPrompt", message: "hello" });
  const parked = state.startPrompt;
  assert.equal(parked?.message, "hello");
  assert.equal(parked?.sessionId, undefined, "the handle does not exist until the session event arrives");

  state = reduce(state, { kind: "session", session: live({ id: "s9", state: "streaming" }) });
  assert.equal(state.startPrompt?.sessionId, undefined, "an update to an existing session must not claim the landing prompt");

  state = reduce(state, { kind: "session", session: live({ id: "s2", state: "starting" }) });
  assert.equal(state.startPrompt?.sessionId, "s2");
  assert.equal(state.focusedId, "s2");
});

test("a structured start refusal marks the waiting prompt refused, and clearing removes it", () => {
  let state = reduce(initialState(), { kind: "expectNewSession", operation: "start" });
  state = reduce(state, { kind: "queueStartPrompt", message: "hello" });
  state = reduce(state, { kind: "notice", code: "start-failed", severity: "error", message: "box profile refused", operation: "start" });
  assert.equal(state.startPrompt?.refused, true);
  assert.equal(state.focusNextNewSession, false, "the refused start also disarms the focus intent");

  state = reduce(state, { kind: "clearStartPrompt" });
  assert.equal(state.startPrompt, undefined);
});

test("an error about another session does not refuse the waiting landing prompt", () => {
  let state = reduce(initialState(), { kind: "expectNewSession", operation: "start" });
  state = reduce(state, { kind: "queueStartPrompt", message: "hello" });
  state = reduce(state, { kind: "error", message: "image refused", sessionId: "other" });
  assert.notEqual(state.startPrompt?.refused, true);
});
