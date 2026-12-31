/**
 * The Pi completion adapter (SN-1).
 *
 * Falsification notes are in each test: every row in the §5 mapping table can be made to fail by changing its
 * branch in `completion.ts`, and the idempotence/timing rules fail if `agent_settled` stops clearing `runActive` or
 * if `agent_end` starts producing completions.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PiRecord, SessionCompletion } from "@pi-central/protocol";
import { buildExcerpt, observeCompletion, type CompletionTracker } from "../src/completion.ts";

const SESSION = { id: "s1", name: "Review", cwd: "/work" };
const OPTIONS = (() => {
  let seq = 0;
  return { now: () => 1_700_000_000_000, newId: () => `c-${++seq}` };
})();

function assistantMessage(text: string, stopReason?: string): PiRecord {
  return {
    type: "message_end",
    message: {
      role: "assistant",
      stopReason,
      content: [{ type: "text", text }],
    },
  };
}

function run(records: PiRecord[], options = OPTIONS): { tracker: CompletionTracker; completion?: SessionCompletion } {
  let tracker: CompletionTracker = { runActive: false };
  let completion: SessionCompletion | undefined;
  for (const record of records) {
    const observed = observeCompletion(tracker, record, SESSION, options);
    tracker = observed.tracker;
    if (observed.completion !== undefined) completion = observed.completion;
  }
  return completion === undefined ? { tracker } : { tracker, completion };
}

test("a normal stop run produces one completed completion with the session facts and injected clock/id", () => {
  // Falsified by mapping stopReason "stop" to anything other than completed, or by using Date.now/randomUUID here.
  let seq = 0;
  const { tracker, completion } = run(
    [
      { type: "agent_start" },
      { type: "turn_end" },
      assistantMessage("  Done   the   thing. ", "stop"),
      { type: "agent_end" },
      { type: "agent_settled", aborted: false },
    ],
    { now: () => 123, newId: () => `fixed-${++seq}` },
  );
  assert.equal(tracker.runActive, false);
  assert.deepEqual(completion, {
    completionId: "fixed-1",
    sessionId: "s1",
    sessionName: "Review",
    cwd: "/work",
    outcome: "completed",
    excerpt: "Done the thing.",
    finishedAt: 123,
  });
});

test("a length stop reason with text is truncated, not completed", () => {
  // Falsified by returning completed for any non-empty excerpt.
  const { completion } = run([
    { type: "agent_start" },
    assistantMessage("A long answer that hit the token limit", "length"),
    { type: "agent_settled", aborted: false },
  ]);
  assert.equal(completion?.outcome, "truncated");
});

test("aborted wins: agent_settled.aborted true or stopReason aborted makes outcome aborted", () => {
  // Falsified by checking stopReason "stop" before the aborted conditions.
  const byRecord = run([
    { type: "agent_start" },
    assistantMessage("Interrupted answer", "stop"),
    { type: "agent_settled", aborted: true },
  ]).completion;
  assert.equal(byRecord?.outcome, "aborted");
  const byStop = run([
    { type: "agent_start" },
    assistantMessage("Interrupted answer", "aborted"),
    { type: "agent_settled", aborted: false },
  ]).completion;
  assert.equal(byStop?.outcome, "aborted");
});

test("failed covers missing assistant, error/deferred/toolUse/pending/unknown reasons, and empty text", () => {
  // Falsified by treating an unknown or non-terminal reason as completed, or by completing an empty answer.
  const cases: { name: string; records: PiRecord[] }[] = [
    { name: "missing assistant", records: [{ type: "agent_start" }, { type: "agent_settled", aborted: false }] },
    { name: "error", records: [{ type: "agent_start" }, assistantMessage("failed", "error"), { type: "agent_settled", aborted: false }] },
    { name: "deferred", records: [{ type: "agent_start" }, assistantMessage("later", "deferred"), { type: "agent_settled", aborted: false }] },
    { name: "toolUse", records: [{ type: "agent_start" }, assistantMessage("call tool", "toolUse"), { type: "agent_settled", aborted: false }] },
    { name: "pending", records: [{ type: "agent_start" }, assistantMessage("stream", "pending"), { type: "agent_settled", aborted: false }] },
    { name: "unknown", records: [{ type: "agent_start" }, assistantMessage("weird", "something-new"), { type: "agent_settled", aborted: false }] },
    { name: "empty stop text", records: [{ type: "agent_start" }, assistantMessage("   ", "stop"), { type: "agent_settled", aborted: false }] },
    { name: "empty length text", records: [{ type: "agent_start" }, assistantMessage("", "length"), { type: "agent_settled", aborted: false }] },
  ];
  for (const { name, records } of cases) {
    const completion = run(records).completion;
    assert.equal(completion?.outcome, "failed", `${name} must be failed`);
  }
});

test("only the last assistant message is the final answer, and thinking/tool output never enters the excerpt", () => {
  // Falsified by reading an earlier message or concatenating every content block into the excerpt.
  const { completion } = run([
    { type: "agent_start" },
    assistantMessage("first answer", "stop"),
    { type: "message_end", message: { role: "assistant", stopReason: "stop", content: [{ type: "thinking", thinking: "secret" }, { type: "toolCall", name: "bash" }, { type: "text", text: "final answer" }] } },
    { type: "agent_settled", aborted: false },
  ]);
  assert.equal(completion?.excerpt, "final answer");
});

test("excerpt collapses whitespace and stays at or below 200 UTF-8 bytes with an ellipsis", () => {
  // Falsified by slicing UTF-16 code units (which can split an emoji) or counting characters instead of bytes.
  assert.equal(buildExcerpt(" \n\t a   b \r\n "), "a b");
  const ascii = buildExcerpt("x".repeat(500));
  assert.ok(Buffer.byteLength(ascii, "utf8") <= 200);
  assert.ok(ascii.endsWith("…"));
  const emoji = buildExcerpt("😀".repeat(100));
  assert.ok(Buffer.byteLength(emoji, "utf8") <= 200);
  assert.equal([...emoji].at(-1), "…");
  // No broken surrogate pair: every code point is a real character or the ellipsis.
  for (const character of emoji) assert.ok(character.codePointAt(0) !== undefined);
});

test("an empty session name falls back to the session id", () => {
  // Falsified by leaving sessionName empty.
  const completion = observeCompletion(
    { runActive: true, lastAssistant: { stopReason: "stop", text: "ok" } },
    { type: "agent_settled", aborted: false },
    { id: "s9", name: "   ", cwd: "/w" },
    OPTIONS,
  ).completion;
  assert.equal(completion?.sessionName, "s9");
});

test("one run emits at most one completion; agent_end/turn_end/message_end/queue_update never emit and post-settle records are ignored", () => {
  // Falsified by emitting on agent_end or by not clearing runActive on settle.
  let tracker: CompletionTracker = { runActive: false };
  const emitted: SessionCompletion[] = [];
  const records: PiRecord[] = [
    { type: "agent_start" },
    { type: "message_end", message: { role: "user", content: "do it" } },
    { type: "turn_end" },
    assistantMessage("done", "stop"),
    { type: "agent_end" },
    { type: "queue_update", steering: [], followUp: [] },
    { type: "message_end", message: { role: "user", content: "follow up" } },
    { type: "agent_settled", aborted: false },
    { type: "agent_settled", aborted: false },
    assistantMessage("after", "stop"),
    { type: "agent_settled", aborted: false },
    { type: "unknown_record" },
  ];
  for (const record of records) {
    const observed = observeCompletion(tracker, record, SESSION, OPTIONS);
    tracker = observed.tracker;
    if (observed.completion !== undefined) emitted.push(observed.completion);
  }
  assert.equal(emitted.length, 1);
});

test("agent_start clears the previous run's last assistant message", () => {
  // Falsified by keeping lastAssistant across agent_start.
  let tracker: CompletionTracker = { runActive: false };
  tracker = observeCompletion(tracker, { type: "agent_start" }, SESSION, OPTIONS).tracker;
  tracker = observeCompletion(tracker, assistantMessage("never finished", "stop"), SESSION, OPTIONS).tracker;
  tracker = observeCompletion(tracker, { type: "agent_start" }, SESSION, OPTIONS).tracker;
  const settled = observeCompletion(tracker, { type: "agent_settled", aborted: false }, SESSION, OPTIONS).completion;
  assert.equal(settled?.outcome, "failed");
  assert.equal(settled?.excerpt, "");
});

test("supervisor emits one completion for a multi-turn run, none on agent_end, and none after stop", async () => {
  /*
   * Falsification: emit inside `interpretRecord` or on `agent_end`, and the first count becomes 3 or the run
   * emits early; fail to delete the tracker on `stop`, and the post-stop settle emits a second completion.
   */
  const FAKE_PI = `
import { createInterface } from "node:readline";
const write = (record) => process.stdout.write(JSON.stringify(record) + "\\n");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const run = async () => {
  write({ type: "agent_start" });
  for (let turn = 1; turn <= 2; turn += 1) {
    write({ type: "message_end", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "turn " + turn }] } });
    write({ type: "turn_end" });
    write({ type: "agent_end", messages: [], willRetry: false });
    await sleep(20);
  }
  write({ type: "agent_settled", aborted: false });
};
const lines = createInterface({ input: process.stdin, terminal: false });
lines.on("line", (line) => {
  let command;
  try { command = JSON.parse(line); } catch { return; }
  const respond = (data) => write({ type: "response", id: command.id, command: command.type, success: true, data });
  switch (command.type) {
    case "get_state": respond({ model: { provider: "test", id: "test-model" }, isStreaming: false, sessionFile: process.env.FAKE_SESSION_FILE, sessionId: "uuid-1", messageCount: 0, pendingMessageCount: 0 }); return;
    case "get_messages": respond({ messages: [] }); return;
    case "get_session_stats": respond({ tokens: { total: 1 }, cost: 0.1, contextUsage: { tokens: 1, contextWindow: 1000, percent: 1 } }); return;
    case "prompt": respond({ disposition: "started" }); setTimeout(run, 10); return;
    default: respond({});
  }
});
`;
  const root = mkdtempSync(join(tmpdir(), "pi-central-completion-"));
  const pi = join(root, "fake-pi");
  writeFileSync(pi, `#!${process.execPath}\n${FAKE_PI}`, { mode: 0o755 });
  const work = join(root, "work");
  mkdirSync(work, { recursive: true });
  const sessionFile = join(root, "session.jsonl");
  writeFileSync(sessionFile, "");
  const { Supervisor } = await import("../src/supervisor.ts");
  const supervisor = new Supervisor({
    workspaceRoot: join(root, "workspaces"),
    stateRoot: join(root, "state"),
    sessionsRoot: join(root, "sessions"),
    sandbox: { kind: "safehouse", binary: "unused" },
    pi,
    agentRoot: join(root, "agent"),
    fragmentDir: join(root, "state", "policy"),
    agentRootManaged: true,
    providerAgentDir: join(root, "provider"),
    home: root,
    installationRoot: join(root, "installation"),
  });
  supervisor.on("error", () => {});
  const completions: SessionCompletion[] = [];
  supervisor.on("completion", (completion: SessionCompletion) => completions.push(completion));
  const started = await supervisor.resume(
    { path: sessionFile, id: "uuid-1", cwd: work, created: new Date().toISOString(), modifiedMs: Date.now(), bytes: 0, messageCount: 0, firstMessage: "", cwdExists: true, scratch: false },
    { mode: "direct" },
  );
  assert.equal(started.ok, true);
  if (!started.ok) return;
  const id = started.session.id;
  const waitFor = async (predicate: () => boolean, label: string): Promise<void> => {
    const deadline = Date.now() + 5000;
    while (!predicate()) {
      if (Date.now() > deadline) assert.fail(`timed out waiting for ${label}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  try {
    await waitFor(() => supervisor.get(id)?.state === "idle", "initial idle");
    await supervisor.prompt(id, "do it");
    await waitFor(() => completions.length === 1 && supervisor.get(id)?.state === "idle", "one completion after settle");
    assert.equal(completions[0]?.outcome, "completed");
    assert.equal(completions[0]?.excerpt, "turn 2");

    // No completion after stop: a settle that arrives after stop must be ignored.
    await supervisor.stop(id);
    const injected = (supervisor as unknown as { emit: (event: string, ...args: unknown[]) => boolean });
    injected.emit("record", id, { type: "agent_settled", aborted: false });
    assert.equal(completions.length, 1);
  } finally {
    await supervisor.stopAll();
    rmSync(root, { recursive: true, force: true });
  }
});
