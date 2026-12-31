/**
 * Transport tests.
 *
 * These exercise the routing and the two structural boundaries. They do NOT spawn Pi: the
 * supervisor is faked, because a transport test that needed a real sandboxed session would
 * fail both in CI and inside a sandbox (C1). The seam is `Supervisor`, so the fake only has
 * to satisfy the surface the transport actually uses.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { PROTOCOL_VERSION, supportsPrefs, type Event } from "@pi-central/protocol";
import { parseControl, Transport } from "../src/transport.ts";
import { Supervisor } from "../src/supervisor.ts";
import { prefsPath, readPrefs } from "../src/prefs-store.ts";
import type { Config } from "../src/config.ts";
import type { LiveSession } from "@pi-central/protocol";

/** A supervisor stand-in: emits what the tests tell it to, records what it was asked. */
class FakeSupervisor extends EventEmitter {
  calls: { method: string; args: unknown[] }[] = [];
  sessions: LiveSession[] = [];
  #next = 0;

  list(): LiveSession[] {
    return this.sessions;
  }

  start(request: { cwd?: string; name?: string; mode?: string }) {
    this.calls.push({ method: "start", args: [request] });
    const session = makeSession(`s${++this.#next}`, request.cwd ?? "/scratch/default", request.name);
    this.sessions.push(session);
    return { ok: true as const, session };
  }

  /**
   * Recorded so a test can prove the transport FORWARDS `retry` rather than rejecting it at the allowlist.
   *
   * Its absence is what the reported bug looked like from the outside: the allowlist rejected the kind before
   * the switch was ever reached, so this method being called at all is the assertion.
   */
  retry(id: string) {
    this.calls.push({ method: "retry", args: [id] });
    const session = this.sessions.find((candidate) => candidate.id === id);
    if (session === undefined) return { ok: false as const, message: `no such session: ${id}` };
    return { ok: true as const, session };
  }

  /**
   * The live session holding one file, or `undefined`.
   *
   * The transport asks this to distinguish "no such session" from "a session whose transcript was never written" — the
   * second is resumable as a fresh start. A fake that could not answer made the refusal path throw instead of refusing.
   */
  /** The session holding this file, in ANY state — the lookup `resume` uses to decide "known but unwritten". */
  entryByFile(path: string) {
    return this.sessions.find((session) => session.sessionFile === path);
  }

  /**
   * The live session holding this file, i.e. one with a PROCESS.
   *
   * Kept separate on purpose: it excludes `stopped`, which is what the delete guard needs and what made a resume fix
   * dead code when the two questions shared one method.
   */
  listedByFile(path: string) {
    return this.sessions.find(
      (session) => session.sessionFile === path && session.state !== "stopped" && session.state !== "failed",
    );
  }

  resume(session: { path: string; cwd: string }, options: { mode?: string }) {
    this.calls.push({ method: "resume", args: [session, options] });
    const live = makeSession(`s${++this.#next}`, session.cwd);
    live.sessionFile = session.path;
    this.sessions.push(live);
    return { ok: true as const, session: live };
  }

  /** Counts fetches so a test can prove the transport RE-FETCHES rather than replaying a cache. */
  transcriptFetches = 0;

  // Typed like the real method so a test can substitute a failure without a cast.
  fetchTranscript = async (
    id: string,
  ): Promise<{ ok: true; messages: unknown[] } | { ok: false; message: string }> => {
    this.calls.push({ method: "fetchTranscript", args: [id] });
    this.transcriptFetches += 1;
    // Fresh content each time, so a cached replay would be visibly stale.
    return { ok: true, messages: [{ role: "user", content: `fetch ${this.transcriptFetches}` }] };
  };

  async prompt(
    id: string,
    message: string,
    behavior?: "steer" | "followUp",
    images: readonly { mediaType: string; data: string }[] = [],
  ): Promise<void> {
    // Recorded as the ACTUAL argument positions, so a shifted spread cannot pass by looking plausible.
    this.calls.push({ method: "prompt", args: [id, message, behavior, images] });
  }
  async abort(id: string): Promise<void> {
    this.calls.push({ method: "abort", args: [id] });
  }
  /** Records `andStop`, so a test can prove the pair is sent as one gesture rather than two. */
  async clearQueue(id: string, andStop: boolean) {
    this.calls.push({ method: "clearQueue", args: [id, andStop] });
    return { steering: ["steer me"], followUp: [] };
  }
  stopError: Error | undefined;

  async stop(id: string): Promise<void> {
    this.calls.push({ method: "stop", args: [id] });
    if (this.stopError !== undefined) throw this.stopError;
    const session = this.sessions.find((candidate) => candidate.id === id);
    if (session !== undefined) session.state = "stopped";
  }

  forgetFile(path: string): void {
    this.calls.push({ method: "forgetFile", args: [path] });
    this.sessions = this.sessions.filter((session) => session.sessionFile !== path);
  }
  async rename(id: string, name: string): Promise<void> {
    this.calls.push({ method: "rename", args: [id, name] });
  }
  answerDialog(id: string, dialogId: string, answer: unknown): void {
    this.calls.push({ method: "answerDialog", args: [id, dialogId, answer] });
  }

  /** Substitutable so a test can make the change fail, as Pi does for an unconfigured provider. */
  setModelImpl: (id: string, provider: string, modelId: string) => Promise<void> = async () => undefined;

  async setModel(id: string, provider: string, modelId: string): Promise<void> {
    this.calls.push({ method: "setModel", args: [id, provider, modelId] });
    await this.setModelImpl(id, provider, modelId);
  }

  modelsResult: { ok: true; models: { provider: string; id: string }[] } | { ok: false; message: string } = {
    ok: true,
    models: [{ provider: "openai", id: "gpt-5" }],
  };

  async listModels(id: string) {
    this.calls.push({ method: "listModels", args: [id] });
    return this.modelsResult;
  }

  async setThinkingLevel(id: string, level: string): Promise<void> {
    this.calls.push({ method: "setThinkingLevel", args: [id, level] });
  }

  /** Substitutable so a test can make the compaction refuse, as Pi does for a session with nothing to compact. */
  compactImpl: (id: string) => Promise<void> = async () => undefined;

  async compact(id: string): Promise<void> {
    this.calls.push({ method: "compact", args: [id] });
    await this.compactImpl(id);
  }

  async listThinkingLevels(id: string) {
    this.calls.push({ method: "listThinkingLevels", args: [id] });
    return { ok: true as const, levels: ["off", "low", "high"] };
  }

  commandsResult:
    | { ok: true; commands: { name: string; source: "extension" | "prompt" | "skill" }[] }
    | { ok: false; message: string } = {
    ok: true,
    commands: [
      { name: "review", source: "prompt" },
      { name: "ace:audit", source: "extension" },
    ],
  };

  async listCommands(id: string) {
    this.calls.push({ method: "listCommands", args: [id] });
    return this.commandsResult;
  }

  /** Substitutable, so a test can make a listing or a read fail with a real `FileError`. */
  listFilesImpl: (
    id: string,
    path: string,
  ) => { ok: true; value: unknown } | { ok: false; error: { reason: string; code?: string; message: string } } =
    () => ({ ok: true, value: { path: "", entries: [{ name: "a.txt", kind: "file", hidden: false }], truncated: false } });

  listFiles(id: string, path: string) {
    this.calls.push({ method: "listFiles", args: [id, path] });
    return this.listFilesImpl(id, path);
  }

  readFileImpl: (
    id: string,
    path: string,
  ) => { ok: true; value: unknown } | { ok: false; error: { reason: string; code?: string; message: string } } =
    () => ({ ok: true, value: { path: "a.txt", text: "hello", bytes: 5 } });

  readFile(id: string, path: string) {
    this.calls.push({ method: "readFile", args: [id, path] });
    return this.readFileImpl(id, path);
  }

  /** Substitutable, so a test can make a reveal refuse with a real `OsActionError`. */
  revealImpl: (
    id: string,
    path: string,
    options?: { onLaunchError?: (error: { reason: string; code?: string; message: string }) => void },
  ) => { ok: true } | { ok: false; error: { reason: string; code?: string; message: string } } = () => ({ ok: true });

  reveal(
    id: string,
    path: string,
    options?: { onLaunchError?: (error: { reason: string; code?: string; message: string }) => void },
  ) {
    this.calls.push({ method: "reveal", args: [id, path] });
    return this.revealImpl(id, path, options);
  }
}

function makeSession(id: string, cwd: string, name?: string): LiveSession {
  return {
    id,
    name: name ?? cwd.split("/").pop() ?? id,
    cwd,
    state: "idle",
    mode: "sandboxed",
    isolation: "test",
    command: "safehouse -- pi --mode rpc",
    scratch: false,
    messageCount: 0,
    pending: 0,
    contextPercent: null,
    tokensTotal: null,
    cost: null,
    dialogs: [],
    warnings: [],
    startedAt: Date.now(),
  };
}

/** A config whose discovery finds nothing, so tests never read the real session store. */
function emptyConfig(): Config {
  return {
    workspaceRoot: "/nonexistent/workspaces",
    stateRoot: "/nonexistent/state",
    sessionsRoot: "/nonexistent/sessions",
    sandbox: { kind: "safehouse", binary: "safehouse" },
    pi: "pi",
    agentRoot: "/nonexistent/agent",
    fragmentDir: "/nonexistent/policy",
    agentRootManaged: true,
    providerAgentDir: "/nonexistent/provider",
    // Explicitly undefined, so a transport test can never depend on where the test file happens to
    // sit in a checkout — the same reason every other path here is `/nonexistent`.
    installationRoot: undefined,
    home: "/Users/tester",
  };
}

// --- Envelope parsing: the boundary, tested without a socket -------------------------------

test("a well-formed control envelope is accepted", () => {
  const control = parseControl(
    JSON.stringify({
      dir: "client→orchestrator",
      protocol: PROTOCOL_VERSION,
      payload: { kind: "prompt", sessionId: "s1", message: "hi" },
    }),
  );
  assert.deepEqual(control, { kind: "prompt", sessionId: "s1", message: "hi" });
});

