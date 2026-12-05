import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { existsSync as fileExists } from "node:fs";
import { Supervisor, resolveSidecarEntry } from "../src/supervisor.ts";
import { renderPolicyFragment } from "../src/fragment.ts";
import {
  DEV_PORT_BASE,
  devPortFor,
  isPiCentralCheckout,
  mcpConfigArgs,
  pickDevPort,
  portHasListener,
  reapDevPort,
  removeSidecarState,
  sidecarInstruction,
  sidecarPromptArgs,
} from "../src/sidecar-supervise.ts";

/**
 * The join between the sidecar and a session (ADR-0018).
 *
 * `sidecar-supervise.test.ts` proves the spawn and the lifetime in isolation; this proves the SUPERVISOR
 * uses them — specifically that a session with a configured port is launched with `--mcp-config`, and that
 * a session WITHOUT one is not. The negative is the important half: a sidecar appearing for a session that
 * never opted in would spend a process per session on every machine, and nobody would notice by reading the
 * positive test.
 */

function fixtureRoot(): string | undefined {
  const override = process.env["PI_CENTRAL_TEST_PRIVATE_ROOT"];
  if (override === undefined) return undefined;
  try {
    return mkdtempSync(join(override, "sidecar-session-"));
  } catch {
    return undefined;
  }
}

const root = fixtureRoot();

/**
 * Write the executable stub a sidecar spawn needs, once per run.
 *
 * Deliberately NOT a recorded argv: `--` separates safehouse flags from the wrapped command, and the stub only has to
 * skip its own arguments up to that separator, then execute the rest. That is what makes the spawned sidecar real.
 */
function writeSafehouseStub(base: string): void {
  const fixtures = join(base, "fixtures");
  mkdirSync(fixtures, { recursive: true });
  const stub = join(fixtures, "safehouse-stub");
  writeFileSync(stub, '#!/bin/sh\nwhile [ $# -gt 0 ] && [ "$1" != "--" ]; do shift; done\n[ $# -gt 0 ] && shift\nexec "$@"\n', {
    mode: 0o755,
  });
}
if (root !== undefined) writeSafehouseStub(root);

/**
 * Wait until a session reports a browser, or give up.
 *
 * `sidecarOrigin` is set when the sidecar ANNOUNCES its port, not when the spawn is attempted — so a test that reads it
 * straight after `start()` is asking before the answer exists. This is the same tick that used to be papered over by a
 * `ready` promise which resolved unconditionally.
 */
async function originOf(app: Supervisor, id: string, timeoutMs = 5000): Promise<string | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const origin = app.get(id)?.sidecarOrigin;
    if (origin !== undefined) return origin;
    await new Promise((done) => setTimeout(done, 25));
  }
  return app.get(id)?.sidecarOrigin;
}
if (root !== undefined) process.on("exit", () => rmSync(root, { recursive: true, force: true }));
const skip = root === undefined ? "# skip: set PI_CENTRAL_TEST_PRIVATE_ROOT to exercise the supervisor" : undefined;

function config(over: Record<string, unknown> = {}) {
  const base = root ?? "/nonexistent";
  return {
    workspaceRoot: join(base, "workspaces"),
    stateRoot: join(base, "state"),
    sessionsRoot: join(base, "sessions"),
    /*
     * A stub safehouse that RUNS, so the sidecar spawn is real rather than a failure every assertion then papered over.
     *
     * The measured problem with the previous value: it pointed at a path that did not exist, so every sidecar spawn failed
     * with ENOENT -- and because `ready` resolved unconditionally at the time, six tests still asserted
     * `sidecarOrigin` and passed. They were testing a spawn that never happened. Now that `ready` can refuse, those
     * tests were the ones that failed, which is the point: the false positive was in the test fixture as much as the code.
     *
     * The stub is `sh -c 'exec "$@"'`: it drops its own argv[0] and executes the rest, so the sidecar runs UNCONFINED in
     * tests while the argv shape the supervisor composes is exactly the production one. Policy content is asserted
     * separately, in `sidecar-policy.test.ts`, against the rendered fragment rather than against a run.
     */
    sandbox: { kind: "safehouse", binary: join(base, "fixtures", "safehouse-stub") },
    pi: join(base, "fixtures", "pi-stub"),
    agentRoot: join(base, "agent"),
    fragmentDir: join(base, "state", "policy"),
    agentRootManaged: true,
    providerAgentDir: join(base, "provider"),
    home: base,
    installationRoot: join(base, "installation"),
    sidecarPort: undefined as number | undefined,
    // Off unless a test turns it on: the app default, and the SUBJECT of the opt-in tests.
    sidecar: false as boolean | undefined,
    sidecarOffered: true as boolean | undefined,
    browser: "/nonexistent/chrome",
    ...over,
  };
}

test("no configured port means no --mcp-config on the session argv", async () => {
  // The pure half of the decision, and the one that must never regress: most machines never set this.
  assert.deepEqual(await mcpConfigArgs(undefined), []);
});

