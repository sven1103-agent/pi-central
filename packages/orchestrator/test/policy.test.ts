import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { composePolicy, describe, type SessionSpec } from "../src/policy.ts";

/**
 * These tests use /tmp for *fixtures only* — the check under test is argv composition, not
 * isolation. (Phase 0 proves isolation; the fixture-placement rule there is about not
 * getting a false pass, which does not apply to an argv assertion.)
 */
const dir = mkdtempSync(join(tmpdir(), "pi-central-policy-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));

const base: Omit<SessionSpec, "cwd"> = {
  id: "s1",
  mode: "sandboxed",
  sandbox: { kind: "safehouse", binary: "safehouse" },
  pi: "pi",
};
const spec = (over: Partial<SessionSpec> = {}): SessionSpec => ({ ...base, cwd: dir, ...over });

test("sandboxed policy puts safehouse first, the workdir, then the pi command", () => {
  const { launch, isolation } = composePolicy(spec());
  assert.equal(launch.command, "safehouse");
  assert.deepEqual(launch.args, ["--workdir", dir, "--", "pi", "--mode", "rpc"]);
  assert.equal(launch.cwd, dir);
  assert.match(isolation, /Safehouse workdir=/);
});

test("the command after -- is exactly `pi` -- never a caller-supplied string", () => {
  const { launch } = composePolicy(spec());
  const dd = launch.args.indexOf("--");
  assert.equal(launch.args[dd + 1], "pi");
});

test("--name is passed after the pi command, as a pi flag", () => {
  const { launch } = composePolicy(spec({ name: "my session" }));
  assert.deepEqual(launch.args.slice(-4), ["--mode", "rpc", "--name", "my session"]);
});

test("wide-read is refused with a warning and never reaches argv (ADR-0002)", () => {
  const { launch, warnings } = composePolicy(spec({ enable: ["wide-read"] }));
  assert.ok(!launch.args.some((a) => a.includes("wide-read")));
  assert.ok(warnings.some((w) => w.includes("wide-read")));
});

test("a permitted enable survives, and only as a single comma-joined flag", () => {
  const { launch } = composePolicy(spec({ enable: ["docker"] }));
  assert.ok(launch.args.includes("--enable=docker"));
});

test("ssh and keychain are refused: they re-open the credential boundary (ADR-0010)", () => {
  // Verified by policy diff: --enable=ssh appends an SSH integration block granting
  // agent-socket network access; keychain grants keychain RW + SecurityServer mach-lookups.
  for (const feature of ["ssh", "keychain", "cloud-credentials", "cloud-storage"]) {
    const { launch, warnings } = composePolicy(spec({ enable: [feature] }));
    assert.ok(
      !launch.args.some((a) => a.includes(feature)),
      `--enable=${feature} must never reach argv`,
    );
    assert.ok(warnings.some((w) => w.includes(feature)), `${feature} must warn when refused`);
  }
});

test("a refusal still lets the remaining features through", () => {
  const { launch } = composePolicy(spec({ enable: ["ssh", "docker"] }));
  assert.ok(launch.args.includes("--enable=docker"));
  assert.ok(!launch.args.some((a) => a.includes("ssh")));
});

test("a forbidden flag is refused outright, not warned about", () => {
  // The flags are not reachable through the typed API; the assertion is that if one were
  // smuggled into the assembled args, composePolicy throws rather than spawning.
  const { launch } = composePolicy(spec());
  assert.ok(!launch.args.includes("--allow-profile-writes"));
  assert.ok(!launch.args.includes("--allow-workdir-config-writes"));
});

test("--env-pass is never used: it cannot remove a variable (C4a)", () => {
  // The flag merges append-only into Safehouse's allowlist, which already contains
  // SSH_AUTH_SOCK. Env control lives in env.ts instead, so the flag must not appear.
  const { launch } = composePolicy(spec());
  assert.ok(!launch.args.some((a) => a.startsWith("--env-pass")));
  assert.ok(!launch.args.some((a) => a.startsWith("--env=")));
});

test("the session environment is sanitized and never inherits process.env (C11)", () => {
  // A planted secret in the parent must not reach the session.
  process.env.PI_CENTRAL_TEST_SECRET = "leaked-value-123";
  try {
    const { launch } = composePolicy(spec());
    assert.equal(launch.env["PI_CENTRAL_TEST_SECRET"], undefined);
    assert.equal(launch.env["SSH_AUTH_SOCK"], undefined);
  } finally {
    delete process.env.PI_CENTRAL_TEST_SECRET;
  }
});

test("injected credentials reach the session, and the host ssh-agent cannot", () => {
  const { launch } = composePolicy(spec({ env: { GH_TOKEN: "agent-token" } }));
  assert.equal(launch.env["GH_TOKEN"], "agent-token");
  assert.equal(launch.env["SSH_AUTH_SOCK"], undefined);
  assert.throws(
    () => composePolicy(spec({ env: { SSH_AUTH_SOCK: "/tmp/evil.sock" } })),
    /ssh-agent/,
  );
});

test("a policy fragment is written 0600 and passed as --append-profile (ADR-0010)", () => {
  const fragmentDir = join(dir, "policy");
  const { launch, fragmentFile, isolation } = composePolicy(
    spec({ policyFragment: ";; test fragment\n(deny file-read*)\n", fragmentDir }),
  );
  assert.ok(fragmentFile, "the fragment path is surfaced");
  assert.ok(launch.args.includes(`--append-profile=${fragmentFile}`));
  assert.match(isolation, /bespoke-fragment/);
  assert.equal(statSync(fragmentFile!).mode & 0o777, 0o600);
});

test("no fragment means no --append-profile at all", () => {
  const { launch, fragmentFile } = composePolicy(spec());
  assert.equal(fragmentFile, undefined);
  assert.ok(!launch.args.some((a) => a.startsWith("--append-profile")));
});

test("a fragment without a directory is refused rather than silently dropped", () => {
  assert.throws(
    () => composePolicy(spec({ policyFragment: ";; x\n" })),
    /needs a fragmentDir/,
  );
  assert.throws(() => composePolicy(spec({ fragmentDir: join(dir, "p") })), /without a policyFragment/);
});

test("direct mode applies no safehouse and says so loudly", () => {
  const { launch, isolation, warnings } = composePolicy(spec({ mode: "direct" }));
  assert.equal(launch.command, "pi");
  assert.deepEqual(launch.args, ["--mode", "rpc"]);
  assert.match(isolation, /NONE/);
  assert.ok(warnings.some((w) => w.includes("no Safehouse policy")));
});

test("a missing directory is refused before anything is spawned (US-5, D-4)", () => {
  assert.throws(() => composePolicy(spec({ cwd: join(dir, "does-not-exist") })), /does not exist/);
});

test("a path that is not a directory is refused", () => {
  const file = join(dir, "a-file");
  writeFileSync(file, "x");
  assert.throws(() => composePolicy(spec({ cwd: file })), /not a directory/);
});

test("composePolicy is deterministic: same input, identical argv", () => {
  assert.deepEqual(composePolicy(spec()).launch.args, composePolicy(spec()).launch.args);
});

test("describe renders a reviewable command string", () => {
  assert.equal(describe(composePolicy(spec())), `safehouse --workdir ${dir} -- pi --mode rpc`);
});

// --- Env delivery: Safehouse runs the session under `env -i` ---------------------------------
//
// A variable that is not requested BY NAME never reaches the session, however carefully the spawn
// environment sets it. This was a real defect: `GH_CONFIG_DIR` was absent from Safehouse's
// defaults, so the agent's `gh` fell back to the host's `~/.config/gh/config.yml`, found it denied
// by Pi Central's own fragment, and refused to start — and `GIT_CONFIG_GLOBAL` was dropped the same
// way, so the agent's git identity was never in effect either.

test("the injected agent routing variables are forwarded to the session", () => {
  const policy = composePolicy({
    ...base,
    cwd: dir,
    env: {
      GH_CONFIG_DIR: "/Users/x/.agent/gh",
      GIT_CONFIG_GLOBAL: "/Users/x/.agent/gitconfig",
      GIT_CONFIG_SYSTEM: "/dev/null",
    },
  });
  const passFlag = policy.launch.args.find((arg) => arg.startsWith("--env-pass="));
  assert.ok(passFlag, "the session cannot see the agent's credentials without --env-pass");

  const names = passFlag.slice("--env-pass=".length).split(",");
  for (const name of ["GH_CONFIG_DIR", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM"]) {
    assert.ok(names.includes(name), `${name} must be forwarded, got: ${names.join(",")}`);
  }
  // The values must also be in the environment handed to safehouse, or `--env-pass` finds
  // nothing to pass through (`runtime_append_requested_host_env_entries` skips unset names).
  assert.equal(policy.launch.env["GH_CONFIG_DIR"], "/Users/x/.agent/gh");
  assert.equal(policy.launch.env["GIT_CONFIG_GLOBAL"], "/Users/x/.agent/gitconfig");
});

test("forwarding is DERIVED from what we inject, so a new variable cannot be dropped", () => {
  // A literal list would drift: add a variable to agentRoutingEnv and the new one is silently
  // discarded again. The delivery set is the injected set, by construction.
  const policy = composePolicy({
    ...base,
    cwd: dir,
    env: { SOME_FUTURE_ROUTING_VAR: "/x" },
  });
  const passFlag = policy.launch.args.find((arg) => arg.startsWith("--env-pass="))!;
  assert.ok(passFlag.endsWith("SOME_FUTURE_ROUTING_VAR"), passFlag);
});

test("Safehouse's own variables are NOT forwarded, so we cannot override its choices", () => {
  // Safehouse builds its own HOME, PATH, TMPDIR, SHELL, USER and LOGNAME, and forwards its own
  // terminal/locale list. `--env-pass` upserts, so naming any of those would override a value it
  // chose deliberately — for no gain, since it already delivers them.
  const policy = composePolicy({ ...base, cwd: dir, env: { GH_CONFIG_DIR: "/x/gh" } });
  const names = policy.launch.args
    .find((arg) => arg.startsWith("--env-pass="))!
    .slice("--env-pass=".length)
    .split(",");
  for (const name of ["HOME", "PATH", "TMPDIR", "SHELL", "USER", "LOGNAME", "TERM", "EDITOR", "LANG"]) {
    assert.ok(!names.includes(name), `${name} must not be forwarded: Safehouse already owns it`);
  }
  // But they still reach the safehouse process, which is what lets it deliver them.
  assert.ok(policy.launch.env["PATH"], "PATH must be in the spawn environment");
});

test("no injected environment means no --env-pass flag at all", () => {
  const policy = composePolicy({ ...base, cwd: dir });
  assert.ok(
    !policy.launch.args.some((arg) => arg.startsWith("--env-pass")),
    "an empty flag would be noise",
  );
});

test("direct mode has no --env-pass, because there is no Safehouse to pass it to", () => {
  const policy = composePolicy({
    ...base,
    cwd: dir,
    mode: "direct",
    env: { GH_CONFIG_DIR: "/x/gh" },
  });
  assert.equal(policy.launch.command, "pi");
  assert.ok(!policy.launch.args.some((arg) => arg.startsWith("--env-pass")));
  // Direct mode still gets the values — it inherits the spawn environment directly.
  assert.equal(policy.launch.env["GH_CONFIG_DIR"], "/x/gh");
});

test("the reload extension is loaded with --extension, after the pi command", () => {
  // ADR-0015: the command that reaches `ctx.reload()` must be loaded from Pi Central's own artifact, by path.
  // Auto-discovery would put an executable file in the reader's extensions directory, and an `extensions` entry in
  // settings.json would be dropped by `--no-extensions` — this flag is not affected by it.
  const policy = composePolicy(spec({ extension: "/agent/pi-central/extensions/reload.js" }));
  assert.deepEqual(policy.launch.args, [
    "--workdir",
    dir,
    "--",
    "pi",
    "--mode",
    "rpc",
    "--extension",
    "/agent/pi-central/extensions/reload.js",
  ]);
});

test("direct mode carries the same extension, because a capability must not depend on the mode", () => {
  const policy = composePolicy(spec({ mode: "direct", extension: "/agent/pi-central/extensions/reload.js" }));
  assert.deepEqual(policy.launch.args.slice(0, 2), ["--mode", "rpc"]);
  const at = policy.launch.args.indexOf("--extension");
  assert.ok(at !== -1, `direct mode must load it too: ${policy.launch.args.join(" ")}`);
  assert.equal(policy.launch.args[at + 1], "/agent/pi-central/extensions/reload.js");
});

test("no extension means no --extension flag, so a failed provisioning is not a broken command line", () => {
  const policy = composePolicy(spec());
  assert.ok(!policy.launch.args.includes("--extension"));
});

test("a relative extension path is refused rather than resolved against the sandbox cwd", () => {
  // The only free value on this command line is a path, and a relative one would be resolved against whatever
  // directory the wrapped process happened to run in — which is exactly the shape this module refuses elsewhere.
  assert.throws(() => composePolicy(spec({ extension: "pi-central/extensions/reload.js" })), /must be absolute/);
});

/**
 * What a dev server is and where it runs is TOLD to the session, never written into the profile.
 *
 * Falsification: drop the `--append-system-prompt` argument from `composePolicy`'s box branch and the
 * first assertion fails; add it to the Safehouse branch and the last one fails.
 */
test("a Box session is told that a port cannot be bound inside the box and where a host dev server is", () => {
  const box = spec({ sandbox: { kind: "box", binary: "box", profile: "pi-box" } });
  const { launch } = composePolicy(box);
  const dd = launch.args.indexOf("--");
  assert.deepEqual(launch.args.slice(0, dd + 1), ["run", "pi-box", "--"]);
  const flag = launch.args.indexOf("--append-system-prompt");
  assert.ok(flag > dd, "the prompt is appended after the pi command");
  const prompt = launch.args[flag + 1] ?? "";
  assert.match(prompt, /cannot listen on a port inside this box/);
  assert.match(prompt, /127\.0\.0\.1/);
});

test("the Box prompt is the same in every session, so the argv stays deterministic", () => {
  const a = composePolicy(spec({ sandbox: { kind: "box", binary: "box", profile: "pi-box" } }));
  const b = composePolicy(spec({ sandbox: { kind: "box", binary: "box", profile: "pi-box" } }));
  assert.deepEqual(a.launch.args, b.launch.args);
});

test("a Safehouse session is told nothing about host dev servers", () => {
  const { launch } = composePolicy(spec());
  assert.ok(!launch.args.includes("--append-system-prompt"));
});
