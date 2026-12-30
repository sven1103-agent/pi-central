/**
 * The live turn projection: turn number, ReAct step, phase, start time, and the one status sentence.
 *
 * Falsification: clearing liveRun on agent_end (instead of agent_settled) breaks the C8 test; dropping a
 * tool's running state from the phase check leaves the projection stuck on acting after the last tool ends;
 * reordering the status checks so failure comes after a running tool hides a failure behind a sibling call.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyRecord, emptyTranscript, type ToolExecution, type Transcript } from "../src/transcript.ts";
import { lastTurnState, liveTurnState, liveTurnStatus, userTurnNumber } from "../src/live-turn.ts";

function fold(records: Record<string, unknown>[], seed = emptyTranscript()): Transcript {
  return records.reduce<Transcript>(applyRecord, seed);
}

function withUser(text: string): Transcript {
  return fold([
    { type: "message_end", message: { role: "user", content: [{ type: "text", text }] } },
  ]);
}

test("the reducer tracks turn steps and the Reason-Act-Observe phases", () => {
  const realNow = Date.now;
  let now = 1_000;
  Date.now = () => now;
  try {
    let t = emptyTranscript();
    t = applyRecord(t, { type: "agent_start" });
    assert.deepEqual(t.liveRun, { startedAt: 1_000, step: 0, phase: "reasoning" });

    now = 1_100;
    t = applyRecord(t, { type: "turn_start" });
    assert.deepEqual(t.liveRun, { startedAt: 1_000, step: 1, phase: "reasoning" });

    now = 1_500;
    t = applyRecord(t, { type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: {} });
    assert.equal(t.liveRun?.phase, "acting");
    assert.equal(t.liveRun?.step, 1);

    now = 1_900;
    t = applyRecord(t, { type: "tool_execution_end", toolCallId: "t1", result: "ok" });
    assert.equal(t.liveRun?.phase, "observing");

    now = 2_000;
    t = applyRecord(t, { type: "turn_start" });
    assert.deepEqual(t.liveRun, { startedAt: 1_000, step: 2, phase: "observing" });

    t = applyRecord(t, { type: "message_start", message: { role: "assistant" } });
    assert.equal(t.liveRun?.phase, "observing", "message_start alone must not end the observation");
    t = applyRecord(t, { type: "message_update", assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
    assert.equal(t.liveRun?.phase, "reasoning", "the first assistant token starts the next reasoning phase");
  } finally {
    Date.now = realNow;
  }
});

test("Observation is visible after a tool result until the next assistant token", () => {
  const t = fold([
    { type: "agent_start" },
    { type: "turn_start" },
    { type: "message_start", message: { role: "user" } },
    { type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: "checking" } },
    { type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: {} },
    { type: "tool_execution_end", toolCallId: "t1", result: "done" },
    { type: "turn_start" },
    { type: "message_start", message: { role: "assistant" } },
  ]);
  assert.equal(t.liveRun?.phase, "observing");
  assert.equal(t.liveRun?.step, 2);
  const streaming = applyRecord(t, { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Now" } });
  assert.equal(streaming.liveRun?.phase, "reasoning");
});

test("parallel tools keep Acting until the last one ends", () => {
  const t = fold([
    { type: "agent_start" },
    { type: "turn_start" },
    { type: "tool_execution_start", toolCallId: "a", toolName: "read", args: {} },
    { type: "tool_execution_start", toolCallId: "b", toolName: "bash", args: {} },
    { type: "tool_execution_end", toolCallId: "a", result: "ok" },
  ]);
  assert.equal(t.liveRun?.phase, "acting", "one tool is still running");
  const done = applyRecord(t, { type: "tool_execution_end", toolCallId: "b", result: "ok" });
  assert.equal(done.liveRun?.phase, "observing", "only after the last tool finishes");
});

test("agent_end is not completion (C8); agent_settled clears the live run", () => {
  const ended = fold([{ type: "agent_start" }, { type: "turn_start" }, { type: "agent_end", messages: [] }]);
  assert.equal(ended.liveRun?.step, 1, "agent_end leaves the live turn running");
  const settled = applyRecord(ended, { type: "agent_settled", aborted: false });
  assert.equal(settled.liveRun, undefined, "agent_settled is the completion gate");
});

test("finished turn stats survive settling and reset only when the next run starts", () => {
  const realNow = Date.now;
  let now = 1_000;
  Date.now = () => now;
  try {
    let t = emptyTranscript();
    t = applyRecord(t, { type: "agent_start" });
    t = applyRecord(t, { type: "turn_start" });
    now = 2_000;
    t = applyRecord(t, { type: "turn_start" });
    now = 4_500;
    t = applyRecord(t, { type: "agent_settled", aborted: false });
    assert.equal(t.liveRun, undefined, "the live run ends at settlement");
    assert.deepEqual(lastTurnState(t), { step: 2, phase: "reasoning", startedAt: 1_000, endedAt: 4_500 });

    now = 8_000;
    const next = applyRecord(t, { type: "agent_start" });
    assert.equal(next.lastRun, undefined, "the next run clears the previous turn's stats");
  } finally {
    Date.now = realNow;
  }
});

test("user turn count ignores assistant turns and counts images as prompts", () => {
  const t = fold([
    { type: "message_end", message: { role: "user", content: [{ type: "text", text: "first" }] } },
    { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "answer" }] } },
    { type: "message_end", message: { role: "user", content: [{ type: "image", data: "abc", mimeType: "image/png" }] } },
  ]);
  assert.equal(userTurnNumber(t), 2);
});

test("liveTurnState is only present while busy and a user turn exists", () => {
  const t = withUser("hello");
  assert.equal(liveTurnState(t, false), undefined, "idle hides the card");
  assert.equal(liveTurnState(emptyTranscript(), true), undefined, "no prompt means no turn card");
  const busy = liveTurnState(t, true);
  assert.equal(busy?.step, 1, "falls back to step 1 when no live event has arrived");
  assert.equal(busy?.phase, "reasoning");
  assert.equal(busy?.startedAt, undefined, "no timestamp is fabricated for a mid-run snapshot");
});

test("a running tool overrides a stale phase and the live start time is preserved", () => {
  const t = fold(
    [
      { type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: {} },
    ],
    withUser("hello"),
  );
  const view = liveTurnState(t, true);
  assert.equal(view?.phase, "acting");
  assert.equal(view?.step, 1);
  assert.equal(typeof view?.startedAt, "number");
});

test("live tool calls carry the ReAct step that started them across completion", () => {
  const t = fold([
    { type: "agent_start" },
    { type: "turn_start" },
    { type: "tool_execution_start", toolCallId: "t1", toolName: "read", args: {} },
    { type: "tool_execution_end", toolCallId: "t1", result: "ok" },
    { type: "turn_start" },
    { type: "tool_execution_start", toolCallId: "t2", toolName: "bash", args: {} },
  ]);
  assert.equal(t.tools.find((tool) => tool.toolCallId === "t1")?.step, 1, "step 1 survives its end event");
  assert.equal(t.tools.find((tool) => tool.toolCallId === "t2")?.step, 2);
});

// --- The status sentence is what the reader sees, in both densities -----------------------------------

function call(id: string, step: number, over: Partial<ToolExecution> = {}): ToolExecution {
  return {
    toolCallId: id,
    toolName: "bash",
    args: { command: "ls" },
    result: "out",
    isError: false,
    running: false,
    startedAt: 0,
    afterMessage: 1,
    step,
    ...over,
  };
}

test("the status names the work in words and never the loop's internal phase", () => {
  assert.deepEqual(liveTurnStatus("reasoning", [], 1), { label: "Thinking", tone: "thinking" });
  assert.deepEqual(liveTurnStatus("acting", [], 1), { label: "Working", tone: "working" });
  assert.deepEqual(liveTurnStatus("observing", [], 1), { label: "Working", tone: "working" });
});

test("a running tool is the status, named, for one call or several", () => {
  assert.deepEqual(liveTurnStatus("acting", [call("a", 1, { running: true })], 1), {
    label: "Running bash",
    tone: "working",
  });
  assert.deepEqual(
    liveTurnStatus("acting", [call("a", 1, { running: true }), call("b", 1, { toolName: "read", running: true })], 1),
    { label: "2 tools running", tone: "working" },
  );
});

test("a failure outranks a running sibling and is stated plainly", () => {
  const tools = [call("ok", 1, { running: true }), call("bad", 1, { isError: true }), call("worse", 1, { isError: true })];
  assert.deepEqual(liveTurnStatus("acting", tools, 1), { label: "2 tools failed", tone: "failed" });
  assert.deepEqual(liveTurnStatus("acting", [call("bad", 1, { isError: true })], 1), {
    label: "Tool failed",
    tone: "failed",
  });
});

test("a call with no result is a warning, not a failure", () => {
  const tools = [call("lost", 1, { unfinished: true })];
  assert.deepEqual(liveTurnStatus("observing", tools, 1), { label: "Tool result missing", tone: "warning" });
  assert.equal(liveTurnStatus("observing", [call("a", 1, { unfinished: true }), call("b", 1, { unfinished: true })], 1).label, "2 tool results missing");
});

test("a failure from an earlier step does not colour the current step", () => {
  // The card describes this step. A failure in step 1 was already reported by the turn notice, and repeating it
  // forever would leave every later step looking broken.
  const tools = [call("old", 1, { isError: true }), call("now", 2, { running: true })];
  assert.deepEqual(liveTurnStatus("acting", tools, 2), { label: "Running bash", tone: "working" });
});