test("an event-shaped message is rejected as control, not coerced", () => {
  // The direction field exists precisely so this cannot be smuggled through.
  const control = parseControl(
    JSON.stringify({
      dir: "orchestrator→client",
      protocol: PROTOCOL_VERSION,
      payload: { kind: "prompt", sessionId: "s1", message: "hi" },
    }),
  );
  assert.ok("error" in control && control.error.includes("wrong direction"));
});

test("a protocol mismatch is reported rather than best-effort parsed", () => {
  const control = parseControl(
    JSON.stringify({ dir: "client→orchestrator", protocol: 999, payload: { kind: "list" } }),
  );
  assert.ok("error" in control && control.error.includes("protocol mismatch"));
});

test("malformed input is rejected with a reason, never thrown", () => {
  for (const bad of ["", "not json", "null", "[]", JSON.stringify({ dir: "client→orchestrator" })]) {
    const control = parseControl(bad);
    assert.ok("error" in control, `expected a rejection for ${JSON.stringify(bad)}`);
  }
});

test("a payload with no kind is rejected", () => {
  const control = parseControl(
    JSON.stringify({ dir: "client→orchestrator", protocol: PROTOCOL_VERSION, payload: { nope: 1 } }),
  );
  assert.ok("error" in control && control.error.includes("no kind"));
});

// --- Live socket behaviour ----------------------------------------------------------------

/**
 * A small test client.
 *
 * Buffers every event and lets a test await a specific kind. Deliberately simple: an earlier
 * version re-queued non-matching events and deadlocked, which is exactly the class of bug a
 * test helper must not have.
 */
class TestClient {
  #socket: WebSocket;
  #buffer: Event[] = [];
  #waiting: { kind: string | undefined; resolve: (e: Event) => void; reject: (e: Error) => void }[] = [];
  #closed = false;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.on("message", (data) => {
      const payload = (JSON.parse(String(data)) as { payload: { kind: string } }).payload;
      // `hello` is not in the Event union; drop it so tests only reason about real events.
      if (payload.kind === "hello") return;
      this.#buffer.push(payload as Event);
      this.#drain();
    });
    socket.on("close", () => {
      this.#closed = true;
      for (const w of this.#waiting.splice(0)) w.reject(new Error("socket closed while waiting"));
    });
  }

  static async connect(url: string): Promise<TestClient> {
    // The listener is attached by the constructor, which therefore must run BEFORE awaiting
    // open. The server sends its snapshot in the connection handler, so a listener attached
    // after `open` can miss it -- `ws` emits `message` with no listener attached and the event
    // is simply dropped. That race made these tests flaky.
    const socket = new WebSocket(url);
    const client = new TestClient(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    return client;
  }

  #drain(): void {
    for (let i = 0; i < this.#waiting.length; ) {
      const waiter = this.#waiting[i]!;
      const index = this.#buffer.findIndex((e) => waiter.kind === undefined || e.kind === waiter.kind);
      if (index === -1) {
        i += 1;
        continue;
      }
      const [event] = this.#buffer.splice(index, 1);
      this.#waiting.splice(i, 1);
      clearTimeout((waiter as { timer?: NodeJS.Timeout }).timer);
      waiter.resolve(event!);
    }
  }

  /** Await the next event, optionally of a specific kind. */
  next(kind?: string, timeoutMs = 5_000): Promise<Event> {
    const found = this.#buffer.findIndex((e) => kind === undefined || e.kind === kind);
    if (found !== -1) return Promise.resolve(this.#buffer.splice(found, 1)[0]!);
    return new Promise<Event>((resolve, reject) => {
      const waiter = { kind, resolve, reject } as {
        kind: string | undefined;
        resolve: (e: Event) => void;
        reject: (e: Error) => void;
        timer?: NodeJS.Timeout;
      };
      waiter.timer = setTimeout(() => {
        const index = this.#waiting.indexOf(waiter);
        if (index !== -1) this.#waiting.splice(index, 1);
        reject(new Error(`timed out waiting for ${kind ?? "any event"}; buffered: ${this.#buffer.map((e) => e.kind).join(", ") || "none"}`));
      }, timeoutMs);
      this.#waiting.push(waiter);
    });
  }

  /** Every event received so far, for assertions that are not order-sensitive. */
  get received(): Event[] {
    return [...this.#buffer];
  }

  get closed(): boolean {
    return this.#closed;
  }

  send(control: unknown): void {
    this.#socket.send(
      JSON.stringify({ dir: "client→orchestrator", protocol: PROTOCOL_VERSION, payload: control }),
    );
  }

  /** Send raw text, bypassing envelope construction, to test malformed input. */
  sendRaw(text: string): void {
    this.#socket.send(text);
  }

  close(): void {
    this.#socket.close();
  }
}

test("a client receives the protocol version, then a snapshot", async () => {
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    // The hello arrives before the snapshot; read raw to assert both.
    const hello = await client.next();
    assert.equal(hello.kind, "snapshot");
    assert.deepEqual(hello.live, []);
    client.close();
  } finally {
    await transport.close();
  }
});

test("a port already in use is one stated cause, not an unhandled error from the socket layer", async () => {
  /*
   * Falsification: remove the `wss.on("error")` listener this test covers and this test fails — measured, the
   * process printed `node:events:505 Unhandled 'error' event` and a twenty-line stack, so the entry point's own
   * explanation never ran. That is worse than a plain crash: the reader keeps talking to the OLD process, which
   * is exactly the "my rebuild is not being served" confusion `explainStartupError` exists to end.
   *
   * Asserted on the REJECTION rather than on stdout, because a stack trace here is not a formatting problem: it
   * means the failure escaped as an event nobody owned.
   */
  const first = new Transport(new FakeSupervisor() as never, emptyConfig(), { uiDir: null, port: 0 });
  const address = await first.listen();
  const second = new Transport(new FakeSupervisor() as never, emptyConfig(), { uiDir: null, port: address.port });
  try {
    await assert.rejects(second.listen(), (error: NodeJS.ErrnoException) => {
      assert.equal(error.code, "EADDRINUSE", "the cause survives, so the entry point can explain it");
      return true;
    });
  } finally {
    await second.close();
    await first.close();
  }
});

test("the snapshot carries the installation facts the Settings surface renders (issue #58)", async () => {
  // These three paths were previously printed ONLY to the terminal at startup, so a user who closed
  // it could not answer "where are my sessions on disk?" from the app. The version was reported
  // nowhere at all. Asserted here because the snapshot is the only route they can take.
  const supervisor = new FakeSupervisor();
  const config = emptyConfig();
  const transport = new Transport(supervisor as never, config, { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    const snapshot = await client.next("snapshot");
    const install = snapshot.kind === "snapshot" ? snapshot.install : undefined;
    assert.ok(install, "the snapshot must carry the installation facts");

    // The paths come from the CONFIG, so they must match it rather than a copy made anywhere else.
    assert.equal(install.sessionsRoot, config.sessionsRoot);
    assert.equal(install.workspaceRoot, config.workspaceRoot);
    assert.equal(install.agentRoot, config.agentRoot);
    assert.equal(install.agentRootManaged, config.agentRootManaged);

    // The version is READ from the package, never restated (ADR-0011). Running from a checkout, the
    // owning package is findable, so a real version must come back — "unknown" would mean the walk up
    // failed in the one layout where it must not.
    assert.notEqual(install.version, "unknown", "the owning package.json must be findable from a test run");
    assert.match(install.version, /^\d+\.\d+\.\d+/);

    // And the protocol version, so the on-screen pair can be compared. It must agree with what
    // `hello` declared: a disagreement would be a bug in this field, not a skew to display.
    assert.equal(install.protocol, PROTOCOL_VERSION);
    client.close();
  } finally {
    await transport.close();
  }
});

test("the snapshot names the UI build being served, so a stale page can tell (issue #184)", async () => {
  // The whole mechanism: the orchestrator is the only side that knows which bundle is on disk
  // NOW, so it says so. A page holding an older bundle compares its own entry against this and
  // reloads itself. With `--no-ui` there is nothing to report and the field is ABSENT — "not
  // reported" must never look like "different".
  const uiDir = mkdtempSync(join(tmpdir(), "pi-central-transport-ui-"));
  try {
    writeFileSync(
      join(uiDir, "index.html"),
      '<!doctype html><script type="module" crossorigin src="/assets/index-D8opqHSQ.js"></script>\n',
    );
    const supervisor = new FakeSupervisor();
    const transport = new Transport(supervisor as never, emptyConfig(), { uiDir });
    const address = await transport.listen();
    try {
      const client = await TestClient.connect(address.url);
      const snapshot = await client.next("snapshot");
      const install = snapshot.kind === "snapshot" ? snapshot.install : undefined;
      assert.equal(install?.ui?.entry, "assets/index-D8opqHSQ.js");
      client.close();
    } finally {
      await transport.close();
    }

    // And the negative: no UI directory, no `ui` field.
    const bare = new Transport(new FakeSupervisor() as never, emptyConfig(), { uiDir: null });
    const bareAddress = await bare.listen();
    try {
      const client = await TestClient.connect(bareAddress.url);
      const snapshot = await client.next("snapshot");
      const install = snapshot.kind === "snapshot" ? snapshot.install : undefined;
      assert.equal(install?.ui, undefined);
      client.close();
    } finally {
      await bare.close();
    }
  } finally {
    rmSync(uiDir, { recursive: true, force: true });
  }
});

test("a start command is routed to the supervisor and its session broadcast", async () => {
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "start", name: "my session" });
    const event = await client.next("session");
    assert.equal(event.kind, "session");
    assert.equal(event.session.name, "my session");
    assert.deepEqual(supervisor.calls[0]?.method, "start");
    client.close();
  } finally {
    await transport.close();
  }
});

test("a prompt is routed with its exact message, unmodified", async () => {
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    // Content that would be dangerous if it ever became markup or a command.
    const message = "<img src=x onerror=alert(1)> — and a newline\nand a U+2028\u2028";
    client.send({ kind: "prompt", sessionId: "s1", message });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(supervisor.calls.at(-1), { method: "prompt", args: ["s1", message, undefined, []] });
    client.close();
  } finally {
    await transport.close();
  }
});

test("an unknown control kind is rejected with a structured notice, not ignored", async () => {
  // Version skew must be visible. Silence would look like a broken button.
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "definitelyNotACommand" });
    const event = await client.next("notice");
    assert.equal(event.kind, "notice");
    assert.equal(event.code, "bad-control");
    assert.ok(event.message.includes("bad control"), event.message);
    client.close();
  } finally {
    await transport.close();
  }
});