test("a session with a port is launched with --mcp-config, and one without gets none", async () => {
  if (skip) return console.log(skip);
  // Both sessions are spawned for real; the stub binaries exit immediately, so what is inspected is the
  // argv the supervisor COMPOSED rather than any process that survived.
  const supervisor = new Supervisor(config() as never, { rememberOpenSessions: false });
  supervisor.on("error", () => {});

  const withoutPort = await supervisor.start({ cwd: root as string, mode: "sandboxed" });
  assert.equal(withoutPort.ok, true);
  if (withoutPort.ok) {
    assert.ok(
      !withoutPort.session.command.includes("--mcp-config"),
      "a session with no sidecar must not be handed a config that names one",
    );
  }

  const withPort = new Supervisor(config({ sidecarPort: 4173 }) as never, { rememberOpenSessions: false });
  withPort.on("error", () => {});
  // The spawn is expected to be attempted and may legitimately fail (no browser, no stub safehouse): a sidecar
  // is a capability, not a precondition, so the session starts regardless. What is under test is the argv.
  withPort.on("log", () => {});
  const started = await withPort.start({ cwd: root as string, mode: "sandboxed" });
  assert.equal(started.ok, true);
  if (started.ok) {
    const configFile = join(root as string, "state", "sidecars", started.session.id, "mcp.json");
    assert.ok(existsSync(configFile), "the MCP config must be written when a port is configured");
    // And the session must be TOLD about it. Asserting only that the file exists left the wiring unguarded:
    // removing the --mcp-config push kept this test green, because a config nobody passes is still a file.
    assert.ok(
      started.session.command.includes("--mcp-config"),
      "the session argv must carry --mcp-config, got: " + started.session.command,
    );
    assert.ok(started.session.command.includes(configFile), "and it must name the file just written");
  }
  return Promise.all([supervisor.stopAll(), withPort.stopAll()]).then(() => undefined);
});

test("a sidecar is not spawned for a direct (unsandboxed) session", async () => {
  if (skip) return console.log(skip);
  // Direct mode applies no policy at all, so a sidecar beside it would be confined by nothing -- the one
  // arrangement worse than no browser.
  //
  // A SEPARATE state root, deliberately. Session ids are sequential (`s1`, `s2`) and a fresh Supervisor
  // restarts the counter, so reusing the root would find the previous test's `s1` sidecar directory on disk
  // and this assertion would fail on a stale path rather than on a real spawn. That is a property of the
  // test, and it was found by this test failing.
  const isolated = join(root as string, "direct-only");
  const supervisor = new Supervisor(config({ sidecarPort: 4173, stateRoot: isolated }) as never, {
    rememberOpenSessions: false,
  });
  supervisor.on("error", () => {});
  const started = await supervisor.start({ cwd: root as string, mode: "direct" });
  assert.equal(started.ok, true);
  if (started.ok) {
    assert.ok(
      !existsSync(join(isolated, "sidecars", started.session.id, "mcp.json")),
      "a direct session must not get a sidecar",
    );
  }
  return supervisor.stopAll().then(() => undefined);
});

test("the sidecar port resolves per session: override, opt-out, or default", async () => {
  // Three cases that must not collapse, because each is a different intention:
  //   a number -> THIS session gets a sidecar on that port
  //   null     -> this session opts OUT even though the app configures a default
  //   absent   -> the app's default applies
  if (skip) return console.log(skip);
  const app = new Supervisor(config({ sidecarPort: 4173, stateRoot: join(root as string, "resolve") }) as never, {
    rememberOpenSessions: false,
  });
  app.on("error", () => {});

  const optedOut = await app.start({ cwd: root as string, mode: "sandboxed", sidecarPort: null });
  assert.equal(optedOut.ok, true);
  if (optedOut.ok) {
    assert.ok(
      !existsSync(join(root as string, "resolve", "sidecars", optedOut.session.id, "mcp.json")),
      "an explicit null must opt a session out even when the app configures a default",
    );
  }

  const overridden = await app.start({ cwd: root as string, mode: "sandboxed", sidecarPort: 5173 });
  assert.equal(overridden.ok, true);
  if (overridden.ok) {
    const configFile = join(root as string, "resolve", "sidecars", overridden.session.id, "mcp.json");
    assert.ok(existsSync(configFile), "an explicit number must arm this session");
    // The port does not appear in mcp.json — that file names the COMMAND. It appears in the rendered FRAGMENT,
    // which is what pins egress. The first version of this assertion looked in the config and failed on correct
    // code, because it assumed the port travelled with the argv rather than with the policy.
    const fragment = join(root as string, "resolve", "sidecars", overridden.session.id, "policy", `${overridden.session.id}.sb`);
    assert.ok(existsSync(fragment), "the fragment is the artifact that pins the port");
    assert.match(readFileSync(fragment, "utf8"), /localhost:5173/, "an override must pin THAT port, not the default");
  }
  return app.stopAll().then(() => undefined);
});

test("each session is assigned its own dev port, in a range that cannot meet the sidecar's listen ports", () => {
  // The collision this exists to prevent: two sessions both run Vite on 5173, the second silently moves to 5174,
  // and a sidecar pinned to 5173 screenshots the OTHER session's app and reports it as this session's work.
  const ports = Array.from({ length: 200 }, (_, index) => devPortFor("s" + (index + 1)));
  assert.equal(new Set(ports).size, 200, "two of the first 200 sessions were assigned the same dev port");
  assert.ok(ports.every((port) => port >= DEV_PORT_BASE && port < DEV_PORT_BASE + 200));
  // The sidecar listens at 47800 + ordinal. A dev port inside that range would be the sidecar's own socket.
  assert.ok(ports.every((port) => port >= 48000), "dev ports must sit above the sidecar listen range");
  assert.equal(devPortFor("s7"), devPortFor("s7"), "the assignment must be deterministic");
});

