/**
 * The Box backend, judged by the interface it implements (ADR-0020, issue #310).
 *
 * Three kinds of test here, and the distinction matters because only the second is evidence about the
 * boundary:
 *
 *   1. **Admission.** Box passes the interface's own admission test, and the two properties that make it
 *      legal are the two that read worst: it REFUSES a unix-socket deny, and it confines the agent's own
 *      file tools through the filesystem list rather than through the policy.
 *
 *   2. **Dialect, checked by Box itself.** `box profile show` validates a profile without starting a
 *      workload, so a rendered profile can be handed to the real tool on any machine that has Box. This
 *      is the part that turns "the renderer emits the measured dialect" from a claim into a check — and
 *      it skips, loudly, where Box is absent rather than passing for the wrong reason.
 *
 *   3. **The narrowings.** Exact paths only, no socket deny, and a path that must exist. Each is a
 *      REFUSAL, because a note in a document does not stop a caller.
 *
 * The property Increment 9 must not lose is asserted directly: a deny must reach the [filesystem] list,
 * which is the surface every process in the box keeps to. A renderer that wrote it only into the policy
 * file would pass every other test here and fail that one.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { boxOracleEnv } from "./box-oracle-env.ts";
import {
  BOX_CAPABILITIES,
  BOX_POLICY_FILE,
  DEFAULT_INTERPRETER,
  boxBackend,
  makeBoxBackend,
  type BoxConfinement,
} from "../src/box-backend.ts";
import { UnsupportedRule, assessAdmission, type PathRule } from "../src/sandbox-backend.ts";

const dir = mkdtempSync(join(tmpdir(), "pi-central-box-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));

const workdir = join(dir, "project");
mkdirSync(workdir, { recursive: true });

const permit = (path: string): PathRule => ({
  effect: "permit",
  operations: ["read", "write"],
  target: { kind: "literal", path },
});
const forbid = (path: string, operations: PathRule["operations"] = ["read"]): PathRule => ({
  effect: "forbid",
  operations,
  target: { kind: "literal", path },
});

const render = (rules: PathRule[]) =>
  boxBackend.confine({ workdir, home: homedir(), rules }) as BoxConfinement;

/** A directory holding one rendered profile where Box will accept it, so the real tool can read it. */
function stage(rendered: BoxConfinement): string {
  const state = mkdtempSync(join(dir, "state-"));
  boxBackend.materialize(rendered, state, "s1");
  const outer = mkdtempSync(join(dir, "outer-"));
  mkdirSync(join(outer, ".box"), { recursive: true });
  cpSync(join(state, "s1.toml"), join(outer, ".box", "profile.toml"));
  cpSync(join(state, BOX_POLICY_FILE), join(outer, ".box", BOX_POLICY_FILE));
  return outer;
}