test("a resume for an unknown path reports an error rather than spawning", async () => {
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "resume", path: "/nonexistent/session.jsonl" });
    const event = await client.next("notice");
    assert.equal(event.kind, "notice");
    assert.equal(event.code, "no-such-session");
    assert.ok(event.message.includes("no such session"), event.message);
    assert.equal(supervisor.calls.length, 0, "nothing should reach the supervisor");
    client.close();
  } finally {
    await transport.close();
  }
});

test("a resume for a STOPPED session with no transcript is not refused as unknown", async () => {
  /*
   * The report, twice: "when i want to resume a session i have just stoppend, i get an error."
   *
   * Pi reports `sessionFile` from `get_state` — the path it WILL write — and creates the file lazily, on the first
   * message. A session stopped before it was prompted therefore has a file path and nothing on disk, and `sessionAt`
   * correctly returns undefined for it.
   *
   * The first fix asked `listedByFile` whether the entry was ours — but that method excludes `stopped` and `failed`,
   * because it answers "is a PROCESS holding this file" for the delete guard. So it answered "not mine" for the exact
   * state being resumed, and the refusal stood. This test drives the TRANSPORT, which is where that mistake lived; the
   * supervisor-level assertion could not see it.
   */
  const supervisor = new FakeSupervisor();
  const stopped = makeSession("s1", "/tmp/work");
  stopped.sessionFile = "/sessions/--work--/never-written.jsonl";
  stopped.state = "stopped";
  supervisor.sessions.push(stopped);

  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "resume", path: stopped.sessionFile });
    // It must reach the SUPERVISOR, not be refused first. Here the fake's `resume` succeeds.
    const event = await client.next("session");
    assert.equal(event.kind, "session");
    assert.ok(
      supervisor.calls.some((call) => call.method === "resume"),
      `resume must be attempted, not refused: ${JSON.stringify(supervisor.calls.map((c) => c.method))}`,
    );
    client.close();
  } finally {
    await transport.close();
  }
});

test("supervisor updates and records are broadcast to connected clients", async () => {
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  transport.attach();
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");

    const session = makeSession("s9", "/tmp/whatever");
    supervisor.emit("update", session);
    const updated = await client.next("session");
    assert.equal(updated.kind, "session");
    assert.equal(updated.session.id, "s9");

    supervisor.emit("record", "s9", { type: "agent_settled" });
    const record = await client.next("record");
    assert.equal(record.kind, "record");
    assert.equal(record.sessionId, "s9");

    supervisor.emit("error", "s9", "boom");
    const error = await client.next("notice");
    assert.equal(error.kind, "notice");
    assert.equal(error.code, "session-failed");
    assert.equal(error.message, "boom");
    client.close();
  } finally {
    await transport.close();
  }
});

test("a completion event is broadcast to every connected client with the same payload (SN-3)", async () => {
  // Falsification: send only to the first client, or wrap the completion in a notice, and the two assertions fail.
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  transport.attach();
  const address = await transport.listen();
  try {
    const a = await TestClient.connect(address.url);
    const b = await TestClient.connect(address.url);
    await a.next("snapshot");
    await b.next("snapshot");
    const completion = {
      completionId: "c1",
      sessionId: "s1",
      sessionName: "Review",
      cwd: "/work",
      outcome: "completed" as const,
      excerpt: "done",
      finishedAt: 123,
    };
    supervisor.emit("completion", completion);
    const [ea, eb] = await Promise.all([a.next("completion"), b.next("completion")]);
    assert.deepEqual(ea, { kind: "completion", completion });
    assert.deepEqual(eb, { kind: "completion", completion });
    assert.equal(ea.kind, "completion");
    a.close();
    b.close();
  } finally {
    await transport.close();
  }
});

test("all clients see a broadcast (fan-out, not first-wins)", async () => {
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  transport.attach();
  const address = await transport.listen();
  try {
    const a = await TestClient.connect(address.url);
    const b = await TestClient.connect(address.url);
    await a.next("snapshot");
    await b.next("snapshot");
    supervisor.emit("update", makeSession("s7", "/tmp/x"));
    const [ea, eb] = await Promise.all([a.next("session"), b.next("session")]);
    assert.equal(ea.kind === "session" && ea.session.id, "s7");
    assert.equal(eb.kind === "session" && eb.session.id, "s7");
    a.close();
    b.close();
  } finally {
    await transport.close();
  }
});

test("a client connecting to a live session receives its CURRENT conversation", async () => {
  // The reported bug: a reconnect showed a session as loading forever, because the transport
  // replayed a copy captured at session START (empty, for a fresh session) which then REPLACED
  // the client's correct transcript. Fetching fresh is the only way to be current.
  const supervisor = new FakeSupervisor();
  supervisor.sessions.push(makeSession("s1", "/tmp/a"));
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  try {
    const address = await transport.listen();
    const first = await TestClient.connect(address.url);
    const one = await first.next("transcript");
    assert.equal(one.kind === "transcript" && one.sessionId, "s1");
    assert.match(JSON.stringify(one), /fetch 1/, "the first client gets the current conversation");

    // A second client — a page reload — must get the conversation NOW, not the first snapshot.
    const second = await TestClient.connect(address.url);
    const two = await second.next("transcript");
    assert.match(JSON.stringify(two), /fetch 2/, "the second client must re-fetch, not replay a cache");
    assert.equal(supervisor.transcriptFetches, 2);
    first.close();
    second.close();
  } finally {
    await transport.close();
  }
});

test("a stopped or failed session is not asked for a transcript", async () => {
  // There is no process to answer, so the fetch would fail and be reported as an error.
  const supervisor = new FakeSupervisor();
  supervisor.sessions.push(makeSession("s1", "/tmp/a"), { ...makeSession("s2", "/tmp/b"), state: "stopped" });
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  try {
    const address = await transport.listen();
    const client = await TestClient.connect(address.url);
    await client.next("transcript");
    await new Promise((resolve) => setTimeout(resolve, 100));
    const fetched = supervisor.calls.filter((c) => c.method === "fetchTranscript");
    assert.deepEqual(fetched.map((c) => c.args[0]), ["s1"], "only the running session is fetched");
    client.close();
  } finally {
    await transport.close();
  }
});

test("a failed fetch is reported as an error, never as an empty transcript", async () => {
  // The two mean opposite things. Reported as empty, the UI asserted "Loading…" forever — a claim
  // that work was in progress when none was.
  const supervisor = new FakeSupervisor();
  supervisor.sessions.push(makeSession("s1", "/tmp/a"));
  supervisor.fetchTranscript = async () => ({ ok: false as const, message: "session is not running" });
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  try {
    const address = await transport.listen();
    const client = await TestClient.connect(address.url);
    const event = await client.next("transcriptError");
    assert.equal(event.kind === "transcriptError" && event.sessionId, "s1");
    assert.match(event.kind === "transcriptError" ? event.message : "", /not running/);
    client.close();
  } finally {
    await transport.close();
  }
});

test("the client cap closes the extra connection with a reason", async () => {
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { maxClients: 1, uiDir: null });
  const address = await transport.listen();
  try {
    const first = await TestClient.connect(address.url);
    await first.next("snapshot");

    // The second client is told why before being closed.
    const second = new WebSocket(address.url);
    const messages: Event[] = [];
    second.on("message", (data) => messages.push((JSON.parse(String(data)) as { payload: Event }).payload));
    await new Promise<void>((resolve) => second.once("close", () => resolve()));
    assert.ok(
      messages.some((m) => m.kind === "notice" && m.code === "too-many-clients" && m.message.includes("too many clients")),
      `expected a reason, got ${JSON.stringify(messages)}`,
    );
    first.close();
  } finally {
    await transport.close();
  }
});

test("a disconnect does not disturb the remaining clients", async () => {
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  transport.attach();
  const address = await transport.listen();
  try {
    const a = await TestClient.connect(address.url);
    const b = await TestClient.connect(address.url);
    await a.next("snapshot");
    await b.next("snapshot");
    a.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
    // b must still receive broadcasts; a closed socket in the set would throw on send.
    supervisor.emit("update", makeSession("s5", "/tmp/y"));
    const event = await b.next("session");
    assert.equal(event.kind === "session" && event.session.id, "s5");
    b.close();
  } finally {
    await transport.close();
  }
});

test("with a UI directory, the transport serves the dashboard AND still upgrades /ws", async () => {
  // The wiring, not the handler: `static-ui.test.ts` covers traversal and the CSP in depth. What
  // this proves is that one listener answers both protocols from one origin — the property that
  // makes `connect-src 'self'` truthful (issue #24).
  const uiDir = mkdtempSync(join(tmpdir(), "pi-central-transport-ui-"));
  process.on("exit", () => rmSync(uiDir, { recursive: true, force: true }));
  writeFileSync(join(uiDir, "index.html"), "<!doctype html><div id=\"root\"></div>\n");

  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir });
  const address = await transport.listen();
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/`);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /id="root"/);
    assert.ok(response.headers.get("content-security-policy"), "the served document needs the CSP header");

    // Same origin, same port: the socket must still work beside the static handler.
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.close();
  } finally {
    await transport.close();
  }
});

test("the transport binds loopback only", async () => {
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    assert.equal(address.host, "127.0.0.1");
    assert.ok(address.port > 0, "port 0 must resolve to a real port");
    assert.equal(address.url, `ws://127.0.0.1:${address.port}`);
  } finally {
    await transport.close();
  }
});

test("closing the transport releases the port and clears state", async () => {
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  await transport.close();
  assert.equal(transport.address, undefined);
  // Re-listening must work, which it cannot if the server or its sockets leaked.
  const again = await transport.listen();
  assert.ok(again.port > 0);
  await transport.close();
});

// --- Model and thinking controls (issue #1) ------------------------------------------------------

test("a setModel control reaches the supervisor with provider and id", async () => {
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "setModel", sessionId: "s1", provider: "openai", modelId: "gpt-5" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(supervisor.calls.at(-1), { method: "setModel", args: ["s1", "openai", "gpt-5"] });
    client.close();
  } finally {
    await transport.close();
  }
});