test("the instruction names the port itself and forbids falling back to another", () => {
  const text = sidecarInstruction(48007);
  // A variable the agent must expand is an instruction it gets wrong, so the NUMBER must be in the text.
  assert.match(text, /port 48007/);
  assert.match(text, /http:\/\/localhost:48007/);
  assert.match(text, /do not let it fall back/);
  // The finding from Checkpoint B: the proxy forms drop the image, so the typed function must be named.
  assert.match(text, /tools\.mcp__pi_central_sidecar__capture/);
  assert.match(text, /image\(r\.content\[0\]\)/);
  assert.deepEqual(sidecarPromptArgs(undefined), [], "a session with no sidecar must be told nothing about one");
});

test("with sidecars on, a session is assigned a dev port, pinned in its policy and told in its prompt", async () => {
  if (skip) return console.log(skip);
  const state = join(root as string, "assigned");
  const app = new Supervisor(config({ sidecar: true, stateRoot: state }) as never, { rememberOpenSessions: false });
  app.on("error", () => {});
  app.on("log", () => {});
  /*
   * The fragment is read BETWEEN the two starts, not after both.
   *
   * `pi` is a stub that does not exist in this fixture, so each session dies immediately and `#stopSidecar` removes
   * its whole directory — fragment included. That was always true; it became visible when `start` grew an await for
   * the sidecar bind, which is enough of a tick for the first session's teardown to land before the second start
   * returns. The property under test is what the fragment SAID when the session launched, so it is captured then.
   */
  const first = await app.start({ cwd: root as string, mode: "sandboxed" });
  assert.ok(first.ok);
  if (!first.ok) return;
  const firstFragment = readFileSync(join(state, "sidecars", first.session.id, "policy", first.session.id + ".sb"), "utf8");

  const second = await app.start({ cwd: root as string, mode: "sandboxed" });
  assert.ok(second.ok);
  if (!second.ok) return;
  const secondId = second.session.id;
  const secondFragment = readFileSync(join(state, "sidecars", secondId, "policy", secondId + ".sb"), "utf8");

  const portOf = (fragment: string): number => Number(/localhost:(\d+)/.exec(fragment)?.[1]);
  assert.equal(portOf(firstFragment), devPortFor(first.session.id), "the policy must pin the ASSIGNED port");
  assert.notEqual(portOf(firstFragment), portOf(secondFragment), "two sessions must not share a port");

  const argv = ([] as string[]).concat(first.session.command as never).join(" ");
  assert.ok(argv.includes("--append-system-prompt"), "the session must be told about its browser");
  assert.ok(argv.includes("port " + devPortFor(first.session.id)), "and told ITS port, not another session's");
  // The --env-pass ARGUMENT, not the bare name: the instruction text mentions $PI_CENTRAL_DEV_PORT too, so a bare
  // substring match passed with the variable removed (found by breaking it).
  assert.match(argv, /--env-pass=\S*PI_CENTRAL_DEV_PORT/, "the port must be forwarded as a variable, by name (C15)");
  return app.stopAll().then(() => undefined);
});

test("an explicit port still wins over the assigned one, and null still opts out", async () => {
  if (skip) return console.log(skip);
  const state = join(root as string, "precedence");
  const app = new Supervisor(config({ sidecar: true, stateRoot: state }) as never, { rememberOpenSessions: false });
  app.on("error", () => {});
  app.on("log", () => {});
  const pinned = await app.start({ cwd: root as string, mode: "sandboxed", sidecarPort: 5173 });
  const optedOut = await app.start({ cwd: root as string, mode: "sandboxed", sidecarPort: null });
  assert.ok(pinned.ok && optedOut.ok);
  if (!pinned.ok || !optedOut.ok) return;
  assert.match(readFileSync(join(state, "sidecars", pinned.session.id, "policy", pinned.session.id + ".sb"), "utf8"), /localhost:5173/);
  assert.ok(!existsSync(join(state, "sidecars", optedOut.session.id, "mcp.json")), "null must opt out even with sidecars on");
  return app.stopAll().then(() => undefined);
});

test("on a machine with no browser, a session gets no sidecar and no instruction", async () => {
  if (skip) return console.log(skip);
  // `sidecarOffered: false` is the config of a machine where no Chromium was found: the capability is absent, so the
  // instruction would be a paragraph about a feature this installation cannot offer. The other half -- offered but not
  // requested -- is the test below, and it says the opposite on purpose.
  const app = new Supervisor(config({ sidecarOffered: false, stateRoot: join(root as string, "off") }) as never, {
    rememberOpenSessions: false,
  });
  app.on("error", () => {});
  const started = await app.start({ cwd: root as string, mode: "sandboxed" });
  assert.ok(started.ok);
  if (!started.ok) return;
  const argv = ([] as string[]).concat(started.session.command as never).join(" ");
  assert.ok(!argv.includes("--append-system-prompt"), "a session with no sidecar must not be told it has a browser");
  assert.doesNotMatch(argv, /--env-pass=\S*PI_CENTRAL_DEV_PORT/);
  return app.stopAll().then(() => undefined);
});

test("a dev port with something already listening on it is skipped, not handed out", () => {
  // The measured failure: session ids restart at s1, so s1 always got the same port, and a server the previous
  // run's agent left behind still held it. The next sidecar probed THAT server, got a 404 page with no problems,
  // and reported verdict "ok" for a page that overflowed by 720px.
  const stale = new Set<number>([48001]);
  const listening = (port: number): boolean => stale.has(port);
  assert.equal(pickDevPort("s1", new Set(), () => false), 48001, "a free port is the session's own");
  assert.equal(pickDevPort("s1", new Set(), listening), 48002, "a stale listener must push it to the next port");
  assert.equal(pickDevPort("s1", new Set([48002]), listening), 48003, "and so must a port assigned to a live session");
  assert.equal(pickDevPort("s200", new Set(), (port) => port === 48000), 48001, "the range wraps");
  assert.equal(pickDevPort("s1", new Set(), () => true), undefined, "an exhausted range yields no port, not a guess");
});

