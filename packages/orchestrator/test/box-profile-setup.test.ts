import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { BoxProfileSetup } from "../src/box-profile-setup.ts";
import { defaultConfig } from "../src/config.ts";
import { allowsBoxSetup } from "../src/transport.ts";

function fixture(t: TestContext, refuses = false) {
  const root = mkdtempSync(join(tmpdir(), "box-profile-setup-"));
  const home = join(root, "home");
  const cwd = join(home, "workspace");
  const agentDir = join(home, ".pi", "agent");
  const stateRoot = join(root, "state");
  const boxHome = join(root, "custom box home");
  const profilePath = join(boxHome, "profiles", "review-pi", "profile.toml");
  const binary = join(root, "box.cjs");
  const log = join(root, "show.json");
  const credential = "fixture-do-not-serialize";
  const activeName = "box-setup-active";
  const inactiveName = "box-setup-inactive";
  const hostKey = "BOX_SETUP_ACTIVE_API_KEY";
  const missingKey = "BOX_SETUP_INACTIVE_API_KEY";
  const saved = new Map([hostKey, missingKey].map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });
  process.env[hostKey] = credential;
  delete process.env[missingKey];
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  const modelConfig = (name: string) => ({
    baseUrl: `https://${name}.example/v1`, api: "openai-completions", apiKey: credential,
    headers: { "X-Auth": credential }, models: [{ id: "first", headers: { "X-Model-Key": credential } }, { id: "preferred" }],
  });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: {
    [activeName]: modelConfig(activeName), [inactiveName]: modelConfig(inactiveName),
  } }));
  const settingsFile = join(agentDir, "settings.json");
  writeFileSync(settingsFile, JSON.stringify({ enabledModels: [`${activeName}/preferred`] }));
  writeFileSync(binary, `#!${process.execPath}\n${String.raw`
    const fs = require('node:fs');
    fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(),
      profileAlreadyWritten: fs.existsSync(${JSON.stringify(profilePath)}) }));
    if (${refuses}) { process.stderr.write('box: fixture refused\n'); process.exit(1); }
    process.stdout.write(process.env.${hostKey});
  `}`, { mode: 0o700 });
  const sandbox = { kind: "box", profile: "review-pi", binary } as const;
  const setup = new BoxProfileSetup({ ...defaultConfig(), sandbox, home, stateRoot, providerAgentDir: agentDir }, sandbox, boxHome);
  return { setup, cwd, stateRoot, boxHome, profilePath, log, credential, settingsFile, activeName, inactiveName };
}

const ignore = () => {};

test("a missing profile is previewed without writing and is checked by Box only after confirmation", async (t) => {
  // A write during preview, a host credential in the receipt, or validation before publishing will fail this test.
  const f = fixture(t);
  const client = {};
  assert.equal(f.setup.facts().state, "missing");
  const preview = await f.setup.operate(client, { action: "preview", cwd: "~/workspace" }, ignore);
  assert.equal(preview.status, "preview");
  assert.equal(preview.preview.model, `${f.activeName}/preferred`);
  assert.deepEqual(preview.preview.providers.map(({ name, route }) => [name, route]), [
    [f.activeName, "active"], [f.inactiveName, "inactive"],
  ]);
  assert.ok(preview.preview.files.includes(f.profilePath));
  assert.ok(preview.preview.notes.some((note) => note.includes("Custom request headers are not copied")));
  assert.ok(!JSON.stringify(preview).includes(f.credential));
  assert.ok(!existsSync(f.profilePath) && !existsSync(f.stateRoot) && !existsSync(f.log));

  const otherClient = await f.setup.operate({}, { action: "create", ticket: preview.ticket }, ignore);
  assert.equal(otherClient.status, "error", "another connection cannot confirm a review it didn't request");
  assert.ok(!existsSync(f.profilePath));

  const created = await f.setup.operate(client, { action: "create", ticket: preview.ticket }, ignore);
  assert.equal(created.status, "validated");
  assert.equal(created.created, true);
  assert.equal(created.validation.status, "accepted");
  assert.ok(!JSON.stringify(created).includes(f.credential));
  assert.deepEqual(JSON.parse(readFileSync(f.log, "utf8")), {
    argv: ["profile", "show", "review-pi"], cwd: realpathSync(f.cwd), profileAlreadyWritten: true,
  });
  for (const file of preview.preview.files) assert.ok(!readFileSync(file, "utf8").includes(f.credential), file);
  assert.equal(f.setup.facts().state, "present");
  assert.equal((await f.setup.operate(client, { action: "create", ticket: preview.ticket }, ignore)).status, "error");
  assert.equal((await f.setup.operate(client, { action: "preview", cwd: f.cwd }, ignore)).status, "error");
});