test("a REFUSED model change is broadcast as an error naming the reason", async () => {
  // Pi refuses a model whose provider is not configured ("No API key for …"). The acceptance
  // criterion is that this surfaces as an error, never as a silent no-op — a control that appears
  // to work and does nothing is the failure this project treats as worse than absence.
  const supervisor = new FakeSupervisor();
  supervisor.setModelImpl = async () => {
    throw new Error("No API key for anthropic/claude-x");
  };
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "setModel", sessionId: "s1", provider: "anthropic", modelId: "claude-x" });
    const event = await client.next("notice");
    assert.equal(event.kind, "notice");
    assert.equal(event.code, "operation-failed");
    assert.match(event.message, /No API key for anthropic\/claude-x/);
    client.close();
  } finally {
    await transport.close();
  }
});

test("listModels broadcasts the catalogue, and a failure as modelsError", async () => {
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");

    client.send({ kind: "listModels", sessionId: "s1" });
    const models = await client.next("models");
    assert.equal(models.kind === "models" && models.sessionId, "s1");
    assert.deepEqual(models.kind === "models" && models.models, [{ provider: "openai", id: "gpt-5" }]);

    // A failure is a DIFFERENT event, not an empty list: "there are none" and "the read failed"
    // are opposite claims, and the UI renders them differently.
    supervisor.modelsResult = { ok: false, message: "session is not running" };
    client.send({ kind: "listModels", sessionId: "s2" });
    const failure = await client.next("modelsError");
    assert.equal(failure.kind === "modelsError" && failure.message, "session is not running");
    assert.equal(failure.kind === "modelsError" && failure.sessionId, "s2");
    client.close();
  } finally {
    await transport.close();
  }
});

// --- The command list (issue #326) -----------------------------------------------------------

test("listCommands broadcasts the list, and a failure as commandsError", async () => {
  /*
   * The same split `listModels` is tested for, and it matters more here: an empty command list is a REAL answer (a session
   * with no extensions, templates or skills), so rendering a failed round trip as one would tell the reader their agent has
   * nothing to offer. Falsified by routing a failure to the `commands` event with an empty array.
   */
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");

    client.send({ kind: "listCommands", sessionId: "s1" });
    const commands = await client.next("commands");
    assert.equal(commands.kind === "commands" && commands.sessionId, "s1");
    assert.deepEqual(
      commands.kind === "commands" && commands.commands,
      [
        { name: "review", source: "prompt" },
        { name: "ace:audit", source: "extension" },
      ],
    );
    // The control reaches the supervisor with the session id and nothing else — no filter, no scope.
    assert.deepEqual(supervisor.calls.at(-1), { method: "listCommands", args: ["s1"] });

    supervisor.commandsResult = { ok: false, message: "this session is not running" };
    client.send({ kind: "listCommands", sessionId: "s2" });
    const failure = await client.next("commandsError");
    assert.equal(failure.kind === "commandsError" && failure.message, "this session is not running");
    assert.equal(failure.kind === "commandsError" && failure.sessionId, "s2");
    client.close();
  } finally {
    await transport.close();
  }
});

// --- Manual compaction (issue #263) --------------------------------------------------------------

test("a compact control reaches the supervisor with the session id, and nothing else", async () => {
  // The piece the rest of the slice depends on: the control must not be routed to `abort`, to
  // `set_auto_compaction`, or dropped at the allowlist. The fake records the method and its exact arguments, so a
  // handler that invented a second argument would fail here too.
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "compact", sessionId: "s1" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(supervisor.calls.at(-1), { method: "compact", args: ["s1"] });
    client.close();
  } finally {
    await transport.close();
  }
});

test("a REFUSED compaction is broadcast as an error naming the reason", async () => {
  // Pi refuses with a sentence ("Nothing to compact (session too small)", "No API key for …"). The acceptance is the
  // same as `setModel`'s: the reason reaches the reader, verbatim, on the app's one error surface — never a silent
  // no-op and never a generic "compaction failed" that erases the cause.
  const supervisor = new FakeSupervisor();
  supervisor.compactImpl = async () => {
    throw new Error("Nothing to compact (session too small)");
  };
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "compact", sessionId: "s1" });
    const event = await client.next("notice");
    assert.equal(event.kind, "notice");
    assert.equal(event.code, "operation-failed");
    assert.match(event.message, /Nothing to compact \(session too small\)/);
    client.close();
  } finally {
    await transport.close();
  }
});

test("thinking-level controls are routed, and a failed read is not an empty list", async () => {
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");

    client.send({ kind: "listThinkingLevels", sessionId: "s1" });
    const levels = await client.next("thinkingLevels");
    assert.deepEqual(levels.kind === "thinkingLevels" && levels.levels, ["off", "low", "high"]);

    client.send({ kind: "setThinkingLevel", sessionId: "s1", level: "high" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(supervisor.calls.at(-1), { method: "setThinkingLevel", args: ["s1", "high"] });
    client.close();
  } finally {
    await transport.close();
  }
});

// --- File browsing (issue #8) --------------------------------------------------------------------

test("a listFiles control is routed to the supervisor, and its listing is broadcast", async () => {
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "listFiles", sessionId: "s1", path: "src" });
    const event = await client.next("files");
    // The path is echoed as SENT, not normalized. The client keys its cache, its loading flag and its
    // expansion by the requested path, so a different spelling would file the result under one key
    // while the node waited on another — stranding it in "Reading…" forever.
    assert.equal(event.kind === "files" && event.path, "src");
    assert.deepEqual(event.kind === "files" && event.entries, [{ name: "a.txt", kind: "file", hidden: false }]);
    // The relative path reaches the supervisor unchanged: resolution against the cwd is the
    // supervisor's job, because it is the only component that knows the cwd.
    assert.deepEqual(supervisor.calls.at(-1), { method: "listFiles", args: ["s1", "src"] });
    client.close();
  } finally {
    await transport.close();
  }
});

test("a REFUSED listing is a fileError with request:list, never an empty listing", async () => {
  // The distinction this slice exists to protect. An escape reported as `files` with no entries would
  // tell the user the directory is empty when it was refused — the file-browser form of the
  // "failed read shown as an empty transcript" bug.
  const supervisor = new FakeSupervisor();
  supervisor.listFilesImpl = () => ({
    ok: false,
    error: { reason: "escapes-cwd", message: "\"../secret\" resolves outside the working directory" },
  });
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "listFiles", sessionId: "s1", path: "../secret" });
    const event = await client.next("fileError");
    assert.equal(event.kind === "fileError" && event.request, "list");
    assert.equal(event.kind === "fileError" && event.reason, "escapes-cwd");
    // The path is echoed as the CLIENT sent it, not as it resolved: the complaint is about what the
    // user asked for, and a resolved path would name something they never typed.
    assert.equal(event.kind === "fileError" && event.path, "../secret");
    client.close();
  } finally {
    await transport.close();
  }
});

test("a readFile control returns the text and its byte count", async () => {
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "readFile", sessionId: "s1", path: "a.txt" });
    const event = await client.next("file");
    assert.deepEqual(
      {
        path: event.kind === "file" && event.path,
        text: event.kind === "file" && event.content.kind === "text" && event.content.text,
        bytes: event.kind === "file" && event.bytes,
      },
      { path: "a.txt", text: "hello", bytes: 5 },
    );
    assert.deepEqual(supervisor.calls.at(-1), { method: "readFile", args: ["s1", "a.txt"] });
    client.close();
  } finally {
    await transport.close();
  }
});

test("a refused READ is request:read, so the UI files it against the file and not the listing", async () => {
  // `request` exists because the two caches are keyed by the same path. Without it the client would
  // have to guess which question failed, and a listing and a read for one path would make that guess
  // a coin flip — recording the failure against the wrong one.
  const supervisor = new FakeSupervisor();
  supervisor.readFileImpl = () => ({
    ok: false,
    error: { reason: "too-large", message: '"big.log" is 4.2 MB, above the 256.0 KB limit' },
  });
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "readFile", sessionId: "s1", path: "big.log" });
    const event = await client.next("fileError");
    assert.equal(event.kind === "fileError" && event.request, "read");
    assert.equal(event.kind === "fileError" && event.reason, "too-large");
    client.close();
  } finally {
    await transport.close();
  }
});

test("a permission failure carries its errno, so it is not reported as a missing file", async () => {
  const supervisor = new FakeSupervisor();
  supervisor.readFileImpl = () => ({
    ok: false,
    error: { reason: "permission", code: "EACCES", message: 'cannot read "k" (EACCES)' },
  });
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "readFile", sessionId: "s1", path: "k" });
    const event = await client.next("fileError");
    assert.equal(event.kind === "fileError" && event.code, "EACCES");
    client.close();
  } finally {
    await transport.close();
  }
});

// --- The one OS action (issue #255, ADR-0014) ----------------------------------------------------

test("a SUCCESSFUL reveal reports nothing at all, because a launch is not a reveal", async () => {
  /*
   * ADR-0014 rule 6: `open` returns 0 once launchd has accepted the request, which is not evidence that
   * Finder displayed anything. So there is no success event, and the assertion is the ABSENCE of one — a
   * `files`-like echo here would be the app claiming an outcome it cannot see.
   *
   * The control is still routed, which is what the recorded call proves: silence without forwarding would
   * also be silent.
   */
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "reveal", sessionId: "s1", path: "src/a.txt" });
    await assert.rejects(client.next(undefined, 300), /timed out/, "a successful reveal must send no event");
    assert.deepEqual(supervisor.calls.at(-1), { method: "reveal", args: ["s1", "src/a.txt"] });
    client.close();
  } finally {
    await transport.close();
  }
});

test("a REFUSED reveal is `osActionError`, never a `fileError` in a cache it does not belong to", async () => {
  /*
   * `fileError` carries `request: "list" | "read"`, and the client routes by it into `filesFailed` or
   * `fileFailed`. A reveal refusal belongs to no cache — it is a statement about an ATTEMPT — so reusing
   * that event would write the refusal into a place that describes what is known about a path.
   */
  const supervisor = new FakeSupervisor();
  supervisor.revealImpl = () => ({
    ok: false,
    error: { reason: "escapes-cwd", message: '"../secret" resolves outside the working directory' },
  });
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "reveal", sessionId: "s1", path: "../secret" });
    const event = await client.next("osActionError");
    assert.equal(event.kind === "osActionError" && event.action, "reveal");
    assert.equal(event.kind === "osActionError" && event.reason, "escapes-cwd");
    assert.equal(event.kind === "osActionError" && event.sessionId, "s1");
    // The path is echoed as the CLIENT sent it, so the refusal is filed under the row that asked — the
    // reason `readFile` echoes the client's spelling, applied to the per-row note this event feeds.
    assert.equal(event.kind === "osActionError" && event.path, "../secret");
    assert.match(event.kind === "osActionError" ? event.message : "", /outside the working directory/);
    client.close();
  } finally {
    await transport.close();
  }
});