test("portHasListener sees a real listener on either address family", async () => {
  if (!fileExists("/usr/sbin/lsof")) return console.log("# skip: /usr/sbin/lsof is not present");
  // The stubbed test above proves the choice; this proves the question is asked correctly, because a wrong lsof
  // argument would answer "free" for every port and the whole defence would be a no-op that every other test
  // passed.
  for (const host of ["127.0.0.1", "::1"]) {
    const server = createServer();
    const port = await new Promise<number>((done, fail) => {
      server.once("error", fail);
      server.listen(0, host, () => done((server.address() as { port: number }).port));
    }).catch(() => undefined);
    if (port === undefined) continue;
    try {
      assert.equal(portHasListener(port), true, "a listener on " + host + " must be seen");
    } finally {
      await new Promise((done) => server.close(done));
    }
    assert.equal(portHasListener(port), false, "and a closed port must read as free");
  }
});

test("a session started while its own dev port is occupied is given a different one", async () => {
  if (skip) return console.log(skip);
  if (!fileExists("/usr/sbin/lsof")) return console.log("# skip: /usr/sbin/lsof is not present");
  const occupied = devPortFor("s1");
  const blocker = createServer();
  const bound = await new Promise<boolean>((done) => {
    blocker.once("error", () => done(false));
    blocker.listen(occupied, "127.0.0.1", () => done(true));
  });
  if (!bound) return console.log("# skip: port " + occupied + " is already in use on this machine");
  try {
    const state = join(root as string, "occupied");
    const app = new Supervisor(config({ sidecar: true, stateRoot: state }) as never, { rememberOpenSessions: false });
    app.on("error", () => {});
    app.on("log", () => {});
    const started = await app.start({ cwd: root as string, mode: "sandboxed" });
    assert.ok(started.ok);
    if (!started.ok) return;
    const fragment = readFileSync(join(state, "sidecars", started.session.id, "policy", started.session.id + ".sb"), "utf8");
    const pinned = Number(/localhost:(\d+)/.exec(fragment)?.[1]);
    assert.notEqual(pinned, occupied, "the sidecar must not be pinned to a port something already holds");
    assert.ok(pinned > occupied && pinned < 48200, "it must be the next free port in the range");
    await app.stopAll();
  } finally {
    await new Promise((done) => blocker.close(done));
  }
});

/** A dev server that is NOT in the session's process group, as one started with "&" from Pi's bash tool is not. */
function strayServer(port: number): Promise<{ pid: number; exited: Promise<boolean> } | undefined> {
  const child = spawn(
    process.execPath,
    ["-e", `require("net").createServer().listen(${port}, "127.0.0.1", () => console.log("up"))`],
    { detached: true, stdio: ["ignore", "pipe", "ignore"] },
  );
  const exited = new Promise<boolean>((done) => child.once("exit", () => done(true)));
  return new Promise((resolve) => {
    child.stdout.once("data", () => resolve({ pid: child.pid as number, exited }));
    child.once("exit", () => resolve(undefined));
  });
}

const visible = (port: number): boolean => existsSync("/usr/sbin/lsof") && portHasListener(port);

test("a stray dev server on an assigned port is stopped when its session stops", async () => {
  if (skip) return console.log(skip);
  const state = join(root as string, "reap-assigned");
  const app = new Supervisor(config({ sidecar: true, stateRoot: state }) as never, { rememberOpenSessions: false });
  app.on("error", () => {});
  app.on("log", () => {});
  const started = await app.start({ cwd: root as string, mode: "sandboxed" });
  assert.ok(started.ok);
  if (!started.ok) return;
  const fragment = readFileSync(join(state, "sidecars", started.session.id, "policy", started.session.id + ".sb"), "utf8");
  const port = Number(/localhost:(\d+)/.exec(fragment)?.[1]);
  const stray = await strayServer(port);
  if (!stray) return console.log("# skip: port " + port + " is already held on this machine, so a stand-in cannot bind it");
  if (!visible(port)) {
    process.kill(stray.pid, "SIGKILL");
    return console.log("# skip: this environment cannot see other processes' sockets (lsof), so reaping cannot be shown");
  }
  await app.stopAll();
  const gone = await Promise.race([stray.exited, new Promise<boolean>((done) => setTimeout(() => done(false), 3000))]);
  if (!gone) process.kill(stray.pid, "SIGKILL");
  assert.equal(gone, true, "a dev server left on the assigned port must not outlive its session");
});

test("a server on an EXPLICIT port is never stopped, because it is somebody's own dev server", async () => {
  if (skip) return console.log(skip);
  const state = join(root as string, "reap-explicit");
  const explicit = 48190;
  const app = new Supervisor(config({ sidecar: true, stateRoot: state }) as never, { rememberOpenSessions: false });
  app.on("error", () => {});
  app.on("log", () => {});
  const stray = await strayServer(explicit);
  assert.ok(stray, "the stand-in dev server must start");
  if (!stray) return;
  try {
    const started = await app.start({ cwd: root as string, mode: "sandboxed", sidecarPort: explicit });
    assert.ok(started.ok);
    await app.stopAll();
    await new Promise((done) => setTimeout(done, 500));
    assert.doesNotThrow(() => process.kill(stray.pid, 0), "an explicit port's server must still be running");
  } finally {
    try { process.kill(stray.pid, "SIGKILL"); } catch { /* already gone */ }
  }
});

