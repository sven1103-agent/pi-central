/**
 * The toolset staleness check, through the real supervisor (issue #274).
 *
 * The check is a plain `fs` read of the watched resource locations — it does NOT require a custom Pi extension.
 * The reload control that used to share this feature was removed in ADR-0029; these tests keep the honest part:
 * "changed" only when a watched location is newer than the session's start, "unchanged" only for the locations it
 * could actually read, and "unknown" when a location could not be read.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { Supervisor } = await import("../src/supervisor.ts");

const FAKE_PI = String.raw`
import { createInterface } from "node:readline";
const write = (record) => process.stdout.write(JSON.stringify(record) + "\n");
const respond = (command, data, success = true) =>
  write({ type: "response", id: command.id, command: command.type, success, ...(success ? { data } : { error: data }) });
const lines = createInterface({ input: process.stdin, terminal: false });
lines.on("line", (line) => {
  let command;
  try { command = JSON.parse(line); } catch { return; }
  switch (command.type) {
    case "get_state":
      respond(command, {
        model: { provider: "test", id: "test-model", name: "Test Model" },
        isStreaming: false,
        sessionFile: process.env.FAKE_SESSION_FILE,
        sessionId: "uuid-1",
        messageCount: 0,
        pendingMessageCount: 0,
      });
      return;
    case "get_messages":
      respond(command, { messages: [] });
      return;
    case "get_session_stats":
      respond(command, { tokens: { total: 1 }, cost: 0, contextUsage: { percent: 10 } });
      return;
    default:
      respond(command, {});
  }
});
`;

async function until<T>(read: () => T, predicate: (value: T) => boolean, describe: string): Promise<void> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const value = read();
    if (predicate(value)) return;
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${describe}; last value was ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function harness() {
  const root = mkdtempSync(join(tmpdir(), "pi-central-toolset-"));
  const pi = join(root, "fake-pi");
  writeFileSync(pi, `#!${process.execPath}\n${FAKE_PI}`, { mode: 0o755 });
  const work = join(root, "work");
  mkdirSync(work, { recursive: true });
  const agentDir = join(root, "provider");
  mkdirSync(agentDir, { recursive: true });
  const sessionFile = join(root, "session.jsonl");
  writeFileSync(sessionFile, "");

  const supervisor = new Supervisor({
    workspaceRoot: join(root, "workspaces"),
    stateRoot: join(root, "state"),
    sessionsRoot: join(root, "sessions"),
    sandbox: { kind: "safehouse", binary: "unused" },
    pi,
    agentRoot: join(root, "agent"),
    fragmentDir: join(root, "state", "policy"),
    agentRootManaged: true,
    providerAgentDir: agentDir,
    home: root,
    installationRoot: join(root, "installation"),
  });
  supervisor.on("error", () => {});

  const started = await supervisor.resume(
    {
      path: sessionFile,
      id: "uuid-1",
      cwd: work,
      created: new Date().toISOString(),
      modifiedMs: Date.now(),
      bytes: 0,
      messageCount: 0,
      firstMessage: "toolset check",
      cwdExists: true,
      scratch: false,
    },
    { mode: "direct", env: { FAKE_SESSION_FILE: sessionFile } },
  );
  if (!started.ok) {
    rmSync(root, { recursive: true, force: true });
    assert.fail(started.message);
  }
  const id = started.session.id;
  await until(() => supervisor.get(id), (session) => session?.state === "idle", "the session to reach idle");
  return {
    supervisor,
    id,
    work,
    cleanup: async () => {
      await supervisor.stopAll();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("a spawned session knows when it read its resources and what the check watched", async () => {
  const { supervisor, id, cleanup } = await harness();
  try {
    assert.equal(supervisor.get(id)?.modelName, "Test Model", "the session carries Pi's model display name");
    const status = supervisor.toolset(id);
    assert.ok(status.resourcesLoadedAt !== undefined, "a spawned session records the moment it read its resources");
    assert.equal(status.freshness, "unchanged", "nothing has happened yet");
    assert.ok(status.watched.length > 0, "the locations that answered travel with the answer");
    for (const location of status.watched) {
      assert.ok(location.path.startsWith("/"), "a location is an absolute path a reader can go and look at");
      assert.ok(["agent", "project"].includes(location.scope));
    }
    assert.ok(status.unwatched.length > 0, "a check that cannot see everything must say so");
  } finally {
    await cleanup();
  }
});

test("a file added after the session read its resources makes the toolset read as changed", async () => {
  const { supervisor, id, work, cleanup } = await harness();
  try {
    const loadedAt = supervisor.toolset(id).resourcesLoadedAt;
    assert.ok(loadedAt !== undefined);
    mkdirSync(join(work, ".pi", "skills"), { recursive: true });
    const skill = join(work, ".pi", "skills", "new-skill.md");
    writeFileSync(skill, "# a skill\n");
    utimesSync(skill, (loadedAt + 5) / 1000, (loadedAt + 5) / 1000);
    assert.equal(supervisor.toolset(id).freshness, "changed");
  } finally {
    await cleanup();
  }
});

test("a write inside the SAME millisecond as the resource read does not read as changed", async () => {
  const { supervisor, id, work, cleanup } = await harness();
  try {
    const loadedAt = supervisor.toolset(id).resourcesLoadedAt;
    assert.ok(loadedAt !== undefined);
    const dir = join(work, ".pi", "prompts");
    mkdirSync(dir, { recursive: true });
    const prompt = join(dir, "review.md");
    writeFileSync(prompt, "# review\n");
    // 0.6 ms past the reference moment: within the same millisecond, and fractional.
    const seconds = (loadedAt + 0.6) / 1000;
    utimesSync(prompt, seconds, seconds);
    utimesSync(dir, seconds, seconds);
    utimesSync(join(work, ".pi"), seconds, seconds);
    utimesSync(work, seconds, seconds);
    assert.equal(supervisor.toolset(id).freshness, "unchanged", "a sub-millisecond difference is the same millisecond");
  } finally {
    await cleanup();
  }
});

test("a location that exists and cannot be read makes the answer UNKNOWN, never unchanged", async () => {
  const { supervisor, id, work, cleanup } = await harness();
  try {
    mkdirSync(join(work, ".pi"), { recursive: true });
    symlinkSync("skills", join(work, ".pi", "skills"));
    assert.equal(supervisor.get(id)?.modelName, "Test Model", "the session carries Pi's model display name");
    const status = supervisor.toolset(id);
    assert.equal(status.freshness, "unknown");
    assert.ok(status.unreadable.length > 0, "unknown freshness must name what could not be read");
    assert.equal(status.unreadable[0]?.code, "ELOOP");
  } finally {
    await cleanup();
  }
});