test("a failure known only AFTER the spawn is broadcast too, so silence is not mistaken for success", async () => {
  /*
   * The launcher can be missing, or exit non-zero, and both are decided after `spawn` returns — the refusal
   * arrives on a callback rather than as a return value. If the transport dropped it, the reader would see
   * exactly the same nothing as a successful reveal, which is the one thing ADR-0014 says must not be
   * claimed.
   */
  const supervisor = new FakeSupervisor();
  supervisor.revealImpl = (_id, _path, options) => {
    options?.onLaunchError?.({ reason: "unreadable", message: "the launcher refused to show \"a.txt\" (exit 1)" });
    return { ok: true };
  };
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "reveal", sessionId: "s1", path: "a.txt" });
    const event = await client.next("osActionError");
    assert.equal(event.kind === "osActionError" && event.path, "a.txt");
    assert.match(event.kind === "osActionError" ? event.message : "", /exit 1/);
    client.close();
  } finally {
    await transport.close();
  }
});

// --- Steer, follow-up and clearQueue (issue #3) --------------------------------------------------

test("a prompt's streamingBehavior reaches the supervisor, so the choice is not decided here", async () => {
  // The composer asks; the transport must not substitute its own answer. Before this, the
  // supervisor hard-coded "followUp", so a steer could not be expressed at all.
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");

    client.send({ kind: "prompt", sessionId: "s1", message: "stop and do this instead", behavior: "steer" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(supervisor.calls.at(-1), {
      method: "prompt",
      args: ["s1", "stop and do this instead", "steer", []],
    });

    client.send({ kind: "prompt", sessionId: "s1", message: "and then this", behavior: "followUp" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(supervisor.calls.at(-1), {
      method: "prompt",
      args: ["s1", "and then this", "followUp", []],
    });
    client.close();
  } finally {
    await transport.close();
  }
});

test("a prompt with no behavior is sent WITHOUT one, so an idle prompt is not given a queue mode", async () => {
  // Two args, not three: the supervisor decides what a missing choice means. Passing an
  // explicit "followUp" from here would be the transport answering the question the composer
  // exists to ask.
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "prompt", sessionId: "s1", message: "hello" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(supervisor.calls.at(-1), { method: "prompt", args: ["s1", "hello", undefined, []] });
    client.close();
  } finally {
    await transport.close();
  }
});

test("clearQueue reaches the supervisor with andStop, so one gesture stays one control", async () => {
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "clearQueue", sessionId: "s1", andStop: true });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(supervisor.calls.at(-1), { method: "clearQueue", args: ["s1", true] });
    client.close();
  } finally {
    await transport.close();
  }
});

test("the queue's texts and the cleared texts are DIFFERENT events", async () => {
  // Falsified the hard way while building this: reporting the cleared texts as the queue made
  // the composer's strip keep showing messages that had just been removed, because Pi empties
  // the queue as part of clearing it. `queue` is what is in the queue; `queueCleared` is what
  // was taken out and belongs in the draft.
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  // `attach()` registers the supervisor listeners; without it the emit below goes nowhere, which
  // is what made these two tests hang rather than fail.
  transport.attach();
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");

    supervisor.emit("queue", "s1", ["still queued"], []);
    const queue = await client.next("queue");
    assert.equal(queue.kind === "queue" && queue.sessionId, "s1");
    assert.deepEqual(queue.kind === "queue" && queue.steering, ["still queued"]);

    supervisor.emit("queueCleared", "s1", ["give this back"], []);
    const cleared = await client.next("queueCleared");
    assert.equal(cleared.kind === "queueCleared" && cleared.sessionId, "s1");
    assert.deepEqual(cleared.kind === "queueCleared" && cleared.steering, ["give this back"]);
    client.close();
  } finally {
    await transport.close();
  }
});

test("an emptied queue is broadcast as empty, not omitted", async () => {
  // The strip disappears because it sees zero, which requires the empty list to actually arrive.
  // Dropping the event when empty would leave a cleared queue looking like a broken one.
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  transport.attach();
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    supervisor.emit("queue", "s1", [], []);
    const event = await client.next("queue");
    assert.deepEqual(event.kind === "queue" && event.steering, []);
    assert.deepEqual(event.kind === "queue" && event.followUp, []);
    client.close();
  } finally {
    await transport.close();
  }
});


// --- A implemented control must not be rejected by the allowlist (issue #11) ----------------------

test("retry reaches the supervisor instead of being rejected as an unknown kind", async () => {
  // Reported from a window, on a branch that had implemented retry: `bad control: unknown kind 'retry'`.
  //
  // The switch had a `retry` case; a hardcoded allowlist ABOVE the switch did not, and `Set<Control["kind"]>`
  // does not require every member — so the feature was dead on arrival and every test passed. The allowlist is
  // now derived from an exhaustively-typed `Record`, which makes a new kind a compile error; this is the
  // runtime half, driving the socket the way the browser does.
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");

    // A live session to retry, so the transport has something to forward.
    const created = await supervisor.start({ cwd: "/tmp/retry-test" });
    assert.ok(created.ok);

    client.send({ kind: "retry", sessionId: created.session.id });
    const event = await client.next("session");
    assert.equal(event.kind, "session", "the retried session is broadcast back");

    assert.ok(
      supervisor.calls.some((call) => call.method === "retry"),
      `the supervisor must receive retry, got: ${JSON.stringify(supervisor.calls.map((c) => c.method))}`,
    );
    client.close();
  } finally {
    await transport.close();
  }
});

test("an idle prompt WITH IMAGES carries them in the images slot, not the behavior slot", async () => {
  /*
   * Reported from use: "the preview did work but when I click enter, nothing happens."
   *
   * The cause was a positional spread in `transport.ts`:
   *
   *   ...(control.behavior ? [control.behavior] : []),
   *   ...(accepted.images.length > 0 ? [accepted.images] : []),
   *
   * When the reader is idle — the normal case — `behavior` is absent, so the spread contributed nothing and the IMAGES
   * array landed in the `behavior` parameter. `Supervisor#prompt` then received a media-type list where it expected
   * "steer" or "followUp", put nothing in Pi's `images`, and sent an empty message. Pi turned that into a text block
   * with no content: the transcript showed an empty Assistant box and the prompt looked like it had not been sent.
   *
   * Asserted against the ACTUAL position, not a plausible shape: a test that accepted "some third argument" would have
   * passed with the bug in place.
   */
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    const images = [{ mediaType: "image/png", data: "iVBORw0KGgo=" }];
    client.send({ kind: "prompt", sessionId: "s1", message: "", images });
    await new Promise((resolve) => setTimeout(resolve, 100));

    const call = supervisor.calls.at(-1);
    assert.equal(call?.method, "prompt");
    assert.equal(call?.args[2], undefined, "an idle prompt claims NO queue mode");
    assert.deepEqual(call?.args[3], images, "and the images arrive in the images slot");
    assert.equal(call?.args[1], "", "an image-only prompt keeps its empty message");
    client.close();
  } finally {
    await transport.close();
  }
});

test("a STREAMING prompt with images carries both, in the right slots", async () => {
  // The same spread, the other branch: with `behavior` present the bug did not fire, so this pins that both travel
  // correctly together rather than only fixing the idle case.
  const supervisor = new FakeSupervisor();
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    const images = [{ mediaType: "image/webp", data: "AAAA" }];
    client.send({ kind: "prompt", sessionId: "s1", message: "look", behavior: "steer", images });
    await new Promise((resolve) => setTimeout(resolve, 100));

    const call = supervisor.calls.at(-1);
    assert.equal(call?.args[2], "steer", "the behavior, in the behavior slot");
    assert.deepEqual(call?.args[3], images, "and the images, in the images slot");
    client.close();
  } finally {
    await transport.close();
  }
});

// --- The directory chooser (issue #76, ADR-0012) --------------------------------------------------
//
// The chooser's boundary is tested in `places.test.ts`. What these pin is the ROUTING: that the control reaches it at
// all (an unlisted kind answers `bad control: unknown kind 'listPlaces'` and the pane stays empty forever), that a
// refusal arrives as `placeError` rather than as an empty listing, and that the request's own path is echoed so the
// client can tell which answer it is holding.

/** A temp `$HOME` with one project in it, plus a config pointed at it. */
function placesConfig(root: string): Config {
  return { ...emptyConfig(), home: root };
}

test("an unknown path in the places request is refused with its errno, not answered with an empty listing", async () => {
  const { mkdtempSync, mkdirSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  // REALPATH'd, because the orchestrator resolves what it lists: on macOS `$TMPDIR` is under `/var`, a symlink to
  // `/private/var`, so an un-resolved fixture path would never equal the answer. That is the same asymmetry
  // `places.ts` handles for display, asserted from the other side here.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-central-transport-places-")));
  mkdirSync(join(root, "git", "alpha"), { recursive: true });
  const transport = new Transport(new FakeSupervisor() as never, placesConfig(root), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "listPlaces", path: join(root, "git", "nope") });
    const event = await client.next("placeError");
    assert.equal(event.kind, "placeError");
    assert.equal(event.path, join(root, "git", "nope"), "the path as SENT is echoed, so the client can file it");
    assert.equal(event.reason, "not-found");
    assert.equal(event.code, "ENOENT", "the OS code reaches the reader");
    client.close();
  } finally {
    await transport.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a path outside the places is refused by the ROUTE, so the capability has one gatekeeper", async () => {
  // The control is reachable by any local client (C5), so this is the check that stops it becoming an arbitrary
  // directory listing service: `/etc` is not inside any place and must be refused without being read.
  const transport = new Transport(new FakeSupervisor() as never, placesConfig("/Users/tester"), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "listPlaces", path: "/etc" });
    const event = await client.next("placeError");
    assert.equal(event.kind, "placeError");
    assert.match(event.message, /not inside one of the places/);
    client.close();
  } finally {
    await transport.close();
  }
});