test("reapDevPort never signals the process that asks", async () => {
  if (!existsSync("/usr/sbin/lsof")) return console.log("# skip: /usr/sbin/lsof is not present");
  const own = createServer();
  const port = await new Promise<number>((done) => own.listen(0, "127.0.0.1", () => done((own.address() as { port: number }).port)));
  try {
    assert.deepEqual(reapDevPort(port), [], "the orchestrator's own socket must never be signalled");
  } finally {
    await new Promise((done) => own.close(done));
  }
});

test("the sidecar entry is resolved for the installation that exists, not for one mode", () => {
  if (skip) return console.log(skip);
  // Measured defect: the supervisor launched `<dir>/sidecar.ts`. From source that is right; in the published package
  // the sources are not shipped (and Node will not strip types under node_modules), so every installed session got
  // no browser and no error. Resolved by looking, so BOTH layouts are exercisable here.
  const scratch = mkdtempSync(join(root as string, "entry-"));
  try {
    assert.equal(resolveSidecarEntry(scratch), join(scratch, "pi-central-sidecar.js"), "a bundled layout must use the bundle");
    writeFileSync(join(scratch, "sidecar.ts"), "");
    assert.equal(resolveSidecarEntry(scratch), join(scratch, "sidecar.ts"), "a source layout must use the source");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("a session can opt IN per session, without the app default being on", async () => {
  if (skip) return console.log(skip);
  // The UI gate's request shape: the picker sends `sidecar: true` for one session. Without this the only way to get a
  // browser would be a global switch, so a reader who wanted one for a single frontend task could not have it.
  const state = join(root as string, "opt-in");
  const app = new Supervisor(config({ stateRoot: state }) as never, { rememberOpenSessions: false });
  app.on("error", () => {});
  app.on("log", () => {});
  const asked = await app.start({ cwd: root as string, mode: "sandboxed", sidecar: true });
  const plain = await app.start({ cwd: root as string, mode: "sandboxed" });
  assert.ok(asked.ok && plain.ok);
  if (!asked.ok || !plain.ok) return;
  assert.ok(
    existsSync(join(state, "sidecars", asked.session.id, "mcp.json")),
    "an explicit opt-in must arm the session even with the default off",
  );
  assert.ok(
    !existsSync(join(state, "sidecars", plain.session.id, "mcp.json")),
    "and a session that did not ask must stay without one",
  );
  // The event the UI reads to show which address the browser can see. Awaited, because a browser is reported when it
  // LISTENS rather than when its spawn is attempted -- the difference that made the old assertion pass on a failed spawn.
  const origin = await originOf(app, asked.session.id);
  assert.match(origin ?? "", /^http:\/\/localhost:\d+$/, "the session must report its browser's origin");
  assert.equal(app.get(plain.session.id)?.sidecarOrigin, undefined, "a session with no browser must report no origin");
  return app.stopAll().then(() => undefined);
});

test("a per-session opt-in cannot grant a browser that the installation does not offer", async () => {
  if (skip) return console.log(skip);
  // Both halves of the gate: the client may ask, and the orchestrator still decides. A machine with no browser
  // configured, or an app with the feature off, must not be turned on by a control message.
  const app = new Supervisor(config({ stateRoot: join(root as string, "no-grant") }) as never, {
    rememberOpenSessions: false,
  });
  app.on("error", () => {});
  const started = await app.start({ cwd: root as string, mode: "direct", sidecar: true });
  assert.ok(started.ok);
  if (!started.ok) return;
  // A DIRECT session applies no policy at all, so a sidecar beside it would be confined by nothing: that refusal is
  // the existing rule, and an opt-in must not bypass it.
  assert.equal(started.session.sidecarOrigin, undefined, "an opt-in must not arm an unsandboxed session");
  return app.stopAll().then(() => undefined);
});

test("a Pi Central checkout is told it cannot serve its own orchestrator, and what to do instead", () => {
  // Measured: an agent asked to start the dev server and look at the login page in a Pi Central checkout spent its
  // whole turn discovering C1, offering three workarounds, and showed no screenshot. The instruction said nothing about
  // a project whose own start script spawns a sandboxed child, which is the one case a session cannot work around.
  if (skip) return console.log(skip);
  const dir = join(root as string, "self-hosted");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "pi-central" }));
  assert.equal(isPiCentralCheckout(dir), true, "the checkout must be recognised by its manifest");

  const text = sidecarInstruction(48001, true);
  assert.match(text, /is inside a sandbox/, "the instruction must name the failure the agent will see");
  assert.match(text, /C1/, "and the constraint, so it stops looking for a flag");
  assert.match(text, /ui:dev/, "and the one way to see the interface from inside a session");
  assert.match(text, /48001/, "naming the port it was actually assigned");
  assert.match(text, /do not spend turns/, "and telling it not to hunt for a way around the sandbox");

  // The appendix is for THIS project only: every other session must not be given an irrelevant warning.
  assert.ok(!sidecarInstruction(48001, false).includes("This project IS Pi Central"));
});

test("a project merely NAMED pi-central is not the checkout", () => {
  // The detector reads the manifest name, so this case is the one it would get wrong if it matched a path or a word.
  if (skip) return console.log(skip);
  const theirs = join(root as string, "not-ours");
  mkdirSync(theirs, { recursive: true });
  writeFileSync(join(theirs, "package.json"), JSON.stringify({ name: "pi-central-dashboard" }));
  assert.equal(isPiCentralCheckout(theirs), false);
  assert.equal(isPiCentralCheckout(join(root as string, "nowhere")), false, "a missing manifest is not a match");
});

