import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { defaultConfig } from "../src/config.ts";
import { boxHostEnv } from "../src/named-box.ts";
import { Supervisor, type StartRequest } from "../src/supervisor.ts";

const PROFILE = "team-pi";
const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

/**
 * Fixture roots this process created and has not removed yet.
 *
 * `t.after` runs only when a test finishes normally, so an interrupted run (Ctrl-C) left
 * `.test-box-session-*` in the checkout for good, where `git status` listed it as untracked. `exit`
 * does not run on SIGINT (measured), so the signals are handled too: the sweep removes every live
 * root, then the process exits with the conventional signal status.
 */
const createdRoots = new Set<string>();

function sweepCreatedRoots(): void {
  for (const root of createdRoots) rmSync(root, { recursive: true, force: true });
  createdRoots.clear();
}

process.on("exit", sweepCreatedRoots);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    sweepCreatedRoots();
    process.exit(signal === "SIGINT" ? 130 : 143);
  });
}

function fixture(t: TestContext, browserEnabled = false) {
  // The browser's policy refuses a state directory under a shared temporary root.
  const root = mkdtempSync(join(process.cwd(), ".test-box-session-"));
  createdRoots.add(root);
  const cwd = join(root, "project with spaces");
  const stateRoot = join(root, "state");
  const providerAgentDir = join(root, "host-pi-agent");
  const box = join(root, "box.cjs");
  const safehouse = join(root, "safehouse.cjs");
  const pi = join(root, "pi.cjs");
  const log = join(root, "launches.jsonl");
  const providerKey = "not-a-real-provider-key";
  mkdirSync(cwd);
  mkdirSync(providerAgentDir);
  writeFileSync(join(providerAgentDir, "auth.json"), JSON.stringify({
    provider: { type: "api_key", key: "!security find-generic-password -ws example" },
  }));
  const nodeScript = (file: string, body: string) => writeFileSync(file, `#!${process.execPath}\n${body}`, { mode: 0o755 });
  nodeScript(box, String.raw`
    const fs = require('node:fs');
    const argv = process.argv.slice(2);
    fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv, cwd: process.cwd(),
      hasHostKey: process.env.TEST_BOX_PROVIDER_KEY === ${JSON.stringify(providerKey)},
      hasRequestKey: process.env.REQUEST_PROVIDER_KEY !== undefined,
    }) + '\n');
    if (argv[0] === 'profile') {
      const verdict = fs.readFileSync('verdict', 'utf8');
      if (verdict !== 'accepted') {
        process.stderr.write(verdict + '\n');
        process.exit(1);
      }
      // A real profile report can print forwarded environment values. This must stay off the wire.
      process.stdout.write('Resolved options: ' + process.env.TEST_BOX_PROVIDER_KEY + '\n');
      process.exit(0);
    }
    const lines = require('node:readline').createInterface({ input: process.stdin });
    lines.on('line', (line) => {
      const { id, type } = JSON.parse(line);
      process.stdout.write(JSON.stringify({ id, type: 'response', command: type, success: true, data: {} }) + '\n');
    });
  `);
  nodeScript(safehouse, `
    require('node:fs').writeFileSync(${JSON.stringify(join(root, "safehouse-called"))}, '');
    process.stderr.write('sidecar listening on 127.0.0.1:47819 origin=http://localhost:4173\\n');
    process.stdin.resume();
  `);
  nodeScript(pi, `require('node:fs').writeFileSync(${JSON.stringify(join(root, "pi-called"))}, ''); process.stdin.resume();`);
  const original = process.env.TEST_BOX_PROVIDER_KEY;
  process.env.TEST_BOX_PROVIDER_KEY = providerKey;
  const supervisor = new Supervisor({
    ...defaultConfig(),
    sandbox: { kind: "box", binary: box, profile: PROFILE },
    pi,
    stateRoot,
    fragmentDir: join(stateRoot, "policy"),
    providerAgentDir,
  });
  supervisor.on("error", () => {});
  t.after(async () => {
    await supervisor.stopAll();
    if (original === undefined) delete process.env.TEST_BOX_PROVIDER_KEY;
    else process.env.TEST_BOX_PROVIDER_KEY = original;
    rmSync(root, { recursive: true, force: true });
    createdRoots.delete(root);
  });
  function launches(): { argv: string[]; cwd: string; hasHostKey: boolean; hasRequestKey: boolean }[] {
    return readFileSync(log, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
  }
  const verdict = (message: string) => writeFileSync(join(cwd, "verdict"), message);
  verdict("accepted");
  return { root, cwd, stateRoot, providerAgentDir, supervisor, verdict, launches, box, providerKey };
}

/** The session argv without the fixed dev-server paragraph, which every Box session carries. */
function withoutDevPrompt(argv: readonly string[]): string[] {
  const index = argv.indexOf("--append-system-prompt");
  return index === -1 ? [...argv] : [...argv.slice(0, index), ...argv.slice(index + 2)];
}

test("a valid named Box profile is checked in the project before the exact session command runs", async (t) => {
  // Skipping preflight, validating in Pi Central's directory, or adding a pi positional breaks these argv assertions.
  const f = fixture(t);
  const started = await f.supervisor.start({ cwd: f.cwd });
  assert.ok(started.ok);
  const rpc = f.supervisor.rpcProcess(started.session.id)!;
  await rpc.send({ type: "get_state" });
  assert.equal(rpc.launch.command, f.box);
  assert.deepEqual(f.launches().map(({ argv, cwd }) => ({ argv: withoutDevPrompt(argv), cwd })), [
    { argv: ["profile", "show", PROFILE], cwd: f.cwd },
    { argv: ["run", PROFILE, "--", "--mode", "rpc"], cwd: f.cwd },
  ]);
  assert.ok(f.launches()[1]?.argv.includes("--append-system-prompt"));
  assert.ok(started.session.command.startsWith(`${f.box} run ${PROFILE} -- --mode rpc`));
  assert.equal(started.session.box?.profile, PROFILE);
  assert.equal(started.session.box?.validation.status, "accepted");
  assert.ok(started.session.box?.limits.some((limit) => limit.includes("unix socket")));
  assert.ok(!JSON.stringify(started.session).includes(f.providerKey));
  assert.ok(!existsSync(join(f.stateRoot, "policy")), "no Safehouse fragment is materialized");
  assert.ok(!existsSync(join(f.providerAgentDir, "pi-central")), "Box does not provision the host's Pi extensions");
  assert.ok(!started.session.warnings.some((warning) => warning.includes("!security")), "the host's Pi auth is not in use");
});

for (const [problem, diagnostic] of [
  ["missing", "box: error: no profile named team-pi"],
  ["invalid", "box: error: a filesystem grant points at a missing directory\n  edit [agent.filesystem]"],
] as const) {
  test(`Box refuses a profile that is ${problem} with Box's message and starts no session`, async (t) => {
    // Ignoring Box's nonzero status, or swallowing stderr, breaks this test.
    const f = fixture(t);
    f.verdict(diagnostic);
    assert.deepEqual(await f.supervisor.start({ cwd: f.cwd }), { ok: false, message: diagnostic });
    assert.deepEqual(f.launches().map((entry) => entry.argv), [["profile", "show", PROFILE]]);
    assert.ok(!existsSync(join(f.root, "pi-called")));
  });
}

test("Box resume keeps the transcript option after the separator and the Inspector preserves the path", async (t) => {
  // Moving --session before Box's separator or reporting the original argv drops a required Pi option.
  const f = fixture(t);
  const file = join(f.cwd, "my session.jsonl");
  writeFileSync(file, JSON.stringify({ type: "session", id: "box-session", cwd: f.cwd }) + "\n");
  const started = await f.supervisor.resume({
    path: file, cwd: f.cwd, id: "box-session", created: "", modifiedMs: 0, bytes: 0,
    messageCount: 0, firstMessage: "", cwdExists: true, scratch: false,
  });
  assert.ok(started.ok);
  const rpc = f.supervisor.rpcProcess(started.session.id)!;
  await rpc.send({ type: "get_state" });
  assert.deepEqual(withoutDevPrompt(f.launches()[1]?.argv ?? []), ["run", PROFILE, "--", "--mode", "rpc", "--session", file]);
  const command = started.session.command;
  assert.ok(command.indexOf("--session") > command.indexOf(" -- "), "the transcript option stays after Box's separator");
  assert.ok(command.includes(`--session '${file}'`));
});

test("Box resolves host Pi rather than npm's checkout Pi when launched by an npm script", () => {
  // Without filtering, the first PATH entry selects the project's Pi; Box's pack cannot read its hoisted jiti.
  const workspaceBin = "/checkout/node_modules/.bin";
  const systemBin = "/opt/bin";
  const hostPath = [workspaceBin, ".", systemBin, "/usr/bin"].join(delimiter);
  const viaNpm = boxHostEnv({ PATH: hostPath, npm_lifecycle_event: "server", BOX_FIXTURE_KEY: "sentinel" });
  assert.equal(viaNpm.PATH, [systemBin, "/usr/bin"].join(delimiter));
  assert.equal(viaNpm.BOX_FIXTURE_KEY, "sentinel");
  const fromShell = boxHostEnv({ PATH: hostPath });
  assert.equal(fromShell.PATH, [workspaceBin, systemBin, "/usr/bin"].join(delimiter));
});

test("the installation selects Box while provider values stay on the Box host side", async (t) => {
  // Taking the request's sandbox or reusing Safehouse's environment / env-pass logic breaks this test.
  const f = fixture(t);
  const request = { cwd: f.cwd, sandbox: { kind: "safehouse" }, env: { REQUEST_PROVIDER_KEY: "not-a-real-key" } };
  const started = await f.supervisor.start(request as StartRequest);
  assert.ok(started.ok);
  await f.supervisor.rpcProcess(started.session.id)!.send({ type: "get_state" });
  const entries = f.launches();
  assert.equal(entries.length, 2);
  for (const entry of entries) {
    assert.equal(entry.hasHostKey, true, "Box needs the host variable to resolve an env:// route");
    assert.equal(entry.hasRequestKey, false, "Pi Central's Safehouse-only injection may not configure a Box workload");
    assert.ok(!entry.argv.some((arg) => /env-pass|TEST_BOX_PROVIDER_KEY/.test(arg)));
  }
  assert.equal(started.session.box?.profile, PROFILE);
});

test("an unknown session mode cannot bypass Box validation", async (t) => {
  // The transport can supply a raw mode string. Without this guard policy assembly would still launch Box.
  const f = fixture(t);
  f.verdict("box: error: missing profile");
  const request = { cwd: f.cwd, mode: "box" };
  const result = await f.supervisor.start(request as unknown as StartRequest);
  assert.deepEqual(result, { ok: false, message: "Unknown session launch mode. Use sandboxed or direct." });
  assert.ok(!existsSync(join(f.root, "launches.jsonl")));
});

test("explicit direct mode still skips Box preflight and reports no isolation", async (t) => {
  // Treating direct as an alias for the installation's sandbox would try to resolve the refused profile.
  const f = fixture(t);
  f.verdict("box: error: missing profile");
  const started = await f.supervisor.start({ cwd: f.cwd, mode: "direct" });
  assert.ok(started.ok);
  assert.match(started.session.isolation, /^NONE/);
  assert.equal(started.session.box, undefined);
  assert.ok(!existsSync(join(f.root, "launches.jsonl")));
});

test("check-config reports the selected profile, validation and limits without publishing the resolved report", { skip: !["darwin", "linux"].includes(process.platform) }, (t) => {
  // A leftover Safehouse-only readout or a verbatim successful profile report fails this test.
  const f = fixture(t);
  const env = { ...process.env, PI_CENTRAL_SANDBOX: "box", PI_CENTRAL_BOX: f.box, PI_CENTRAL_BOX_PROFILE: PROFILE };
  const check = () => spawnSync(process.execPath, [CLI, "check-config", "--cwd", f.cwd, "--json"], { encoding: "utf8", env });
  const accepted = check();
  assert.equal(accepted.status, 0, accepted.stderr);
  const status = JSON.parse(accepted.stdout);
  assert.equal(status.backend, "Strands Box");
  assert.equal(status.decides.profile.value, PROFILE);
  assert.match(status.decides.validation.value, /^accepted:/);
  assert.ok(!accepted.stdout.includes(f.providerKey));
  f.verdict("box: error: profile refused");
  const refused = check();
  assert.equal(refused.status, 1, refused.stderr);
  assert.equal(JSON.parse(refused.stdout).decides.validation.value, "refused: box: error: profile refused");
});

/**
 * An interrupted run removes the fixture roots it created.
 *
 * The root is created under `process.cwd()` on purpose (the browser's policy refuses a shared temporary
 * root), so a run killed with Ctrl-C left `.test-box-session-*` in the checkout permanently and
 * `git status` listed it as untracked. Measured: `t.after` is not reached on SIGINT, and Node does not
 * emit `exit` either — hence the signal handlers beside it.
 *
 * Falsification: delete the SIGINT/SIGTERM handlers and this test finds the directory still there.
 */
test("an interrupted run removes the fixture roots it created", async (t) => {
  if (process.env.PI_CENTRAL_NAMED_BOX_PROBE === "1") {
    t.skip("this process IS the interrupted run");
    return;
  }
  const base = mkdtempSync(join(tmpdir(), "pi-central-named-box-interrupt-"));
  const file = fileURLToPath(new URL(import.meta.url));
  const child = spawn(process.execPath, [file], {
    cwd: base,
    env: { ...process.env, PI_CENTRAL_NAMED_BOX_PROBE: "1" },
    stdio: "ignore",
  });
  try {
    let roots: string[] = [];
    for (let attempt = 0; attempt < 200 && roots.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      roots = readdirSync(base).filter((name) => name.startsWith(".test-box-session-"));
    }
    assert.ok(roots.length > 0, "the fixture never created a root to interrupt");
    child.kill("SIGINT");
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));
    const left = readdirSync(base).filter((name) => name.startsWith(".test-box-session-"));
    assert.deepEqual(left, [], "an interrupted run must not leave its fixture root behind");
  } finally {
    child.kill("SIGKILL");
    rmSync(base, { recursive: true, force: true });
  }
});