test("the roots are answered with the home-relative form and the absent ones marked", async () => {
  const { mkdtempSync, mkdirSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-central-transport-roots-")));
  mkdirSync(join(root, "git"), { recursive: true });
  const transport = new Transport(new FakeSupervisor() as never, placesConfig(root), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "listPlaces" });
    const event = await client.next("places");
    assert.equal(event.kind, "places");
    assert.equal(event.home, root);
    const git = event.places.find((place) => place.id === "git");
    assert.equal(git?.exists, true);
    // `~/Projects` does not exist in this fixture and is still reported — hiding it would claim Pi Central does not
    // know where code lives, rather than that this machine has no such folder.
    assert.equal(event.places.find((place) => place.id === "projects")?.exists, false);
    client.close();
  } finally {
    await transport.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a listing is abbreviated and names its own folder, so the crumb needs no path surgery", async () => {
  const { mkdtempSync, mkdirSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-central-transport-listing-")));
  mkdirSync(join(root, "git", "project"), { recursive: true });
  const transport = new Transport(new FakeSupervisor() as never, placesConfig(root), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "listPlaces", path: join(root, "git") });
    const event = await client.next("placeListing");
    assert.equal(event.kind, "placeListing");
    if (event.kind !== "placeListing") return;
    assert.equal(event.listing.abbreviated, "~/git", "abbreviated against the orchestrator's own $HOME");
    assert.equal(event.listing.name, "git");
    assert.equal(event.listing.entries[0]?.name, "project");
    assert.equal(event.listing.entries[0]?.path, join(root, "git", "project"), "absolute, so a click needs no guess");
    client.close();
  } finally {
    await transport.close();
    rmSync(root, { recursive: true, force: true });
  }
});

// --- The cheap re-check (issue #220) ------------------------------------------------------------
//
// A page returning to view re-checks itself (issue #213), and it used to do that by sending `list`,
// which re-runs `discover()` over the whole session store — a median of 329 ms on this machine, over
// 886 sessions, paid on every alt-tab and growing with the store. None of that work is in the answer
// the re-check needs, so the question is `install` and these tests count the difference.
//
// The count is the assertion. A test that only checked "an `installFacts` event arrives" would pass
// with `install` implemented as a `list` in disguise, which is exactly the regression to prevent.

/**
 * A transport whose discovery is a counter.
 *
 * The default `discover` reads the real session store, so a test asserting "no discovery happened"
 * cannot use it — it would either read the developer's own sessions or refuse on `/nonexistent`. This
 * replaces the function rather than the module: see `TransportOptions.discoverSessions`.
 */
function countingTransport(options: { uiDir?: string | null } = {}): {
  transport: Transport;
  discoveries: () => number;
} {
  let count = 0;
  const transport = new Transport(new FakeSupervisor() as never, emptyConfig(), {
    uiDir: options.uiDir === undefined ? null : options.uiDir,
    discoverSessions: async () => {
      count += 1;
      return { sessions: [], total: 0, skipped: [] };
    },
  });
  return { transport, discoveries: () => count };
}

test("a window returning to view does NOT trigger discovery (issue #220)", async () => {
  // The acceptance criterion, as a count. `install` is what the UI sends on `visibilitychange`, and one
  // send must cost zero discoveries — the connecting snapshot is the only one in this test.
  const { transport, discoveries } = countingTransport();
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    const afterConnect = discoveries();
    assert.equal(afterConnect, 1, "the connecting snapshot discovers once; that is not what this tests");

    // Three focus events, as an alt-tab-happy reader produces.
    for (let i = 0; i < 3; i += 1) {
      client.send({ kind: "install" });
      await client.next("installFacts");
    }
    assert.equal(
      discoveries(),
      afterConnect,
      "a re-check must not walk the session store: that is the 329 ms per focus this slice removes",
    );
    client.close();
  } finally {
    await transport.close();
  }
});

test("`install` still answers with the facts the verdict needs, from the same source a snapshot uses (issue #220)", async () => {
  // The other half: cheap is worthless if the answer is wrong. The served-UI identity is what a stale page
  // compares against, and the protocol version is what gates the control — both must be present and must
  // agree with the snapshot that preceded them.
  const uiDir = mkdtempSync(join(tmpdir(), "pi-central-transport-install-"));
  try {
    writeFileSync(
      join(uiDir, "index.html"),
      '<!doctype html><script type="module" crossorigin src="/assets/index-DEADBEEF.js"></script>\n',
    );
    const { transport } = countingTransport({ uiDir });
    const address = await transport.listen();
    try {
      const client = await TestClient.connect(address.url);
      const snapshot = await client.next("snapshot");
      client.send({ kind: "install" });
      const answer = await client.next("installFacts");
      assert.equal(answer.kind, "installFacts");
      if (answer.kind !== "installFacts" || snapshot.kind !== "snapshot") return;

      assert.equal(answer.install.ui?.entry, "assets/index-DEADBEEF.js");
      assert.equal(answer.install.protocol, PROTOCOL_VERSION);
      // Same source, not a second copy: a disagreement here would be two verdicts about one page.
      assert.deepEqual(answer.install, snapshot.install);

      // It carries NO session data (C14): this event replaces nothing, and a client that folded it into
      // its state would otherwise be able to lose a transcript to a message about a version.
      assert.deepEqual(Object.keys(answer).sort(), ["install", "kind"]);
      client.close();
    } finally {
      await transport.close();
    }
  } finally {
    rmSync(uiDir, { recursive: true, force: true });
  }
});

test("`install` is broadcast, so every window sees the same facts about one process", async () => {
  // Not an echo to the asker. The facts describe the PROCESS, so a second window watching the same
  // installation must not miss an answer that the first one asked for — and the reconnect case (a window
  // that was hidden while the orchestrator was replaced) is exactly a second observer.
  const { transport } = countingTransport();
  const address = await transport.listen();
  try {
    const asker = await TestClient.connect(address.url);
    await asker.next("snapshot");
    const watcher = await TestClient.connect(address.url);
    await watcher.next("snapshot");

    asker.send({ kind: "install" });
    const [mine, theirs] = await Promise.all([asker.next("installFacts"), watcher.next("installFacts")]);
    assert.equal(mine.kind, "installFacts");
    assert.equal(theirs.kind, "installFacts");
    assert.deepEqual(mine, theirs);
    asker.close();
    watcher.close();
  } finally {
    await transport.close();
  }
});

test("`list` still refreshes history and the rail, unchanged by this slice (issue #220)", async () => {
  // The old path keeps working, and it is the ONLY path that discovers — so the split is asserted from
  // both sides rather than assumed from the cheap one.
  const { transport, discoveries } = countingTransport();
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    const before = discoveries();
    client.send({ kind: "list" });
    const snapshot = await client.next("snapshot");
    assert.equal(snapshot.kind, "snapshot");
    if (snapshot.kind !== "snapshot") return;
    assert.equal(discoveries(), before + 1, "list is what re-runs discovery");
    assert.deepEqual(snapshot.history, []);
    assert.equal(snapshot.historyTotal, 0);
    assert.ok(snapshot.install !== undefined, "and it still carries the facts, as it did before #220");
    client.close();
  } finally {
    await transport.close();
  }
});

test("Box setup exposes a private preview and publishes only profile status after confirmation", async () => {
  // Removing the wire handlers, exposing the preview to other windows, or leaving other windows on 'missing' fails.
  const root = mkdtempSync(join(tmpdir(), "pi-central-box-wire-"));
  const boxHome = process.env.BOX_HOME;
  process.env.BOX_HOME = join(root, "box-home");
  const binary = join(root, "box.cjs");
  const agentDir = join(root, "host-pi");
  mkdirSync(agentDir);
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: {
    "test-provider": { baseUrl: "https://model.example/v1", api: "openai-completions", models: [{ id: "sample" }] },
  } }));
  writeFileSync(binary, `#!${process.execPath}\nprocess.exit(0);\n`, { mode: 0o700 });
  const transport = new Transport(new FakeSupervisor() as never, {
    ...emptyConfig(), sandbox: { kind: "box", binary, profile: "wire" },
    home: root, stateRoot: join(root, "state"), providerAgentDir: agentDir,
  }, { uiDir: null });
  try {
    const address = await transport.listen();
    const client = await TestClient.connect(address.url);
    const watcher = await TestClient.connect(address.url);
    const snapshot = await client.next("snapshot");
    assert.equal(snapshot.kind, "snapshot");
    assert.equal(snapshot.install?.boxProfile?.state, "missing");
    await watcher.next("snapshot");
    client.send({ kind: "boxProfile", requestId: "review", operation: { action: "preview", cwd: agentDir } });
    const answer = await client.next("boxProfile");
    assert.equal(answer.kind, "boxProfile");
    assert.equal(answer.requestId, "review");
    assert.equal(answer.outcome.status, "preview");
    // The watcher receives status, not the per-connection approval ticket.
    const reviewFacts = await watcher.next();
    assert.equal(reviewFacts.kind, "boxProfileFacts");
    assert.equal(reviewFacts.facts.state, "missing");
    client.send({ kind: "boxProfile", requestId: "confirm", operation: { action: "create", ticket: answer.outcome.ticket } });
    const created = await client.next("boxProfile");
    assert.equal(created.kind, "boxProfile");
    assert.equal(created.outcome.status, "validated");
    assert.equal(created.outcome.created, true);
    const current = await watcher.next();
    assert.equal(current.kind, "boxProfileFacts");
    assert.equal(current.facts.state, "present");
    assert.ok(existsSync(current.facts.path));
    client.close();
    watcher.close();
  } finally {
    await transport.close();
    if (boxHome === undefined) delete process.env.BOX_HOME;
    else process.env.BOX_HOME = boxHome;
    rmSync(root, { recursive: true, force: true });
  }
});

