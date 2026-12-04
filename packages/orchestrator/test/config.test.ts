import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  checkWorkspaceRoot,
  defaultConfig,
  isScratch,
  resolveAgentRoot,
  resolveSandboxInstallation,
  resolveSessionsRoot,
  scratchDirFor,
  type Config,
} from "../src/config.ts";
import { discover, sessionAt } from "../src/registry.ts";

const dir_base = mkdtempSync(join(tmpdir(), "pi-central-config-"));
process.on("exit", () => rmSync(dir_base, { recursive: true, force: true }));

const HOME = "/Users/tester";

test("a named Box profile selects Box without changing the JSON policy setting", () => {
  // Reusing the old variable for both artifacts would select Box for the JSON-policy-only case.
  assert.deepEqual(resolveSandboxInstallation({ PI_CENTRAL_POLICY_PROFILE: "team" }), { kind: "safehouse", binary: "safehouse" });
  assert.deepEqual(resolveSandboxInstallation({ PI_CENTRAL_BOX_PROFILE: "team", PI_CENTRAL_BOX: "/usr/local/bin/box" }), {
    kind: "box", binary: "/usr/local/bin/box", profile: "team", sidecarSafehouse: "safehouse",
  });
  assert.deepEqual(resolveSandboxInstallation({ PI_CENTRAL_SANDBOX: "box" }), {
    kind: "box", binary: "box", profile: "pi-central", sidecarSafehouse: "safehouse",
  });
});

test("Box configuration refuses ambiguous backend and path-like values", () => {
  // Accepting a path would let Box interpret the launch as a path-based rather than named profile.
  for (const name of ["", "--help", "../team", "./profile.toml", "profile.toml"]) {
    assert.throws(() => resolveSandboxInstallation({ PI_CENTRAL_BOX_PROFILE: name }), /bare Box profile name/);
  }
  assert.throws(() => resolveSandboxInstallation({ PI_CENTRAL_SANDBOX: "typo" }), /safehouse or box/);
  assert.throws(() => resolveSandboxInstallation({ PI_CENTRAL_SANDBOX: "safehouse", PI_CENTRAL_BOX_PROFILE: "team" }), /Unset PI_CENTRAL_BOX_PROFILE/);
  assert.throws(() => resolveSandboxInstallation({ PI_CENTRAL_SANDBOX: "box", PI_CENTRAL_BOX: "./box" }), /project-relative path/);
});

test("Box history lists and reopens transcripts in the pack's actual agent storage", async () => {
  // The old single-agent path makes both public lookups miss a transcript that exists on disk.
  const boxHome = join(dir_base, "custom-box-home");
  const sandbox = resolveSandboxInstallation({ PI_CENTRAL_BOX_PROFILE: "my-profile" });
  const cwd = join(dir_base, "box-project");
  const project = join(boxHome, "storage", "my-profile", "default", "agent", "agent", "sessions", "--box-project--");
  mkdirSync(cwd);
  mkdirSync(project, { recursive: true });
  const path = join(project, "2026-12-03T09-35-36-471Z_example.jsonl");
  writeFileSync(path, JSON.stringify({ type: "session", version: 3, id: "example", cwd }) + "\n");

  const config = { ...defaultConfig(), sandbox, sessionsRoot: resolveSessionsRoot(sandbox, { BOX_HOME: boxHome }) };
  assert.deepEqual((await discover(config)).sessions.map((session) => session.path), [path]);
  assert.equal((await sessionAt(config, path))?.path, realpathSync(path));
});

test("an explicit session root overrides the default Box layout", () => {
  // A hardcoded pack path would break profiles whose storage is somewhere else.
  const sandbox = resolveSandboxInstallation({ PI_CENTRAL_BOX_PROFILE: "my-profile" });
  assert.equal(resolveSessionsRoot(sandbox, { PI_SESSIONS_DIR: "/custom/sessions" }, HOME), "/custom/sessions");
  assert.equal(resolveSessionsRoot(sandbox, {}, HOME), join(HOME, ".strands/box/storage/my-profile/default/agent/agent/sessions"));
  assert.equal(resolveSessionsRoot({ kind: "safehouse", binary: "safehouse" }, {}, HOME), join(HOME, ".pi/agent/sessions"));
});

test("the recommended default workspace is allowed (D-5)", () => {
  const root = join(HOME, ".local", "share", "pi-central", "workspaces");
  assert.deepEqual(checkWorkspaceRoot(root, HOME), []);
});

test("$HOME itself is refused", () => {
  const v = checkWorkspaceRoot(HOME, HOME);
  assert.equal(v.length, 1);
  assert.equal(v[0]!.root, HOME);
});

test("a bare $HOME subdirectory is allowed -- only $HOME proper is banned", () => {
  // The distinction that matters: banning all of $HOME would reject the recommended path.
  assert.deepEqual(checkWorkspaceRoot(join(HOME, "projects"), HOME), []);
});

test("/tmp and /var/folders are refused (globally granted by the base profile)", () => {
  for (const p of ["/tmp/pi-central", "/var/folders/ab/cd", "/private/tmp/pi-central"]) {
    const v = checkWorkspaceRoot(p, HOME);
    assert.ok(v.length > 0, `${p} should be refused`);
  }
});

test("~/.pi is refused (C6)", () => {
  const v = checkWorkspaceRoot(join(HOME, ".pi", "agent"), HOME);
  assert.ok(v.some((x) => x.reason.includes("~/.pi")));
});

test("a workspace inside a recursively-granted tool dir is refused", () => {
  // ~/.local/share/go is a subpath grant in the base profile, so a workspace there would
  // be reachable by every other session.
  const v = checkWorkspaceRoot(join(HOME, ".local", "share", "go", "workspaces"), HOME);
  assert.equal(v.length, 1);
  assert.ok(v[0]!.reason.includes("recursive read/write grant"));
});