/** Is Box on PATH? Asked once, so the skip is a statement rather than a silent pass. */
const hasBox = ((): boolean => {
  try {
    execFileSync("box", ["--version"], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
})();

// --- 1. Admission ---------------------------------------------------------------------------------

test("Box passes the interface's admission test, so it is a candidate and not merely a tool", () => {
  assert.deepEqual(assessAdmission(boxBackend), []);
});

test("the two declarations that read worst are the two that make it legal", () => {
  // Stated as a test so a future edit cannot quietly improve the wording without evidence.
  assert.equal(BOX_CAPABILITIES.socketForbid, "refused");
  assert.equal(BOX_CAPABILITIES.bindsProcesses, "agent-and-its-file-tools");
  assert.equal(BOX_CAPABILITIES.conflictResolution, "forbid-over-permit");
  assert.ok(
    BOX_CAPABILITIES.statements.some((line) => /no unix-socket deny/.test(line)),
    "the socket limitation must be stated, not implied by the enum",
  );
});

test("a deny reaches the filesystem list, which is the surface every process in the box keeps to", () => {
  // THE property. Box's own documentation: a policy rule applies only to the box's shell and to Python in
  // the box, while the agent's own file tools follow the filesystem lists. So a renderer that wrote the
  // deny only into the policy would compile, run, confine a shell nobody uses, and leave the agent open.
  //
  // Falsified by removing the deny push from confine: the first assertion fails, because the path would
  // appear only in the policy text.
  const rendered = render([forbid(join(homedir(), ".ssh"))]);
  assert.deepEqual(
    rendered.deny.map((entry) => entry.path),
    ["~/.ssh"],
    "the deny must be an entry in [filesystem] deny, not only a rule in the policy",
  );
  assert.match(rendered.text, /\[filesystem\][\s\S]*deny = \[[\s\S]*~\/\.ssh/);
  assert.match(rendered.text, /NOT IN THE POLICY FILE/);
});

test("a write deny reaches deny_write as well as deny, so neither direction is left open", () => {
  const rendered = render([forbid(join(homedir(), ".config/git"), ["write"])]);
  assert.deepEqual(rendered.denyWrite.map((e) => e.path), ["~/.config/git"]);
  assert.deepEqual(rendered.deny.map((e) => e.path), ["~/.config/git"]);
});

test("a path under the operator home is spelled home-relative, which Box requires", () => {
  // Measured against Box 0.3.1: a rule comparing an absolute path under the operator home is REFUSED at
  // load — a path under the operator home is spelled ~/…, so write ~/.ssh. The spelling is load-bearing.
  const rendered = render([forbid(join(homedir(), ".ssh"))]);
  assert.deepEqual(rendered.deny.map((e) => e.path), ["~/.ssh"]);
});

test("a path outside the home is spelled absolutely, since Box has no shorthand for it", () => {
  assert.deepEqual(render([forbid("/etc/hosts")]).deny.map((e) => e.path), ["/etc/hosts"]);
});

// --- 2. The dialect, validated by Box itself ------------------------------------------------------

test("Box ACCEPTS the rendered profile (the check that makes the dialect a measurement)", { skip: !hasBox }, () => {
  // The interface types confine's return, so the cast is where a test says which backend it is testing.
  const outer = stage(
    boxBackend.confine({
      workdir,
      home: homedir(),
      rules: [permit(workdir), forbid(join(homedir(), ".ssh"))],
    }) as BoxConfinement,
  );
  const env = boxOracleEnv(join(dir, "box-oracle"));
  const out = execFileSync("box", ["profile", "show", ".box/profile.toml"], { cwd: outer, encoding: "utf8", env });
  assert.match(out, /Resolves for this directory/);
});

test("Box REFUSES a profile with no agent command, which is why one is emitted", { skip: !hasBox }, () => {
  // Measured: missing field command in agent. The test exists because the field is not obvious from a
  // complete profile, and a renderer that omitted it would produce a profile that cannot load at all.
  const outer = mkdtempSync(join(dir, "outer-"));
  mkdirSync(join(outer, ".box"), { recursive: true });
  writeFileSync(
    join(outer, ".box", "profile.toml"),
    'packs = []\n\n[profile]\nname = "no-command"\n\n[filesystem]\ndeny = []\n',
  );
  assert.throws(
    () => execFileSync("box", ["profile", "show", ".box/profile.toml"], {
      cwd: outer, stdio: "pipe", env: boxOracleEnv(join(dir, "box-oracle")),
    }),
    /missing field.*agent/i,
  );
});

test("the rendered profile is deterministic, so drift between two runs is diffable", () => {
  const rules = [permit(workdir), forbid(join(homedir(), ".ssh"))];
  const once = boxBackend.confine({ workdir, home: homedir(), rules }).text;
  assert.equal(once, boxBackend.confine({ workdir, home: homedir(), rules }).text);
});

test("materialize writes 0600 in a 0700 directory, and names the policy beside the profile", () => {
  const state = join(dir, "materialized");
  const file = boxBackend.materialize(render([forbid(join(homedir(), ".ssh"))]), state, "s1");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(state).mode & 0o777, 0o700);
  assert.match(readFileSync(join(state, BOX_POLICY_FILE), "utf8"), /forbid/);
});

test("materialize refuses an unsafe id and a policy from another dialect", () => {
  const rendered = render([forbid(join(homedir(), ".ssh"))]);
  assert.throws(() => boxBackend.materialize(rendered, dir, "../escape"), /unsafe id/);
  assert.throws(() => boxBackend.materialize({ text: "x", dialect: "sbpl" }, dir, "s1"), /sbpl/);
});

// --- 3. The narrowings, each a refusal ------------------------------------------------------------

test("a unix-socket deny is REFUSED, because net:connect carries a host and no socket path", () => {
  // ADR-0020's fourth row and issue #310's third criterion. Falsified by removing the connect arm from
  // classify: this then throws nothing, the socket deny is accepted, and the backend is the
  // accept-and-drop defect the interface exists to prevent.
  assert.throws(
    () => render([forbid("/tmp/ssh-agent.sock", ["connect"])]),
    (error: unknown) => {
      assert.ok(error instanceof UnsupportedRule);
      assert.match(error.message, /no unix-socket action/);
      return true;
    },
  );
});

test("a subpath deny is REFUSED rather than narrowed to its own directory", () => {
  // Box takes exact paths and refuses a system tree outright. Narrowing silently would deny the
  // directory's own entry and not the tree the caller asked about: a boundary that looks like the one
  // intended and is smaller.
  assert.throws(
    () =>
      render([
        { effect: "forbid", operations: ["read"], target: { kind: "subpath", path: join(homedir(), ".ssh") } },
      ]),
    (error: unknown) => {
      assert.ok(error instanceof UnsupportedRule);
      assert.match(error.message, /exact paths only/);
      return true;
    },
  );
});

test("a rule with no operations is refused, since applying it would deny nothing and say so", () => {
  assert.throws(() => render([forbid(join(homedir(), ".ssh"), [])]), UnsupportedRule);
});

test("a path that may be absent at launch is marked optional, and the profile says what that costs", () => {
  // Box cannot lower a deny for a path that does not exist, so an entry for one is written optional and
  // then does NOT hold until the path appears. Stated in the profile rather than left to be discovered.
  const outside = render([forbid(join(homedir(), ".ssh"))]);
  assert.equal(outside.deny[0]?.optional, true);
  assert.match(outside.text, /optional: absent at launch, not lowered/);

  // A path inside the workdir always exists, because the workdir was validated before composing.
  const inside = render([forbid(join(workdir, "secrets"))]);
  assert.equal(inside.deny[0]?.optional, false);
});

// --- The launch shape -----------------------------------------------------------------------------

test("the launch is profile-then-command, the shape the spike measured", () => {
  // run <profile> -- <args> hands the args to THAT profile agent. Four probe runs were lost to assuming a
  // flag, because "box run pi -- node x" gave pi "node x" as a PROMPT.
  const argv = boxBackend.launch({
    inner: { command: "node", args: ["--mode", "rpc"] },
    policy: "/state/s1.toml",
    workdir,
    deliver: ["GH_CONFIG_DIR"],
  });
  assert.equal(argv.command, "box");
  assert.deepEqual(argv.args, ["run", "/state/s1.toml", "--env-pass=GH_CONFIG_DIR", "--", "node", "--mode", "rpc"]);
});

test("the agent command is configurable, because a bare name is not every machine interpreter", () => {
  // The profile must name a command and the interface does not carry one; a factory is how that input
  // arrives without baking one machine layout into the renderer.
  const pinned = makeBoxBackend("/usr/local/bin/node");
  const rendered = pinned.confine({ workdir, home: homedir(), rules: [] }) as BoxConfinement;
  assert.match(rendered.text, /command = \["\/usr\/local\/bin\/node"\]/);
  const def = boxBackend.confine({ workdir, home: homedir(), rules: [] });
  assert.ok(def.text.includes('command = ["' + DEFAULT_INTERPRETER + '"]'));
});
