/**
 * `Supervisor#listCommands` against a stand-in `pi` (issue #326).
 *
 * ## What a pure test could not cover
 *
 * The feature is a WIRE decision and a NORMALISATION decision, and both are about real frames:
 *
 *   - the supervisor must send Pi exactly `{ type: "get_commands" }` — not `get_state`, not a command with a filter — and
 *     must read the answer out of `data.commands`;
 *   - it must narrow Pi's `sourceInfo` (nested, sparse, and richer than this app needs) into three questions: which kind of
 *     command, which side of the trust boundary, and which package it came from;
 *   - a failed round trip must be a RESULT, not an empty list, because "this session has no commands" and "I could not ask"
 *     are opposite claims.
 *
 * So this runs the real `RpcProcess`, the real `Supervisor` and the real `state.ts` against a small executable that speaks
 * the same line protocol, in DIRECT mode — no Safehouse, no credentials — so it runs in CI and inside another sandbox (C1).
 *
 * ## What each test would catch
 *
 *   - the command-shape test fails if the control is wired to another verb, or if a filter is invented on the wire;
 *   - the normalisation test fails if the nested `sourceInfo` is passed through raw or flattened wrongly;
 *   - the nameless-entry test fails if a command with no name is offered, which `prompt` could not run;
 *   - the refusal test fails if Pi's sentence is replaced with an empty list;
 *   - the no-process test fails if the method throws instead of answering, so the transport would report a crash rather
 *     than "this session is not running".
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { Supervisor } = await import("../src/supervisor.ts");

/**
 * A `pi --mode rpc` stand-in that answers `get_commands`.
 *
 * `FAKE_COMMANDS_MODE` selects the answer:
 *   - `rich`    — the shapes measured against a real agent directory: an extension with a full `sourceInfo`, a prompt
 *                 template from a project, a skill, a package command with `npm:`, Pi's own `builtin` `/llama`, an entry
 *                 with no description, and an entry with no name;
 *   - `empty`   — `{ commands: [] }`, the real answer for a session with no resources;
 *   - `refuse`  — Pi's own failure shape.
 *
 * `FAKE_COMMANDS_LOG` records each command's own keys, so a test can prove Pi received exactly the fields the control is
 * allowed to send.
 */
const FAKE_PI = String.raw`
import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";

const write = (record) => process.stdout.write(JSON.stringify(record) + "\n");
const mode = process.env.FAKE_COMMANDS_MODE ?? "rich";
const log = process.env.FAKE_COMMANDS_LOG;

const respond = (command, data, success = true) =>
  write({
    type: "response",
    id: command.id,
    command: command.type,
    success,
    ...(success ? { data } : { error: data }),
  });

const rich = {
  commands: [
    {
      name: "ace:audit",
      description: "Show playbook statistics (Phase 3)",
      source: "extension",
      sourceInfo: {
        path: "/home/user/.pi/agent/extensions/ace-extension/index.ts",
        source: "auto",
        scope: "user",
        origin: "top-level",
        baseDir: "/home/user/.pi/agent",
      },
    },
    {
      name: "review",
      description: "Review code for quality, security, and maintainability",
      source: "prompt",
      sourceInfo: {
        path: "/repo/.pi/agent/prompts/review.md",
        source: "auto",
        scope: "project",
        origin: "top-level",
        baseDir: "/repo",
      },
    },
    {
      name: "skill:grill-me",
      description: "Interview the user relentlessly about a plan",
      source: "skill",
      sourceInfo: {
        path: "/home/user/.pi/agent/skills/grill-me/SKILL.md",
        source: "auto",
        scope: "user",
        origin: "top-level",
        baseDir: "/home/user/.pi/agent",
      },
    },
    {
      name: "subagents-stop",
      description: "Stop a current-session async subagent run",
      source: "extension",
      sourceInfo: {
        path: "/home/user/.pi/agent/npm/node_modules/pi-subagents/bundle/index.js",
        source: "npm:pi-subagents",
        scope: "user",
        origin: "package",
        baseDir: "/home/user/.pi/agent/npm/node_modules/pi-subagents",
        changelogPath: "/home/user/.pi/agent/npm/node_modules/pi-subagents/CHANGELOG.md",
      },
    },
    {
      name: "llama",
      description: "Manage llama.cpp router models",
      source: "extension",
      sourceInfo: { path: "builtin:llama.cpp", source: "builtin", scope: "temporary", origin: "top-level" },
    },
    // Legal in Pi: an extension command registered without a description. It must survive normalisation.
    { name: "bare", source: "extension", sourceInfo: { source: "auto", scope: "user", origin: "top-level" } },
    // NOT legal to offer: \`prompt\` would send "/" plus nothing. Dropped rather than rendered as an unusable row.
    { name: "", description: "no name at all", source: "extension", sourceInfo: { scope: "user" } },
    // No sourceInfo at all, and no description: still a command, and everything optional stays absent.
    { name: "minimal", source: "prompt" },
  ],
};

const lines = createInterface({ input: process.stdin, terminal: false });
lines.on("line", (line) => {
  let command;
  try {
    command = JSON.parse(line);
  } catch {
    return;
  }
  if (log && command.type === "get_commands") {
    appendFileSync(log, JSON.stringify({ keys: Object.keys(command).sort(), type: command.type }) + "\n");
  }
  switch (command.type) {
    case "get_state":
      respond(command, {
        model: { provider: "test", id: "test-model" },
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
      respond(command, { tokens: { total: 10 }, cost: 0, contextUsage: { tokens: 1, contextWindow: 1000, percent: 10 } });
      return;
    case "get_commands":
      if (mode === "refuse") respond(command, "No active session", false);
      else if (mode === "empty") respond(command, { commands: [] });
      else respond(command, rich);
      return;
    default:
      respond(command, {});
  }
});
`;