test("a check with no folder uses Pi Central’s own, because a project is not a prerequisite", async (t) => {
  // Reading `cwd` from the wire, or defaulting to $HOME, makes setup ask for a project or refuse outright:
  // measured, `box profile show` from a home folder answers "box won't hand an agent your whole home".
  const f = fixture(t);
  const client = {};
  const preview = await f.setup.operate(client, { action: "preview" }, ignore);
  assert.equal(preview.status, "preview");
  assert.equal(preview.cwd, realpathSync(join(f.stateRoot, "box-profile-check")));
  assert.equal(preview.preview.cwd, preview.cwd);
  const created = await f.setup.operate(client, { action: "create", ticket: preview.ticket }, ignore);
  assert.equal(created.status, "validated");
  assert.deepEqual(JSON.parse(readFileSync(f.log, "utf8")), {
    argv: ["profile", "show", "review-pi"], cwd: preview.cwd, profileAlreadyWritten: true,
  });
  const validated = await f.setup.operate(client, { action: "validate" }, ignore);
  assert.equal(validated.status, "validated");
  assert.equal(validated.cwd, preview.cwd);
});

test("a profile that appears after preview is left intact", async (t) => {
  // Removing the final existence check or using replacing writes could overwrite the operator's file.
  const f = fixture(t);
  const client = {};
  const preview = await f.setup.operate(client, { action: "preview", cwd: f.cwd }, ignore);
  assert.equal(preview.status, "preview");
  mkdirSync(dirname(f.profilePath), { recursive: true });
  writeFileSync(f.profilePath, "# Operator's profile\n");
  const created = await f.setup.operate(client, { action: "create", ticket: preview.ticket }, ignore);
  assert.equal(created.status, "error");
  assert.equal(readFileSync(f.profilePath, "utf8"), "# Operator's profile\n");
  assert.ok(!existsSync(f.stateRoot));
});

test("changing the previewed model requires a new review before Pi Central writes anything", async (t) => {
  // Without the fingerprint check an approved profile can differ from the file that is actually written.
  const f = fixture(t);
  const client = {};
  const preview = await f.setup.operate(client, { action: "preview", cwd: f.cwd }, ignore);
  assert.equal(preview.status, "preview");
  writeFileSync(f.settingsFile, JSON.stringify({ enabledModels: [`${f.activeName}/first`] }));
  const created = await f.setup.operate(client, { action: "create", ticket: preview.ticket }, ignore);
  assert.equal(created.status, "error");
  assert.match(created.message, /preview has changed/);
  assert.ok(!existsSync(f.profilePath) && !existsSync(f.stateRoot));
});

test("Box refusal after creation does not remove or regenerate the operator's new profile", async (t) => {
  // Treating a refusal as authorization to rewrite or delete would violate write-once ownership.
  const f = fixture(t, true);
  const client = {};
  const preview = await f.setup.operate(client, { action: "preview", cwd: f.cwd }, ignore);
  assert.equal(preview.status, "preview");
  const created = await f.setup.operate(client, { action: "create", ticket: preview.ticket }, ignore);
  assert.equal(created.status, "validated");
  assert.equal(created.created, true);
  assert.deepEqual(created.validation, { status: "refused", message: "box: fixture refused" });
  assert.ok(existsSync(f.profilePath));
  assert.equal((await f.setup.operate(client, { action: "preview", cwd: f.cwd }, ignore)).status, "error");
});

test("Box setup refuses browser requests from a different origin, even on loopback", async () => {
  // Checking only the remote address or only matching the Host header would accept a remote page's browser.
  const request = (remoteAddress: string, host: string, origin?: string) =>
    ({ socket: { remoteAddress }, headers: { host, ...(origin === undefined ? {} : { origin }) } }) as IncomingMessage;
  assert.equal(allowsBoxSetup(request("127.0.0.1", "localhost:8787", "http://localhost:8787")), true);
  assert.equal(allowsBoxSetup(request("127.0.0.1", "localhost:8787", "http://localhost:9999")), false);
  assert.equal(allowsBoxSetup(request("127.0.0.1", "foreign.example:8787", "http://foreign.example:8787")), false);
  assert.equal(allowsBoxSetup(request("192.0.2.2", "localhost:8787")), false);
});