test("the session's own directory decides the appendix, through the prompt arguments", () => {
  if (skip) return console.log(skip);
  // The wiring, not just the text: `sidecarPromptArgs` takes the cwd, and `#buildLaunch` passes it. Removing either
  // leaves `sidecarInstruction` correct and the agent uninformed -- which is exactly the state that was measured.
  const dir = join(root as string, "wiring");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "pi-central" }));
  const handle = {
    configFile: join(dir, "mcp.json"),
    origin: "http://localhost:48001",
    devPort: 48001,
    token: "t",
    port: () => 47801,
    ready: Promise.resolve(47801),
    stop: async () => {},
    gone: false,
  };
  const own = sidecarPromptArgs(handle, dir).join(" ");
  const other = sidecarPromptArgs(handle, join(root as string, "elsewhere")).join(" ");
  assert.match(own, /This project IS Pi Central/, "a Pi Central checkout must be told");
  assert.doesNotMatch(other, /This project IS Pi Central/, "and another project must not be");
  assert.deepEqual(sidecarPromptArgs(undefined, dir), [], "no sidecar, no instruction");
});

test("the config-directory grant is passed only for a session that has a sidecar", () => {
  if (skip) return console.log(skip);
  // The wiring, not just the renderer. A session WITH a sidecar that did not get the grant shows "0 servers configured"
  // while the sidecar sits listening -- measured, and invisible from every other angle. A session WITHOUT one that got
  // the grant would be an unexplained capability.
  //
  // Asserted on the rendered policy through the public renderer plus a source check of the call site, because the
  // supervisor writes ONE fragment file that the last spawn overwrites: reading it back cannot attribute it to a
  // session, which is how the first version of this test failed.
  const withDir = renderPolicyFragment({
    agentRoot: join(root as string, "agent"),
    sidecarConfigDir: join(root as string, "sidecars", "s1"),
  });
  assert.match(withDir, /The UI sidecar's config/);
  const withoutDir = renderPolicyFragment({ agentRoot: join(root as string, "agent") });
  assert.doesNotMatch(withoutDir, /The UI sidecar's config/);

  const source = readFileSync(join(import.meta.dirname, "..", "src", "supervisor.ts"), "utf8");
  assert.match(
    source,
    /sidecarHandle === undefined[\s\S]{0,120}\{\}\s*:\s*\{\s*sidecarConfigDir:/,
    "the grant must be conditional on the handle, and name the sidecar's own directory",
  );
  assert.match(source, /stateRoot, "sidecars", input\.id/, "and the directory must be the one spawnSidecar writes to");
});

test("an explicit FALSE opts out, even when the installation gives browsers by default", async () => {
  if (skip) return console.log(skip);
  // The defect this holds, measured in the first real run: the picker always sends the reader's answer, so an unticked
  // box sends false. The old code read false as "not an opt-in" and let the default supply a browser anyway, which made
  // the checkbox decorative -- ticking and unticking produced the same session.
  const state = join(root as string, "opt-out");
  const app = new Supervisor(config({ sidecar: true, stateRoot: state }) as never, { rememberOpenSessions: false });
  app.on("error", () => {});
  app.on("log", () => {});
  const refused = await app.start({ cwd: root as string, mode: "sandboxed", sidecar: false });
  const byDefault = await app.start({ cwd: root as string, mode: "sandboxed" });
  assert.ok(refused.ok && byDefault.ok);
  if (!refused.ok || !byDefault.ok) return;
  assert.equal(refused.session.sidecarOrigin, undefined, "an explicit false must win over the default");
  assert.ok(
    !existsSync(join(state, "sidecars", refused.session.id, "mcp.json")),
    "and no sidecar process or config for it",
  );
  assert.match(
    (await originOf(app, byDefault.session.id)) ?? "",
    /^http:\/\/localhost:\d+$/,
    "while an absent answer takes the default",
  );
  return app.stopAll().then(() => undefined);
});

test("stopping a session removes its sidecar's state, not only its process", async () => {
  if (skip) return console.log(skip);
  // The PROCESS was already stopped on every path that ends a session. The DIRECTORY was not, and it holds a rendered
  // fragment pinning a port plus an mcp.json naming a token from that launch. Measured on a dev install: five of them,
  // unreadable and reused, because session ids restart at s1 -- so the leak looked like a current session.
  const state = join(root as string, "teardown");
  const app = new Supervisor(config({ sidecar: true, stateRoot: state }) as never, { rememberOpenSessions: false });
  app.on("error", () => {});
  app.on("log", () => {});
  const started = await app.start({ cwd: root as string, mode: "sandboxed" });
  assert.ok(started.ok);
  if (!started.ok) return;
  const dir = join(state, "sidecars", started.session.id);
  assert.ok(existsSync(dir), "the sidecar's state must exist while the session runs");
  return app.stopAll().then(() => {
    assert.ok(!existsSync(dir), "and must be gone once the session is stopped");
  });
});

test("removing sidecar state is scoped to one session, and survives a directory that is already gone", () => {
  if (skip) return console.log(skip);
  const state = join(root as string, "remove-scope");
  mkdirSync(join(state, "sidecars", "s1", "policy"), { recursive: true });
  mkdirSync(join(state, "sidecars", "s2", "policy"), { recursive: true });
  assert.equal(removeSidecarState(state, "s1"), true);
  assert.ok(!existsSync(join(state, "sidecars", "s1")), "the named session's directory goes");
  assert.ok(existsSync(join(state, "sidecars", "s2")), "another session's must not");
  // Idempotent: a second stop, or a session that never had state, is not an error.
  assert.equal(removeSidecarState(state, "s1"), true);
  assert.equal(removeSidecarState(state, "never-existed"), true);
});

test("a SCRATCH session is sandboxed, so the mode gate does not exclude it", async () => {
  if (skip) return console.log(skip);
  /*
   * ADR-0018's verification table claimed "a scratch session spawns nothing" as verified/auto. It was not, and the claim
   * was misinformed rather than merely untested: "scratch" is NOT a launch mode (`LaunchMode` is "sandboxed" | "direct"),
   * it is a property of the cwd -- `isScratch` asks whether the cwd is inside `workspaceRoot`. A scratch session is
   * therefore SANDBOXED, passes the mode gate, and gets a browser like any other.
   *
   * Which is the right outcome, not a leak: it has a private workdir of its own and can serve a page from it. So the row
   * was deleted instead of tested, and this test records the real behaviour so the next reader is not misled the same way.
   */
  const state = join(root as string, "scratch-cwd");
  const workspaceRoot = join(root as string, "workspace");
  mkdirSync(join(workspaceRoot, "s1"), { recursive: true });
  const app = new Supervisor(config({ sidecar: true, stateRoot: state, workspaceRoot }) as never, {
    rememberOpenSessions: false,
  });
  app.on("error", () => {});
  app.on("log", () => {});
  const scratch = await app.start({ cwd: join(workspaceRoot, "s1"), mode: "sandboxed" });
  assert.ok(scratch.ok);
  if (!scratch.ok) return;
  assert.match(
    (await originOf(app, scratch.session.id)) ?? "",
    /^http:\/\/localhost:\d+$/,
    "a scratch session has a page to render",
  );
  return app.stopAll().then(() => undefined);
});

test("every test in this file that needs the private root SKIPS without it", () => {
  /*
   * The failure this holds, measured in CI on a green local tree: four tests used `root as string` before checking
   * `skip`, so with no `PI_CENTRAL_TEST_PRIVATE_ROOT` they passed `undefined` to `join` and threw
   * "The path argument must be of type string". Locally they PASSED, because this suite is habitually run with the
   * variable set -- so the local signal was green on every commit while CI was red.
   *
   * The check is structural rather than behavioural, because the defect is in the test file itself: a test that
   * exercises the supervisor cannot run without a private root, and the fix is only ever "guard it". Reading the
   * source is the honest way to hold that, and it fails loudly if someone adds another unguarded one.
   */
  const source = readFileSync(new URL("./sidecar-session.test.ts", import.meta.url), "utf8");
  const blocks = source.split(/^test\(/m).slice(1);
  const unguarded: string[] = [];
  for (const block of blocks) {
    const name = (/^"([^"]+)"/.exec(block) ?? [])[1] ?? "?";
    if (name.startsWith("every test in this file")) continue;
    const chunk = block.split(/^\}\);/m)[0] ?? "";
    if (/root as string/.test(chunk) && !/if \(skip\)/.test(chunk)) unguarded.push(name);
  }
  assert.deepEqual(unguarded, [], "these tests use root without guarding on skip, so CI cannot run them");
});

test("a browser that cannot be started names the missing interpreter on the session, not a shrug", async () => {
  if (skip) return console.log(skip);
  /*
   * The join that issue #299 needed and that no unit test covers on its own: the assembler's refusal has to survive the
   * supervisor. `#startSidecar`'s catch used to turn every thrown cause into the fixed sentence "the process could not be
   * spawned", so a reader with a deleted node path would have been told nothing useful even once the diagnosis existed.
   *
   * `process.execPath` and `PATH` are replaced rather than injected, because those are what the production call site
   * reads — an injected interpreter would prove the wiring works while leaving the defect's actual input untested. Both
   * are restored in the `finally`.
   */
  const realExec = process.execPath;
  const realPath = process.env["PATH"];
  const state = join(root as string, "stale-interpreter");
  const app = new Supervisor(config({ sidecar: true, stateRoot: state }) as never, { rememberOpenSessions: false });
  app.on("error", () => {});
  app.on("log", () => {});
  try {
    process.execPath = "/opt/homebrew/Cellar/node/0.0.0_0/bin/node";
    // Nothing here holds a node, so the bare-name fallback cannot resolve and the launch is refused rather than spawned.
    process.env["PATH"] = "/nonexistent";
    const started = await app.start({ cwd: root as string, mode: "sandboxed", sidecar: true });
    assert.ok(started.ok, "the session still starts: a missing browser is not fatal");
    if (!started.ok) return;
    const warnings = app.get(started.session.id)?.warnings ?? [];
    const browserWarning = warnings.find((w) => /session browser/i.test(w)) ?? "";
    assert.match(browserWarning, /interpreter is missing/, "the cause reaches the reader, naming the interpreter");
    assert.match(browserWarning, /0\.0\.0_0/, "and the path that went missing, which is the evidence");
    assert.ok(
      !/could not be spawned/.test(browserWarning),
      "NOT the fixed sentence that replaced every cause before this",
    );
    assert.equal(app.sidecarFor(started.session.id), undefined, "and no handle is kept for a launch that never ran");
  } finally {
    process.execPath = realExec;
    if (realPath === undefined) delete process.env["PATH"];
    else process.env["PATH"] = realPath;
  }
  return app.stopAll().then(() => undefined);
});

test("a session with no browser is told so, instead of being left to investigate", () => {
  if (skip) return console.log(skip);
  /*
   * Measured: the reader ticked the Settings switch, started a session, and asked it to screenshot its dev server. The
   * session had no sidecar, found no token, found a STALE `pi_central_sidecar` entry in `mcp-cache.json` from an earlier
   * session, and spent the turn concluding "the sidecar isn't registered" -- a registration gap was a plausible and
   * completely wrong reading of "this session was started without a browser".
   *
   * Silence was the defect: with nothing said, every explanation was equally available.
   */
  const quiet = sidecarPromptArgs(undefined, undefined, false);
  assert.deepEqual(quiet, [], "a machine that does not offer it says nothing: no noise about a feature it lacks");

  const told = sidecarPromptArgs(undefined, undefined, true);
  assert.equal(told[0], "--append-system-prompt");
  const text = told[1] ?? "";
  assert.match(text, /NO UI sidecar/, "the state is named, not implied");
  assert.match(text, /normal state, not a fault/, "and it is not dressed up as a failure");
  assert.match(text, /mcp-cache\.json/, "the stale cache is named, because it is the trap that misled a real session");
  assert.match(text, /not evidence/, "and explicitly discounted");
  assert.match(text, /Do NOT investigate/, "the instruction is to stop, not to diagnose");
  assert.match(text, /starts a NEW session/, "with the one action that changes it");
});
test("a sidecar that dies before it listens is not reported as healthy", async () => {
  if (skip) return console.log(skip);
  /*
   * THE false positive this file existed to hide, found while investigating a real report.
   *
   * `ready` used to be a race between the port and `exited`, with `Promise.resolve(port)` as one arm -- so it resolved on
   * a microtask and could never say no. Measured: with a safehouse path that does not exist, `ready` still resolved, so
   * "the sidecar started" was unfalsifiable. Six tests asserted `sidecarOrigin` off that lie, against a fixture whose
   * safehouse did not exist either.
   *
   * Now `ready` rejects, the handle is dropped, and the session says so. This is the test that would have caught it.
   */
  const state = join(root as string, "sidecar-dead");
  const app = new Supervisor(
    config({ sidecar: true, sidecarOffered: true, stateRoot: state, sandbox: { kind: "safehouse", binary: "/nonexistent/safehouse" } }) as never,
    { rememberOpenSessions: false },
  );
  app.on("error", () => {});
  app.on("log", () => {});
  const started = await app.start({ cwd: root as string, mode: "sandboxed", sidecar: true });
  assert.ok(started.ok, "the session still starts: a missing browser is not fatal");
  if (!started.ok) return;
  return new Promise<void>((done) => {
    setTimeout(() => {
      try {
        assert.equal(app.get(started.session.id)?.sidecarOrigin, undefined, "no origin: nothing is listening");
        assert.equal(app.sidecarFor(started.session.id), undefined, "and the dead handle is not kept");
        // The argv is composed SYNCHRONOUSLY, so a sidecar that dies a tick later is already in it -- a stated limit, not
        // an oversight: making it exact means making start() async. What must never be wrong is the claim the reader and
        // the agent read, which is `sidecarOrigin` above.
        const warned = (app.get(started.session.id)?.warnings ?? []).filter((w) => /session browser/i.test(w));
        assert.equal(warned.length, 1, "the absence is explained once, on the session");
        assert.match(warned[0] ?? "", /fault rather than a setting/, "naming it as a fault rather than a setting");
        done();
      } catch (error) {
        done();
        throw error;
      }
    }, 200);
  }).then(() => app.stopAll().then(() => undefined));
});

test("resuming a session honours the browser answer, like starting one", async () => {
  if (skip) return console.log(skip);
  /*
   * Measured gap: four call sites resume a session and none passed a sidecar, so a reopened session had no browser however
   * the switch was set — and resumed sessions are the COMMON case after a restart. The reader turns the feature on, reopens
   * yesterday`s frontend work, and gets a session that cannot see its own dev server; because a session with no browser is
   * also told nothing, it goes looking for why.
   *
   * Asserted through `resume` rather than through the UI, because the defect was in the middle of the path: the picker sent
   * the answer, the orchestrator understood it, and `resume` dropped it.
   */
  const state = join(root as string, "resume-sidecar");
  // The default is OFF and the resume asks for one: with the default on, a broken propagation would still produce a
  // sidecar and the test would pass while testing nothing. Falsified by removing the propagation, which is how that was
  // found -- the first version of this test used `sidecar: true` as the default and could not fail.
  const app = new Supervisor(config({ stateRoot: state, sidecar: false, sidecarOffered: true }) as never, {
    rememberOpenSessions: false,
  });
  app.on("error", () => {});
  app.on("log", () => {});
  const dir = join(root as string, "resumed-project");
  mkdirSync(dir, { recursive: true });
  const transcript = join(dir, "session.jsonl");
  writeFileSync(transcript, "");
  const historical = { path: transcript, cwd: dir, name: "resumed", updatedAt: Date.now(), bytes: 0, messageCount: 0, firstMessage: "" };
  const resumed = await app.resume(historical as never, { mode: "sandboxed", sidecar: true });
  assert.ok(resumed.ok);
  if (!resumed.ok) return;
  assert.ok(
    existsSync(join(state, "sidecars", resumed.session.id, "mcp.json")),
    "a resumed session that asked for a browser must be given one",
  );
  return app.stopAll().then(() => undefined);
});