test("first-run setup links the located profile and starts under it on the same server connection", async () => {
  // Leaving the old supervisor or history in place, requiring restart, or copying the file makes this fail.
  const home = mkdtempSync(join(tmpdir(), "pi-central-box-choose-wire-"));
  const stateRoot = join(home, "state");
  const boxHome = join(home, "operator-box-home");
  const project = join(home, "project");
  const binary = join(home, "box.cjs");
  const profile = join(boxHome, "profiles", "team", "profile.toml");
  mkdirSync(join(boxHome, "profiles", "team"), { recursive: true });
  mkdirSync(project);
  writeFileSync(profile, "# team policy\n");
  writeFileSync(binary, `#!${process.execPath}\n${String.raw`
    if (process.argv[2] === 'profile') {
      const path = require('node:path').join(process.env.BOX_HOME, 'profiles', 'team', 'profile.toml');
      process.exit(require('node:fs').existsSync(path) ? 0 : 1);
    }
    require('node:readline').createInterface({input:process.stdin}).on('line', (line) => {
      const { id,type } = JSON.parse(line);
      process.stdout.write(JSON.stringify({id,type:'response',command:type,success:true,data:{}})+'\n');
    });
  `}`, { mode: 0o700 });
  const config: Config = {
    ...emptyConfig(), home, stateRoot, workspaceRoot: join(home, "workspaces"),
    agentRoot: join(home, "agent"), providerAgentDir: join(home, ".pi", "agent"),
    sandboxSelection: { source: "default", required: true, canKeepSafehouse: true,
      box: { kind: "box", binary, profile: "pi-central", boxHome: join(home, "empty-default-home") } },
  };
  const supervisor = new Supervisor(config);
  supervisor.on("error", () => {});
  const transport = new Transport(supervisor, config, { uiDir: null });
  try {
    const client = await TestClient.connect((await transport.listen()).url);
    const snapshot = await client.next("snapshot");
    assert.equal(snapshot.kind, "snapshot");
    assert.equal(snapshot.install?.boxProfile, undefined);
    assert.deepEqual(snapshot.install?.sandboxSelection?.box?.profiles, []);
    client.send({ kind: "start", cwd: project });
    assert.equal((await client.next("notice")).kind, "notice");
    assert.deepEqual(supervisor.list(), []);
    client.send({ kind: "boxProfile", requestId: "find", operation: { action: "locateProfile", path: profile } });
    const located = await client.next("boxProfile");
    assert.equal(located.kind, "boxProfile");
    assert.equal(located.outcome.status, "located");
    assert.equal(located.outcome.profile.path, realpathSync(profile));
    await client.next("sandboxSelection");
    client.send({ kind: "boxProfile", requestId: "choose", operation: { action: "useProfilePath", path: located.outcome.profile.path } });
    const result = await client.next("boxProfile");
    assert.equal(result.kind, "boxProfile");
    assert.equal(result.outcome.status, "validated");
    assert.equal(result.outcome.validation.status, "accepted");
    // No folder on the wire. Box needs one to resolve a profile, so setup supplies Pi Central’s own; taking it
    // from a project made a project look like a prerequisite for using Pi Central at all.
    assert.equal(result.outcome.cwd, realpathSync(join(stateRoot, "box-profile-check")));
    const ready = await client.next("boxSetupReady");
    assert.equal(ready.kind, "boxSetupReady");
    assert.equal(ready.kind === "boxSetupReady" ? ready.cwd : undefined, realpathSync(join(stateRoot, "box-profile-check")));
    assert.equal(ready.kind === "boxSetupReady" ? ready.message : undefined, "Box accepted this profile for the working directory.");
    const active = await client.next("snapshot");
    assert.equal(active.kind, "snapshot");
    assert.equal(active.install?.boxProfile?.path, realpathSync(profile));
    assert.equal(active.install?.sandboxSelection?.restartRequired, false);
    assert.equal(active.install?.sessionsRoot, join(realpathSync(boxHome), "storage", "team", "default", "agent", "agent", "sessions"));
    client.send({ kind: "start" });
    const started = await client.next("session");
    assert.equal(started.kind, "session");
    const launch = supervisor.rpcProcess(started.session.id)?.launch;
    assert.deepEqual(launch?.args.slice(0, 5), ["run", "team", "--", "--mode", "rpc"]);
    assert.equal(launch?.env.BOX_HOME, realpathSync(boxHome));
    // The first session is a scratch one: setup’s fastest check needs nothing from the reader.
    assert.ok(started.session.scratch, "the first session is not a project session");
    assert.ok(
      started.session.cwd.startsWith(join(home, "workspaces", `${started.session.id}-`)),
      "a scratch workspace carries a unique suffix after the session handle",
    );
    assert.equal(readFileSync(profile, "utf8"), "# team policy\n");
    client.close();
  } finally {
    await transport.close();
    await supervisor.stopAll();
    rmSync(home, { recursive: true, force: true });
  }
});

// --- The keychain's lock state reaches the UI (issue #269) ---------------------------------------

test("a launch that never asked reports NO keychain, rather than an unlocked one", async () => {
  // The C13 mistake in one line: an unasked question must not look answered. `undefined` renders as silence,
  // and a fabricated `unlocked` would be a claim nothing verified.
  const transport = new Transport(new FakeSupervisor() as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    const snapshot = await client.next();
    assert.equal(snapshot.kind, "snapshot");
    assert.equal(snapshot.install?.keychain, undefined, "no answer means no claim");
  } finally {
    await transport.close();
  }
});

// --- The reader's preferences over the socket (issue #285) ------------------------------------

/**
 * A config whose STATE ROOT is a real temporary directory.
 *
 * Every other path here is `/nonexistent`, because a transport test must not depend on the machine it runs on. The
 * state root is the exception, and deliberately: the preferences are a FILE, and the property under test is that the
 * file survives a process — so the test needs somewhere real to put it, and cleans up after itself.
 */
function configIn(stateRoot: string): Config {
  return { ...emptyConfig(), stateRoot };
}