test("~/.local/share itself is NOT banned (safehouse grants it as a literal only)", () => {
  assert.deepEqual(checkWorkspaceRoot(join(HOME, ".local", "share"), HOME), []);
});

test("contains() does not confuse sibling prefixes", () => {
  // /Users/tester/.local/share/goX must not be seen as inside .../go
  assert.deepEqual(checkWorkspaceRoot(join(HOME, ".local", "share", "golang"), HOME), []);
});

test("scratchDirFor builds one directory per session and refuses unsafe ids", () => {
  const config = { workspaceRoot: "/ws" } as Config;
  assert.equal(scratchDirFor(config, "s1"), join("/ws", "s1"));
  assert.throws(() => scratchDirFor(config, "../../etc"), /unsafe id/);
  assert.throws(() => scratchDirFor(config, "a/b"), /unsafe id/);
});

test("isScratch distinguishes the app workspace from a real project", () => {
  const config = { workspaceRoot: "/ws/workspaces" } as Config;
  assert.equal(isScratch(config, "/ws/workspaces/s1"), true);
  assert.equal(isScratch(config, "/Users/tester/git/real-project"), false);
  assert.equal(isScratch(config, "/ws/workspaces-other"), false);
});


// --- Agent root resolution (ADR-0010 §5) --------------------------------------------------

test("an explicit PI_CENTRAL_AGENT_ROOT always wins, and implies external ownership", () => {
  const chosen = resolveAgentRoot("/state", { PI_CENTRAL_AGENT_ROOT: "/custom/agent" }, HOME);
  assert.deepEqual(chosen, { agentRoot: "/custom/agent", managed: false });
});

test("an existing ~/.agent tree is ADOPTED, so a hardening setup is imported not duplicated", () => {
  // This is the whole point: an interactive setup and Pi Central must share one credential
  // tree, or the two drift (ADR-0010 §5: one writer per file).
  const home = join(dir_base, "home-adopt");
  mkdirSync(join(home, ".agent", "ssh"), { recursive: true });
  const chosen = resolveAgentRoot("/state", {}, home);
  assert.deepEqual(chosen, { agentRoot: join(home, ".agent"), managed: false });
});

test("a stray empty ~/.agent is NOT adopted (markers required)", () => {
  const home = join(dir_base, "home-empty");
  mkdirSync(join(home, ".agent"), { recursive: true });
  const chosen = resolveAgentRoot("/state", {}, home);
  assert.deepEqual(chosen, { agentRoot: join("/state", "agents", "default"), managed: true });
});

test("with no external tree, a managed root under the state root is used", () => {
  const home = join(dir_base, "home-fresh");
  mkdirSync(home, { recursive: true });
  const chosen = resolveAgentRoot("/state", {}, home);
  assert.deepEqual(chosen, { agentRoot: join("/state", "agents", "default"), managed: true });
});

test("an empty explicit value is ignored rather than resolving to the filesystem root", () => {
  const home = join(dir_base, "home-blank");
  mkdirSync(home, { recursive: true });
  const chosen = resolveAgentRoot("/state", { PI_CENTRAL_AGENT_ROOT: "" }, home);
  assert.equal(chosen.managed, true);
  assert.notEqual(chosen.agentRoot, "");
});

test("the session browser is OFFERED when a browser exists, with no environment variable at all", () => {
  /*
   * The defect this holds: `sidecarOffered` was `PI_CENTRAL_SIDECAR === "1"`, so the environment was the only way to
   * offer the feature. A dock PWA or a Finder-launched .app inherits no shell environment, so the shipped, documented way
   * to run Pi Central was the one way the feature could never be turned on -- and nothing said why.
   *
   * Pointing PI_CENTRAL_BROWSER at a binary that exists proves it is a CAPABILITY question: the answer must be "offered"
   * with no PI_CENTRAL_SIDECAR in sight, and "not offered" for a path that is not there. The second half is the half that
   * would otherwise show a checkbox on a machine with no browser, where every capture fails.
   */
  const saved = new Map(["PI_CENTRAL_BROWSER", "PI_CENTRAL_SIDECAR", "PI_CENTRAL_SANDBOX", "PI_CENTRAL_BOX_PROFILE", "PI_CENTRAL_BOX_SIDECAR"]
    .map((name) => [name, process.env[name]]));
  try {
    delete process.env["PI_CENTRAL_SIDECAR"];
    delete process.env["PI_CENTRAL_SANDBOX"];
    delete process.env["PI_CENTRAL_BOX_PROFILE"];
    delete process.env["PI_CENTRAL_BOX_SIDECAR"];
    // Any path that exists will do; the check is `existsSync`, not "is it Chromium".
    process.env["PI_CENTRAL_BROWSER"] = process.execPath;
    assert.equal(defaultConfig().sidecarOffered, true, "a present browser is enough to offer it");
    assert.equal(defaultConfig().sidecar, false, "but it is still not the DEFAULT for new sessions");

    // If the install readout forgets the Box gate, the UI advertises a switch that cannot work.
    process.env["PI_CENTRAL_SANDBOX"] = "box";
    assert.equal(defaultConfig().sidecarOffered, false, "stock Box does not support Pi's --mcp-config option");
    process.env["PI_CENTRAL_BOX_SIDECAR"] = "1";
    assert.equal(defaultConfig().sidecarOffered, true, "the operator confirms the profile supports the browser");

    process.env["PI_CENTRAL_BROWSER"] = "/nonexistent/chrome-for-this-test";
    assert.equal(defaultConfig().sidecarOffered, false, "and no browser means no switch to show");
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