interface Harness {
  supervisor: InstanceType<typeof Supervisor>;
  id: string;
  commandLog: string;
  cleanup: () => Promise<void>;
}

/** Start a session against the stand-in, wait for it to be idle, and hand it back. */
async function harness(mode: "rich" | "empty" | "refuse"): Promise<Harness> {
  const root = mkdtempSync(join(tmpdir(), "pi-central-commands-"));
  const pi = join(root, "fake-pi");
  writeFileSync(pi, `#!${process.execPath}\n${FAKE_PI}`, { mode: 0o755 });
  const work = join(root, "work");
  mkdirSync(work, { recursive: true });
  const sessionFile = join(root, "session.jsonl");
  writeFileSync(sessionFile, "");
  const commandLog = join(root, "commands.log");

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
    sidecarPort: undefined,
    browser: "/nonexistent/chrome",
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
      firstMessage: "list my commands",
      cwdExists: true,
      scratch: false,
    },
    {
      mode: "direct",
      env: {
        FAKE_SESSION_FILE: sessionFile,
        FAKE_COMMANDS_MODE: mode,
        FAKE_COMMANDS_LOG: commandLog,
      },
    },
  );
  if (!started.ok) {
    rmSync(root, { recursive: true, force: true });
    assert.fail(started.message);
  }
  const id = started.session.id;

  try {
    const deadline = Date.now() + 5000;
    for (;;) {
      if (supervisor.get(id)?.state === "idle") break;
      if (Date.now() > deadline) assert.fail("the session never reached idle");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  } catch (error) {
    await supervisor.stopAll();
    rmSync(root, { recursive: true, force: true });
    throw error;
  }

  return {
    supervisor,
    id,
    commandLog,
    cleanup: async () => {
      await supervisor.stopAll();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("a command listing sends Pi exactly { type: 'get_commands' }", async () => {
  const { supervisor, id, commandLog, cleanup } = await harness("rich");
  try {
    await supervisor.listCommands(id);
    const lines = existsSync(commandLog) ? readFileSync(commandLog, "utf8").trim().split("\n") : [];
    assert.equal(lines.length, 1, "one ask is one command");
    const command = JSON.parse(lines[0]!) as { keys: string[]; type: string };
    /*
     * `id` is the transport's correlation handle, added by `RpcProcess.send`. Anything else — a `filter`, a `scope`, a
     * second type — would mean the control is not the one the issue asked for: Pi answers with the whole set it will run,
     * and narrowing happens in the composer where a keystroke costs nothing and a round trip does.
     */
    assert.deepEqual(command.keys, ["id", "type"], `Pi received ${JSON.stringify(command.keys)}`);
    assert.equal(command.type, "get_commands");
  } finally {
    await cleanup();
  }
});

test("Pi's answer is narrowed into name, kind, scope, origin and path — and nothing else", async () => {
  /*
   * The normalisation is the part a component cannot be trusted to redo: `sourceInfo` is nested, sparse, and carries
   * fields (`baseDir`, `changelogPath`, `origin: "top-level"`) that no surface in this app asks about. Flattening it once
   * here is what keeps the UI from re-deriving the mapping at every render site.
   */
  const { supervisor, id, cleanup } = await harness("rich");
  try {
    const result = await supervisor.listCommands(id);
    assert.equal(result.ok, true);
    if (!result.ok) return;

    const byName = new Map(result.commands.map((command) => [command.name, command]));
    // Pi's ORDER is kept: extensions, then prompt templates, then skills. A reader arriving from the terminal editor
    // should recognise the shape, so this asserts the sequence rather than a set.
    assert.deepEqual(
      result.commands.map((command) => command.name),
      ["ace:audit", "review", "skill:grill-me", "subagents-stop", "llama", "bare", "minimal"],
      "the answer's order, with the nameless entry dropped",
    );

    assert.deepEqual(byName.get("ace:audit"), {
      name: "ace:audit",
      description: "Show playbook statistics (Phase 3)",
      source: "extension",
      scope: "user",
      origin: "auto",
      path: "/home/user/.pi/agent/extensions/ace-extension/index.ts",
    });

    // A project prompt template — the trust fact the picker shows.
    assert.equal(byName.get("review")?.scope, "project");
    assert.equal(byName.get("review")?.source, "prompt");

    // A package command: `npm:pi-subagents` is the origin, and `origin: "package"` from Pi is NOT what reaches the UI.
    assert.equal(byName.get("subagents-stop")?.origin, "npm:pi-subagents");
    // `changelogPath` and `baseDir` are dropped: nothing in this app asks, and carrying them would put Pi's internal shape
    // on this wire.
    assert.equal("baseDir" in (byName.get("subagents-stop") ?? {}), false);
    assert.equal("changelogPath" in (byName.get("subagents-stop") ?? {}), false);

    // Pi's own bundled command, measured: `source: "builtin"`, `scope: "temporary"`. It proves "built-ins are excluded"
    // is a shorthand about TERMINAL commands rather than a rule about every builtin.
    assert.equal(byName.get("llama")?.origin, "builtin");
    assert.equal(byName.get("llama")?.scope, "temporary");

    // An entry with no description stays, with the field ABSENT rather than empty — absence is what the picker checks.
    assert.equal(byName.get("bare")?.description, undefined);
    assert.equal("description" in (byName.get("bare") ?? {}), false);

    // An entry with no `sourceInfo` at all is still a command.
    assert.deepEqual(byName.get("minimal"), { name: "minimal", source: "prompt" });
  } finally {
    await cleanup();
  }
});

test("a command with no name is dropped, because `prompt` could not run it", async () => {
  /*
   * Pi sends `name: ""` for an entry it registered badly. Offering it would render a row whose whole content is a bare
   * slash, and sending it would deliver "/" to the model as prose. Falsified by removing the `name !== ""` filter: the row
   * appears and the picker offers a command that cannot work.
   */
  const { supervisor, id, cleanup } = await harness("rich");
  try {
    const result = await supervisor.listCommands(id);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(
      result.commands.some((command) => command.name === ""),
      false,
      "a nameless entry must not reach the UI",
    );
  } finally {
    await cleanup();
  }
});

test("an empty command list is a RESULT, not a failure", async () => {
  // A session with no extensions, prompt templates or skills genuinely has no commands. That is an answer, and the picker
  // renders it as a statement about the session rather than as a broken fetch.
  const { supervisor, id, cleanup } = await harness("empty");
  try {
    const result = await supervisor.listCommands(id);
    assert.deepEqual(result, { ok: true, commands: [] });
  } finally {
    await cleanup();
  }
});

test("a refusal from Pi is a failure with Pi's own sentence, not an empty list", async () => {
  /*
   * C14's family. Falsified by returning `{ ok: true, commands: [] }` on a caught error: the reader would be told their
   * agent has no commands, which is a claim nobody made.
   */
  const { supervisor, id, cleanup } = await harness("refuse");
  try {
    const result = await supervisor.listCommands(id);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /No active session/);
  } finally {
    await cleanup();
  }
});

test("a session with no process answers instead of throwing", async () => {
  /*
   * The transport routes this to `commandsError`, so the UI can say why. Throwing would surface as the app's generic error
   * strip and read as a crash rather than as "this session is not running" — the distinction `listModels` already draws.
   */
  const { supervisor, cleanup } = await harness("empty");
  try {
    const result = await supervisor.listCommands("no-such-session");
    assert.deepEqual(result, { ok: false, message: "this session is not running" });
  } finally {
    await cleanup();
  }
});
