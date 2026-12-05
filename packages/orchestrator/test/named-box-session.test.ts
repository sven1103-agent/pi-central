import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { defaultConfig } from "../src/config.ts";
import { boxHostEnv } from "../src/named-box.ts";
import { Supervisor, type StartRequest } from "../src/supervisor.ts";

const PROFILE = "team-pi";
const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

function fixture(t: TestContext, browserEnabled = false) {
  // The browser's policy refuses a state directory under a shared temporary root.
  const root = mkdtempSync(join(process.cwd(), ".test-box-session-"));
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
    sandbox: { kind: "box", binary: box, profile: PROFILE, sidecarSafehouse: safehouse, sidecar: browserEnabled },
    pi,
    stateRoot,
    fragmentDir: join(stateRoot, "policy"),
    providerAgentDir,
    sidecar: false,
    sidecarPort: undefined,
    sidecarOffered: false,
  });
  supervisor.on("error", () => {});
  t.after(async () => {
    await supervisor.stopAll();
    if (original === undefined) delete process.env.TEST_BOX_PROVIDER_KEY;
    else process.env.TEST_BOX_PROVIDER_KEY = original;
    rmSync(root, { recursive: true, force: true });
  });
  function launches(): { argv: string[]; cwd: string; hasHostKey: boolean; hasRequestKey: boolean }[] {
    return readFileSync(log, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
  }
  const verdict = (message: string) => writeFileSync(join(cwd, "verdict"), message);
  verdict("accepted");
  return { root, cwd, stateRoot, providerAgentDir, supervisor, verdict, launches, box, providerKey };
}

test("a valid named Box profile is checked in the project before the exact session command runs", async (t) => {
  // Skipping preflight, validating in Pi Central's directory, or adding a pi positional breaks these argv assertions.
  const f = fixture(t);
  const started = await f.supervisor.start({ cwd: f.cwd });
  assert.ok(started.ok);
  const rpc = f.supervisor.rpcProcess(started.session.id)!;
  await rpc.send({ type: "get_state" });
  assert.equal(rpc.launch.command, f.box);
  assert.deepEqual(f.launches().map(({ argv, cwd }) => ({ argv, cwd })), [
    { argv: ["profile", "show", PROFILE], cwd: f.cwd },
    { argv: ["run", PROFILE, "--", "--mode", "rpc"], cwd: f.cwd },
  ]);
  assert.equal(started.session.command, `${f.box} run ${PROFILE} -- --mode rpc`);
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
  test(`Box refuses a profile that is ${problem} with Box's message and starts neither a session nor a sidecar`, async (t) => {
    // Ignoring Box's nonzero status, swallowing stderr, or starting the sidecar before preflight breaks this test.
    const f = fixture(t, true);
    f.verdict(diagnostic);
    assert.deepEqual(await f.supervisor.start({ cwd: f.cwd, sidecarPort: 4173 }), { ok: false, message: diagnostic });
    assert.deepEqual(f.launches().map((entry) => entry.argv), [["profile", "show", PROFILE]]);
    assert.ok(!existsSync(join(f.root, "safehouse-called")));
    assert.ok(!existsSync(join(f.root, "pi-called")));
    assert.ok(!existsSync(join(f.stateRoot, "sidecars")));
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
  assert.deepEqual(f.launches()[1]?.argv, ["run", PROFILE, "--", "--mode", "rpc", "--session", file]);
  assert.equal(started.session.command, `${f.box} run ${PROFILE} -- --mode rpc --session '${file}'`);
});

test("a Box profile that has not opted in cannot receive browser arguments", async (t) => {
  // Without the installation gate, a stale request starts Safehouse and adds an option stock @box/pi rejects.
  const f = fixture(t);
  const started = await f.supervisor.start({ cwd: f.cwd, sidecar: true, sidecarPort: 4173 });
  assert.ok(started.ok);
  await f.supervisor.rpcProcess(started.session.id)!.send({ type: "get_state" });
  assert.deepEqual(f.launches()[1]?.argv, ["run", PROFILE, "--", "--mode", "rpc"]);
  assert.ok(!existsSync(join(f.root, "safehouse-called")));
  assert.ok(started.session.warnings.some((warning) => warning.includes("the Box profile must load a Pi extension")));
});

test("Box keeps explicitly enabled browser options on Pi's side of the separator", async (t) => {
  // Dropping or misplacing the Model Context Protocol config or prompt breaks this assertion against the spawned argv.
  const f = fixture(t, true);
  const started = await f.supervisor.start({ cwd: f.cwd, sidecarPort: 4173 });
  assert.ok(started.ok);
  const rpc = f.supervisor.rpcProcess(started.session.id)!;
  await rpc.send({ type: "get_state" });
  const argv = f.launches()[1]?.argv;
  const config = join(f.stateRoot, "sidecars", started.session.id, "mcp.json");
  assert.deepEqual(argv?.slice(0, -1), ["run", PROFILE, "--", "--mode", "rpc", "--mcp-config", config, "--append-system-prompt"]);
  assert.match(argv!.at(-1)!, /localhost:4173/);
  assert.equal(rpc.launch.env.PI_CENTRAL_DEV_PORT, "4173");
  const token = rpc.launch.env.PI_CENTRAL_SIDECAR_TOKEN;
  assert.ok(token);
  assert.match(readFileSync(config, "utf8"), /\$\{PI_CENTRAL_SIDECAR_TOKEN\}/);
  assert.ok(!readFileSync(config, "utf8").includes(token));
  assert.ok(!started.session.command.includes(token));
  assert.ok(started.session.command.includes(`--mcp-config ${config} --append-system-prompt`));
});

test("Box resolves host Pi rather than npm's checkout Pi when launched by an npm script", () => {
  // Without filtering, the first PATH entry selects the project's Pi; Box's pack cannot read its hoisted jiti.
  const workspaceBin = "/checkout/node_modules/.bin";
  const systemBin = "/opt/bin";
  const hostPath = [workspaceBin, ".", systemBin, "/usr/bin"].join(delimiter);
  const viaNpm = boxHostEnv(undefined, { PATH: hostPath, npm_lifecycle_event: "server", BOX_FIXTURE_KEY: "sentinel" });
  assert.equal(viaNpm.PATH, [systemBin, "/usr/bin"].join(delimiter));
  assert.equal(viaNpm.BOX_FIXTURE_KEY, "sentinel");
  const fromShell = boxHostEnv(undefined, { PATH: hostPath });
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