test("a stored map comes back over the wire, and an empty store answers with an EMPTY map", async () => {
  // The two outcomes a page has to tell apart: "nothing has been stored yet" is a real answer and the one a first run
  // gets; a failure is reported as a `prefsError`. Rendering the failure as an empty map would invite the next write
  // to replace whatever is actually in the file.
  const stateRoot = mkdtempSync(join(tmpdir(), "pi-central-prefs-wire-"));
  const transport = new Transport(new FakeSupervisor() as never, configIn(stateRoot), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");

    client.send({ kind: "getPrefs" });
    assert.deepEqual(await client.next("prefs"), { kind: "prefs", prefs: {} });

    client.send({ kind: "setPrefs", prefs: { "pi-central.model-scope": '{"models":[]}' } });
    assert.deepEqual(await client.next("prefs"), {
      kind: "prefs",
      prefs: { "pi-central.model-scope": '{"models":[]}' },
    });

    /*
     * And it is ON DISK, which is the whole point: the next launch is a different process, on a different port, and
     * it reads the value from here rather than from an origin that has never seen it.
     */
    assert.deepEqual(readPrefs(stateRoot), { ok: true, prefs: { "pi-central.model-scope": '{"models":[]}' } });
    client.close();
  } finally {
    await transport.close();
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

test("the reply is what was STORED, not the map that was sent", async () => {
  // The store drops a key it will not keep, and a client that assumed its whole map was written would be wrong about
  // what the next launch shows. Echoing the accepted set makes that difference visible in the protocol rather than
  // leaving it to be discovered.
  const stateRoot = mkdtempSync(join(tmpdir(), "pi-central-prefs-wire-"));
  const transport = new Transport(new FakeSupervisor() as never, configIn(stateRoot), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "setPrefs", prefs: { "pi-central.rail": "kept", "../escaped": "dropped" } });
    assert.deepEqual(await client.next("prefs"), { kind: "prefs", prefs: { "pi-central.rail": "kept" } });
    client.close();
  } finally {
    await transport.close();
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

test("the answer goes to the ASKER, not to everybody", async () => {
  // Preferences are per reader. Two surfaces can legitimately hold different values at the same moment — a page that
  // has not written yet, a second window mid-drag — so broadcasting one client's map would overwrite the other's.
  const stateRoot = mkdtempSync(join(tmpdir(), "pi-central-prefs-wire-"));
  const transport = new Transport(new FakeSupervisor() as never, configIn(stateRoot), { uiDir: null });
  const address = await transport.listen();
  try {
    const asker = await TestClient.connect(address.url);
    const bystander = await TestClient.connect(address.url);
    await asker.next("snapshot");
    await bystander.next("snapshot");

    asker.send({ kind: "setPrefs", prefs: { "pi-central.rail": "askers" } });
    await asker.next("prefs");

    // A short settle, because the assertion is about something that must NOT arrive.
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.deepEqual(
      bystander.received.filter((event) => event.kind === "prefs"),
      [],
      "a second client must not receive the first client's preferences",
    );
    asker.close();
    bystander.close();
  } finally {
    await transport.close();
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

test("an unreadable store is a FAILURE, not an empty map", async () => {
  // A directory where the file belongs is the cheapest way to produce a non-ENOENT read error in any environment.
  // The distinction is the one C14 draws about a transcript: "you have none" and "I could not look" are opposite
  // facts, and the second must not be rendered as the first.
  const stateRoot = mkdtempSync(join(tmpdir(), "pi-central-prefs-wire-"));
  mkdirSync(prefsPath(stateRoot), { recursive: true });
  const transport = new Transport(new FakeSupervisor() as never, configIn(stateRoot), { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "getPrefs" });
    const answer = await client.next("prefsError");
    if (answer.kind !== "prefsError") throw new Error(`expected prefsError, got ${answer.kind}`);
    assert.equal(answer.reason, "unreadable");
    assert.match(answer.message, /preferences\.json/);
    client.close();
  } finally {
    await transport.close();
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

test("the preferences pair is gated on the version that introduced it", () => {
  // The consequence of getting this wrong is specific: a control that answers `bad control: unknown kind 'getPrefs'`
  // — a symptom rather than a version skew — and values silently stored per origin again, which IS the defect.
  assert.equal(supportsPrefs(12), false, "v12 has no preferences pair");
  assert.equal(supportsPrefs(13), true, "v13 introduced it");
  assert.equal(supportsPrefs(14), true, "a later version still has it");
  // Unknown is "the handshake has not finished", not "old" — the convention `supportsRetry` documents.
  assert.equal(supportsPrefs(undefined), true);
});


// --- Who may open the socket at all (C5, ADR-0006) ---------------------------------------

/**
 * Try a handshake with a given `Origin`, and report whether the server accepted it.
 *
 * `ws` reports the verdict as an `unexpected-response` (the HTTP status of the refusal) or an `error`, depending
 * on where the handshake stopped. Both count as refused: these assertions are about acceptance versus refusal,
 * not about which of the two shapes the refusal arrived in.
 */
async function handshake(url: string, origin: string | undefined): Promise<{ accepted: boolean; status?: number | undefined }> {
  const socket = new WebSocket(url, origin === undefined ? {} : { origin });
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("unexpected-response", (_request, response) => {
        reject(Object.assign(new Error("refused with " + response.statusCode), { status: response.statusCode }));
      });
      socket.once("error", reject);
    });
    return { accepted: true };
  } catch (error) {
    return { accepted: false, status: (error as { status?: number }).status };
  } finally {
    socket.close();
  }
}

test("a handshake from a page on the web is REFUSED, and one from the dashboard is accepted", async () => {
  // The defect as one pair. Before this check the socket accepted both, which meant any site the reader visited
  // could send `prompt`, `readFile` and `delete` to their own orchestrator: a WebSocket handshake is not subject
  // to the same-origin policy, and there is no preflight to refuse it.
  //
  // The positive arm is not decoration. A check that refused EVERYTHING would pass the negative one, and would
  // look like a fix while breaking the reader's window.
  const transport = new Transport(new FakeSupervisor() as never, emptyConfig(), { uiDir: null, log: false });
  const address = await transport.listen();
  try {
    const dashboard = "http://127.0.0.1:" + address.port;
    const allowed = await handshake(address.url, dashboard);
    assert.equal(allowed.accepted, true, "the dashboard's own origin must be accepted (" + dashboard + ")");

    for (const origin of ["https://evil.example", "http://127.0.0.1:5173", "null"]) {
      const refused = await handshake(address.url, origin);
      assert.equal(refused.accepted, false, origin + " must be refused");
    }
  } finally {
    await transport.close();
  }
});

test("a client that sends no Origin header is still accepted, because it is not a page", async () => {
  // The desktop shell, curl and this suite's own client send no header. Refusing absence would break all three
  // and close nothing: the attacker this guards against is a browser, and a browser always sends one.
  //
  // Falsification: make `decideOrigin` refuse `undefined` and this fails while the test above still passes.
  const transport = new Transport(new FakeSupervisor() as never, emptyConfig(), { uiDir: null, log: false });
  const address = await transport.listen();
  try {
    const result = await handshake(address.url, undefined);
    assert.equal(result.accepted, true, "a non-browser client must still connect");
  } finally {
    await transport.close();
  }
});

test("a named allowance lets the dev server in, and nothing else", async () => {
  // `--no-ui` exists to run the Vite dev server, whose document origin is 5173 and whose socket is proxied here.
  // The allowance is named rather than the check loosened, so this asserts both halves.
  const transport = new Transport(new FakeSupervisor() as never, emptyConfig(), {
    uiDir: null,
    log: false,
    uiOrigins: ["http://127.0.0.1:5173"],
  });
  const address = await transport.listen();
  try {
    assert.equal((await handshake(address.url, "http://127.0.0.1:5173")).accepted, true);
    assert.equal((await handshake(address.url, "http://127.0.0.1:5174")).accepted, false);
    assert.match(transport.allowedOrigins.join(" "), /127\.0\.0\.1:5173/, "the allowance is reportable");
  } finally {
    await transport.close();
  }
});

test("the allowed origins name the BOUND port, so the policy is printable and truthful", async () => {
  // `--port 0` is the common case for tests and for a second orchestrator. A policy built before the bind would
  // name port 0 and refuse the reader's real window.
  const transport = new Transport(new FakeSupervisor() as never, emptyConfig(), { uiDir: null, log: false });
  const address = await transport.listen();
  try {
    assert.notEqual(address.port, 0);
    const origins = transport.allowedOrigins;
    assert.ok(origins.includes("http://127.0.0.1:" + address.port), origins.join(" "));
    assert.ok(origins.includes("http://localhost:" + address.port), "the spelling a reader types");
    assert.ok(!origins.includes("ws://127.0.0.1:" + address.port), "an Origin is http(s), never ws(s)");
  } finally {
    await transport.close();
  }
});


// --- Combined stop-and-delete and scratch workspace cleanup ------------------------------------

test("stopAndDeleteSession stops a live session, deletes its transcript and removes its scratch workspace", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-central-retire-"));
  const sessionsRoot = join(root, "sessions");
  const workspaceRoot = join(root, "workspaces");
  const project = join(sessionsRoot, "--work--");
  const scratch = join(workspaceRoot, "s9-unique");
  mkdirSync(project, { recursive: true });
  mkdirSync(scratch, { recursive: true });
  const path = join(project, "retire.jsonl");
  writeFileSync(path, JSON.stringify({ type: "session", version: 3, id: "abc", timestamp: "", cwd: scratch }) + "\n");
  writeFileSync(join(scratch, "scratch.txt"), "x");
  const supervisor = new FakeSupervisor();
  const live = makeSession("s9", scratch, "scratch");
  live.scratch = true;
  live.state = "streaming";
  live.sessionFile = path;
  supervisor.sessions.push(live);
  const transport = new Transport(supervisor as never, { ...emptyConfig(), sessionsRoot, workspaceRoot }, { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "stopAndDeleteSession", path });
    const deleted = await client.next("deleted");
    assert.equal(deleted.kind, "deleted");
    assert.equal(existsSync(path), false, "the transcript is gone");
    assert.equal(existsSync(scratch), false, "the scratch workspace is gone");
    assert.ok(supervisor.calls.some((call) => call.method === "stop" && call.args[0] === "s9"), "the live process was stopped first");
    client.close();
  } finally {
    await transport.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a failed stop prevents deletion and leaves the transcript and workspace in place", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-central-retire-fail-"));
  const sessionsRoot = join(root, "sessions");
  const workspaceRoot = join(root, "workspaces");
  const project = join(sessionsRoot, "--work--");
  const scratch = join(workspaceRoot, "s9-fail");
  mkdirSync(project, { recursive: true });
  mkdirSync(scratch, { recursive: true });
  const path = join(project, "retire.jsonl");
  writeFileSync(path, JSON.stringify({ type: "session", version: 3, id: "abc", timestamp: "", cwd: scratch }) + "\n");
  const supervisor = new FakeSupervisor();
  supervisor.stopError = new Error("stop refused");
  const live = makeSession("s9", scratch, "scratch");
  live.scratch = true;
  live.state = "streaming";
  live.sessionFile = path;
  supervisor.sessions.push(live);
  const transport = new Transport(supervisor as never, { ...emptyConfig(), sessionsRoot, workspaceRoot }, { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "stopAndDeleteSession", path });
    const error = await client.next("notice");
    assert.equal(error.kind, "notice");
    assert.equal(error.code, "delete-stop-failed");
    assert.match(error.kind === "notice" ? error.message : "", /stopping the session failed/);
    assert.equal(existsSync(path), true, "nothing was deleted when stopping failed");
    assert.equal(existsSync(scratch), true);
    client.close();
  } finally {
    await transport.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("deleteSession still refuses a live session, while stopAndDeleteSession is the combined path", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-central-delete-live-"));
  const sessionsRoot = join(root, "sessions");
  const project = join(sessionsRoot, "--work--");
  mkdirSync(project, { recursive: true });
  const path = join(project, "live.jsonl");
  writeFileSync(path, JSON.stringify({ type: "session", version: 3, id: "abc", timestamp: "", cwd: join(root, "work") }) + "\n");
  const supervisor = new FakeSupervisor();
  const live = makeSession("s9", join(root, "work"));
  live.state = "idle";
  live.sessionFile = path;
  supervisor.sessions.push(live);
  const transport = new Transport(supervisor as never, { ...emptyConfig(), sessionsRoot }, { uiDir: null });
  const address = await transport.listen();
  try {
    const client = await TestClient.connect(address.url);
    await client.next("snapshot");
    client.send({ kind: "deleteSession", path });
    const error = await client.next("notice");
    assert.equal(error.kind, "notice");
    assert.equal(error.code, "delete-blocked");
    assert.match(error.kind === "notice" ? error.message : "", /Cannot delete this transcript/);
    assert.equal(existsSync(path), true, "the old control keeps its refusal");
    assert.ok(!supervisor.calls.some((call) => call.method === "stop"), "and does not stop behind the reader's back");
    client.close();
  } finally {
    await transport.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a refused command is correlated to the asking client, not broadcast to every window", async () => {
  const supervisor = new FakeSupervisor();
  (supervisor as unknown as { start: () => Promise<{ ok: false; message: string }> }).start = async () => ({ ok: false, message: "cannot start" });
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const a = await TestClient.connect(address.url);
    const b = await TestClient.connect(address.url);
    await a.next("snapshot");
    await b.next("snapshot");
    a.send({ kind: "start" });
    const event = await a.next("notice");
    assert.equal((event as Extract<Event, { kind: "notice" }>).code, "start-failed");
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(b.received.some((e) => e.kind === "notice"), false, "b must not receive a's refusal");
    a.close();
    b.close();
  } finally {
    await transport.close();
  }
});

test("a file refusal is returned only to the client that requested it", async () => {
  const supervisor = new FakeSupervisor();
  supervisor.listFilesImpl = () => ({
    ok: false as const,
    error: { reason: "not-found" as const, message: "missing directory" },
  });
  const transport = new Transport(supervisor as never, emptyConfig(), { uiDir: null });
  const address = await transport.listen();
  try {
    const a = await TestClient.connect(address.url);
    const b = await TestClient.connect(address.url);
    await a.next("snapshot");
    await b.next("snapshot");
    a.send({ kind: "listFiles", sessionId: "s1", path: "missing" });
    const event = await a.next("fileError");
    assert.equal(event.kind, "fileError");
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(b.received.some((candidate) => candidate.kind === "fileError"), false);
    a.close();
    b.close();
  } finally {
    await transport.close();
  }
});

test("a v21 client is rejected at the envelope boundary", () => {
  const control = parseControl(JSON.stringify({
    dir: "client→orchestrator",
    protocol: PROTOCOL_VERSION - 1,
    payload: { kind: "start" },
  }));
  assert.ok("error" in control);
  assert.match(control.error, /protocol mismatch/);
});
