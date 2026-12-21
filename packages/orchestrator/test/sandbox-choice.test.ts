import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { BoxProfileSelection, freeProfileName } from "../src/box-profile-selection.ts";
import { bootSandbox, defaultConfig } from "../src/config.ts";
import { readSandboxChoice, saveSandboxChoice } from "../src/sandbox-choice.ts";

function install(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "pi-central-sandbox-choice-"));
  const home = join(root, "home");
  const stateRoot = join(home, ".config", "pi-central");
  const boxHome = join(home, ".strands", "box");
  const providerAgentDir = join(home, ".pi", "agent");
  const bin = join(root, "bin");
  const cwd = join(home, "project");
  const env = { HOME: home, PATH: [bin, "/usr/bin", "/bin"].join(delimiter) };
  const oldPath = process.env.PATH;
  process.env.PATH = env.PATH;
  t.after(() => {
    if (oldPath === undefined) delete process.env.PATH;
    else process.env.PATH = oldPath;
    rmSync(root, { recursive: true, force: true });
  });
  for (const path of [bin, cwd, providerAgentDir]) mkdirSync(path, { recursive: true });
  writeFileSync(join(bin, "safehouse"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  writeFileSync(join(bin, "box"), `#!${process.execPath}\n${String.raw`
    const fs = require('node:fs');
    const argv = process.argv.slice(2);
    const path = require('node:path').join(process.env.BOX_HOME ?? ${JSON.stringify(boxHome)}, 'profiles', argv[2] ?? '', 'profile.toml');
    if (argv[0] !== 'profile' || argv[1] !== 'show' || !fs.existsSync(path) || argv[2] === 'refused') {
      process.stderr.write('Box refused this fixture profile\n'); process.exit(1);
    }
  `}`, { mode: 0o700 });
  writeFileSync(join(providerAgentDir, "models.json"), JSON.stringify({ providers: {
    "sandbox-choice-fixture": { baseUrl: "https://example.test/v1", api: "openai-completions", models: [{ id: "model" }] },
  } }));
  const boot = () => bootSandbox(stateRoot, env, "darwin");
  const launch = boot();
  const config = { ...defaultConfig(), ...{ stateRoot, home, providerAgentDir }, sandbox: launch.sandbox, sandboxSelection: launch.selection };
  const service = new BoxProfileSelection(config, launch.selection, boxHome);
  const writeProfile = (name: string) => {
    const path = join(boxHome, "profiles", name, "profile.toml");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "# Operator-owned profile\n");
    return path;
  };
  const restart = () => JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", `
    import { defaultConfig } from ${JSON.stringify(new URL("../src/config.ts", import.meta.url).href)};
    const c = defaultConfig();
    console.log(JSON.stringify({sandbox: c.sandbox, source: c.sandboxSelection.source, sessions: c.sessionsRoot}));
  `], { env, encoding: "utf8" }));
  return { stateRoot, boxHome, cwd, env, service, boot, restart, writeProfile };
}

test("a fresh installation can create and remember a Box profile without selection variables", async (t) => {
  // Removing the save after acceptance or startup's read would put the child process back on Safehouse.
  const f = install(t);
  const client = {};
  assert.equal(f.service.facts().source, "default");
  assert.equal(f.service.requiresChoice(), true);
  assert.deepEqual(f.service.facts().active, { kind: "safehouse" });
  const preview = await f.service.operate(client, { action: "previewSelection", cwd: f.cwd });
  assert.equal(preview.status, "preview");
  assert.equal(readSandboxChoice(f.stateRoot), undefined);
  assert.ok(!existsSync(preview.preview.files[0]!));
  assert.equal((await f.service.operate({}, { action: "createSelection", ticket: preview.ticket })).status, "error");
  const saved = await f.service.operate(client, { action: "createSelection", ticket: preview.ticket });
  assert.equal(saved.status, "validated");
  assert.equal(saved.validation.status, "accepted");
  const facts = f.service.facts();
  assert.deepEqual(facts.saved, { kind: "box", profile: "pi-central" });
  assert.deepEqual(facts.active, { kind: "safehouse" });
  assert.equal(facts.restartRequired, true);
  assert.equal(f.service.requiresChoice(), true, "do not start a Safehouse session while waiting for activation");
  const restarted = f.restart();
  assert.equal(restarted.source, "saved");
  assert.equal(restarted.sandbox.profile, "pi-central");
  assert.match(restarted.sessions, /pi-central\/default\/agent\/agent\/sessions$/);
  assert.equal(statSync(join(f.stateRoot, "sandbox.json")).mode & 0o777, 0o600);
});

test("an existing named profile is validated and selected without changing its file", async (t) => {
  // Copying or generating the selected profile, or silently choosing the default, fails these comparisons.
  const f = install(t);
  const path = f.writeProfile("team-pi");
  f.writeProfile("refused");
  assert.deepEqual(f.service.facts().box?.profiles.map(({ name }) => name), ["refused", "team-pi"]);
  const rejected = await f.service.operate({}, { action: "useExisting", profile: "refused", cwd: f.cwd });
  assert.equal(rejected.status, "validated");
  assert.equal(rejected.validation.status, "refused");
  assert.equal(readSandboxChoice(f.stateRoot), undefined);
  const accepted = await f.service.operate({}, { action: "useExisting", profile: "team-pi", cwd: f.cwd });
  assert.equal(accepted.status, "validated");
  assert.equal(accepted.created, false);
  assert.equal(readFileSync(path, "utf8"), "# Operator-owned profile\n");
  assert.equal(f.restart().sandbox.profile, "team-pi");
});

test("pointing to a named profile remembers its Box home instead of copying it", async (t) => {
  // Ignoring the home or accepting an unrelated loose file would select the wrong identity on restart.
  const f = install(t);
  const alternate = join(dirname(f.boxHome), "alternate");
  const folder = join(alternate, "profiles", "owned");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, "profile.toml");
  writeFileSync(file, "# Keep my profile here\n");
  const loose = join(f.cwd, "profile.toml");
  writeFileSync(loose, "# Not installed\n");
  assert.equal((await f.service.operate({}, { action: "locateProfile", path: loose })).status, "error");
  const located = await f.service.operate({}, { action: "locateProfile", path: folder });
  assert.equal(located.status, "located");
  assert.equal(located.profile.path, realpathSync(file));
  assert.equal(readSandboxChoice(f.stateRoot), undefined);
  const result = await f.service.operate({}, { action: "useProfilePath", path: located.profile.path, cwd: f.cwd });
  assert.equal(result.status, "validated");
  assert.equal(result.validation.status, "accepted");
  const restarted = f.restart();
  assert.equal(restarted.sandbox.boxHome, realpathSync(alternate));
  assert.equal(restarted.sandbox.profile, "owned");
  assert.ok(restarted.sessions.startsWith(realpathSync(alternate) + "/storage/owned/"));
  assert.equal(readFileSync(file, "utf8"), "# Keep my profile here\n");
  assert.equal(existsSync(join(f.boxHome, "profiles", "owned")), false);
});

test("an installation already using Box can switch profiles but does not generate another starter", async (t) => {
  // A later visit to Settings must not grant generation rights that only first-run setup has.
  const f = install(t);
  f.writeProfile("team-pi");
  saveSandboxChoice(f.stateRoot, { kind: "box", profile: "team-pi" });
  const launch = f.boot();
  const service = new BoxProfileSelection({ ...defaultConfig(), stateRoot: f.stateRoot, sandbox: launch.sandbox }, launch.selection, f.boxHome);
  assert.equal(service.facts().box?.canCreateStarter, false);
  assert.equal((await service.operate({}, { action: "previewSelection", cwd: f.cwd })).status, "error");
  assert.deepEqual(readSandboxChoice(f.stateRoot), { kind: "box", profile: "team-pi" });
});

test("an explicit launch override does not replace the saved choice", async (t) => {
  // Applying the override to disk or hiding its source would give a different profile on the next plain start.
  const f = install(t);
  saveSandboxChoice(f.stateRoot, { kind: "box", profile: "saved" });
  const override = bootSandbox(f.stateRoot, { ...f.env, PI_CENTRAL_BOX_PROFILE: "override" }, "darwin");
  assert.equal(override.selection.source, "environment");
  assert.equal(override.sandbox.kind, "box");
  assert.equal(override.sandbox.profile, "override");
  const service = new BoxProfileSelection({ ...defaultConfig(), stateRoot: f.stateRoot, sandbox: override.sandbox }, override.selection);
  assert.equal((await service.operate({}, { action: "useExisting", profile: "different", cwd: f.cwd })).status, "error");
  assert.equal(service.facts().restartRequired, false);
  assert.equal(f.restart().sandbox.profile, "saved");
});

test("a previously used installation is not forced into setup, and a corrupt saved choice never falls back", async (t) => {
  // Treating every unset environment as first run would replace an established dashboard; treating corrupt as absent degrades its choice.
  const f = install(t);
  mkdirSync(f.stateRoot, { recursive: true });
  writeFileSync(join(f.stateRoot, "prefs.json"), "{}");
  assert.equal(f.boot().selection.required, false);
  assert.ok(f.boot().selection.box, "migration is still offered in Settings");
  writeFileSync(join(f.stateRoot, "sandbox.json"), '{"kind":"box","profile":"../profile.toml"}');
  assert.throws(f.boot, /Could not read the saved sandbox choice/);
});

test("a starter is offered under a free name when the default name is already taken", async (t) => {
  /*
   * Falsification: gate the offer on `starter.state === "missing"` — the shape this shipped with — and this fails
   * at the first assertion. Reported from a real run: a reader whose Box home already contained
   * `profiles/pi-central/` was shown only "use an existing profile", i.e. exactly the profile they had come to
   * replace, and never the generator. The capability was present and unreachable for the one reader most likely to
   * want it.
   */
  const f = install(t);
  f.writeProfile("pi-central");
  const facts = f.service.facts();
  assert.equal(facts.box?.canCreateStarter, true);
  assert.equal(facts.box?.starterName, "pi-central-2", "a name that is free, so nothing is overwritten");
  assert.equal(facts.box?.starter.name, "pi-central-2", "and the facts describe the file that would be written");

  // Creating it leaves the operator's own profile untouched.
  const before = readFileSync(join(f.boxHome, "profiles", "pi-central", "profile.toml"), "utf8");
  // ONE client object across both calls: the confirmation ticket is bound to the connection that previewed it.
  const client = {};
  const preview = await f.service.operate(client, { action: "previewSelection", name: facts.box?.starterName, cwd: f.cwd });
  assert.equal(preview.status, "preview");
  const created = await f.service.operate(client, { action: "createSelection", ticket: preview.ticket });
  assert.equal(created.status, "validated");
  assert.equal(readFileSync(join(f.boxHome, "profiles", "pi-central", "profile.toml"), "utf8"), before,
    "the existing profile is byte-for-byte unchanged");
  assert.ok(existsSync(join(f.boxHome, "profiles", "pi-central-2", "profile.toml")), "and the new one exists");
});

test("a free name is the first gap, and a taken name is refused rather than replaced", async (t) => {
  // Collisions matter because Box identifies a profile by its directory; two profiles must never share one.
  const f = install(t);
  for (const name of ["pi-central", "pi-central-2", "pi-central-4"]) f.writeProfile(name);
  assert.equal(f.service.facts().box?.starterName, "pi-central-3", "the gap is used, not the end of the list");
  assert.throws(() => freeProfileName("pi-central", Array.from({ length: 99 }, (_, i) => i === 0 ? "pi-central" : `pi-central-${i + 1}`)),
    /Every name from pi-central/);
});

test("an installation that chose Box can still go back to Safehouse", async (t) => {
  /*
   * Falsification: gate `canKeepSafehouse` on `sandbox.kind === "safehouse"` — the shape this shipped with — and
   * this fails. That gate made the flag false the moment Box was chosen, so "Use Safehouse instead" vanished from
   * the screen of the one reader who needs it: the one whose Box setup has just started refusing launches.
   *
   * An escape hatch reachable only while you do not need it is not an escape hatch. What this asserts is the whole
   * recovery story after a bad release: with a saved Box choice on disk and Safehouse installed, the choices screen
   * still offers Safehouse, quoting it writes `sandbox.json`, and the next launch reads it back as Safehouse.
   */
  const f = install(t);
  f.writeProfile("pi-central");
  saveSandboxChoice(f.stateRoot, { kind: "box", profile: "pi-central" });
  const launch = f.boot();
  assert.equal(launch.sandbox.kind, "box", "the launch is under Box, which is the situation being escaped");
  assert.equal(launch.selection.canKeepSafehouse, true, "Safehouse is installed, so the way back exists");

  const service = new BoxProfileSelection({ ...defaultConfig(), stateRoot: f.stateRoot, sandbox: launch.sandbox }, launch.selection, f.boxHome);
  assert.equal(service.facts().canKeepSafehouse, true, "and it is offered, not merely known");
  assert.equal((await service.operate({}, { action: "keepSafehouse" })).status, "savedSelection");
  assert.deepEqual(readSandboxChoice(f.stateRoot), { kind: "safehouse" });
  assert.equal(f.restart().sandbox.kind, "safehouse", "the next plain launch is Safehouse, with no variable to set");
});

test("a Safehouse choice that cannot be launched is reported, not hidden", async (t) => {
  /*
   * The deliberate limit of what this fix covers, asserted so it is not mistaken for a guarantee.
   *
   * `sandbox.json` is written BEFORE the restart that applies it, so it can say Safehouse while the running
   * installation has none on PATH. `required` is a property of the LAUNCH (unset environment on a fresh state
   * root), not of the saved file, so a choice that can no longer spawn does not re-open the choices screen by
   * itself — the reader gets there from Settings. What must be true either way is that `canKeepSafehouse`
   * reports the truth, so the screen and the Settings pane cannot offer a fallback this machine does not have.
   */
  const f = install(t);
  saveSandboxChoice(f.stateRoot, { kind: "safehouse" });
  writeFileSync(join(f.stateRoot, "prefs.json"), "{}");
  const launch = bootSandbox(f.stateRoot, { ...f.env, PATH: "/usr/bin:/bin" }, "darwin");
  assert.equal(launch.selection.saved?.kind, "safehouse");
  assert.equal(launch.selection.canKeepSafehouse, false, "a fallback that cannot launch is not reported as available");
  const service = new BoxProfileSelection({ ...defaultConfig(), stateRoot: f.stateRoot, sandbox: launch.sandbox }, launch.selection, f.boxHome);
  assert.equal(service.facts().canKeepSafehouse, false);
});

test("keeping the currently available Safehouse clears first-run setup without a restart", async (t) => {
  // If the choice were not saved, the first-run prompt would come back when the server restarts.
  const f = install(t);
  assert.equal(f.service.requiresChoice(), true);
  assert.equal((await f.service.operate({}, { action: "keepSafehouse" })).status, "savedSelection");
  assert.equal(f.service.requiresChoice(), false);
  assert.equal(f.service.facts().restartRequired, false);
  assert.equal(f.restart().source, "saved");
  assert.equal(f.restart().sandbox.kind, "safehouse");
});
