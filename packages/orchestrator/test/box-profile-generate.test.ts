/**
 * The first-run generator, judged by the program that has to accept its output.
 *
 * ADR-0021 gives Pi Central exactly one licence to write a Box profile: the file does not exist yet. So
 * this test has three jobs, and the third is the one that makes it evidence:
 *
 *   1. **The shape.** Bare keys before every table (C22's ordering defect), two storage rows with
 *      sync, one route per provider, and a deny list that came from the baseline rather than a copy.
 *   2. **The boundaries of the licence.** It refuses to overwrite an existing profile, refuses an
 *      unsafe name, and refuses to generate from an environment with no provider — because a generated
 *      profile that starts pi with nothing is the defect C23 exists to close.
 *   3. **Box accepts it.** `box profile show` is the only oracle that matters, and it runs the real
 *      binary where one is installed.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boxOracleEnv } from "./box-oracle-env.ts";
import { resolveSessionsRoot } from "../src/config.ts";
import { BOX_KEY_STANDIN } from "../src/box-agent-projection.ts";
import {
  GENERATED_AGENT_PACK,
  denyLists,
  denyListsByFolder,
  opensslConfigFor,
  generateProfile,
  hasProfile,
  previewProfile,
  profileDocument,
} from "../src/box-profile-generate.ts";
import { parseCapturedModels, projectProviders } from "../src/box-agent-projection.ts";
import { renderToml } from "../src/toml.ts";

const dir = mkdtempSync(join(tmpdir(), "pi-central-generate-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));

/** A pi environment with one declared provider and one that only an extension could discover. */
function piEnv(): string {
  const root = join(dir, "pi-env-" + Math.random().toString(36).slice(2));
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(root, "models.json"),
    JSON.stringify({
      providers: {
        "opencode-go-private": {
          baseUrl: "https://opencode.ai/zen/go/v1",
          api: "openai-completions",
          apiKey: "$SECRET_IN_ENV",
          models: Array.from({ length: 26 }, (_, i) => ({ id: "m" + i })),
        },
        litellm: { modelOverrides: {} },
      },
    }),
  );
  writeFileSync(
    join(root, "auth.json"),
    JSON.stringify({ openrouter: { type: "api_key", key: "!security find-generic-password" } }),
  );
  writeFileSync(join(root, "settings.json"), JSON.stringify({ "litellm-autodiscover": { baseUrl: "http://127.0.0.1:4000" } }));
  return root;
}

const PINNED = parseCapturedModels("litellm|deepseek-chat|200K");

/**
 * A generator bound to a FRESH profiles directory on every call.
 *
 * The one-time rule is real and refuses a second profile in the same directory, so a helper that reused
 * one would make every test after the first fail for a reason that is correct. Each call therefore gets
 * its own directory — which is also what makes "an existing profile is REFUSED" a test of the rule
 * rather than of the helper.
 */
/**
 * A generator bound to a FRESH profiles directory and a KNOWN environment on every call.
 *
 * Two reasons, both about determinism rather than tidiness. The one-time rule refuses a second profile in
 * the same directory, so each call gets its own. And which routes are ACTIVE depends on the environment —
 * measured: a route whose variable is unset aborts the whole Box run — so the tests pass their own
 * environment instead of inheriting whatever the developer's shell happens to export.
 */
const EVERY_CREDENTIAL = {
  OPENCODE_GO_PRIVATE_API_KEY: "x",
  OPENROUTER_API_KEY: "x",
  LITELLM_API_KEY: "x",
};

const generate = (extra: Parameters<typeof generateProfile>[0] = {}) =>
  generateProfile({
    profilesDir: join(dir, "profiles-" + Math.random().toString(36).slice(2)),
    stateDir: mkdtempSync(join(dir, "state-")),
    home: dir,
    agentDir: piEnv(),
    pinned: PINNED,
    env: EVERY_CREDENTIAL,
    ...extra,
  });

// --- 1. The shape ---------------------------------------------------------------------------------

test("the profile names the pack as a BARE key, before any table", () => {
  // C22's defect, and the reason it is a test rather than a comment: a plugins key written after
  // [profile] became [profile] plugins and Box reported it as an unknown key in [agent.filesystem].
  const text = generate().profileFile;
  const profile = readFileSync(text, "utf8");
  const packsAt = profile.indexOf("packs = [");
  const firstTable = profile.search(/^\[/m);
  assert.ok(packsAt > 0, "the pack must be named");
  assert.ok(packsAt < firstTable, "a bare key must precede every table, or TOML sinks it into one");
  assert.match(profile, /packs = \["@box\/pi"\]/);
  assert.equal(GENERATED_AGENT_PACK, "@box/pi");
});

test("both provider files are storage rows with sync, sourced outside the box home", () => {
  // Falsified by removing either row: the tab path below then asserts a profile Box accepts but a
  // boxed pi cannot use, which is exactly the defect the projection exists to close.
  const generated = generate();
  const profile = readFileSync(generated.profileFile, "utf8");
  assert.equal(profile.match(/^\[\[storage\.files\]\]$/gm)?.length, 2);
  assert.match(profile, /target = "agent\/models\.json"/);
  assert.match(profile, /target = "agent\/auth\.json"/);
  assert.equal(profile.match(/sync = true/g)?.length, 2);
  // The source is Pi Central's own state, OUTSIDE ~/.strands/box, because Box refuses a storage source
  // that resolves into its own home (measured: "a link to … lies in the box home"). This assertion is
  // the one that would have caught the bug: keeping the files beside the profile loads a profile Box
  // then rejects for a reason that names a symlink the author never wrote.
  assert.match(profile, new RegExp("source = " + JSON.stringify(generated.sourceDir + "/models.json").replace(/[/]/g, "\\/")));
  assert.ok(generated.sourceDir.startsWith(generated.sourceDir.includes("/private/") ? "/private/" : "/"));
  assert.ok(!generated.sourceDir.includes("/.strands/box/"), "a storage source must not resolve into the box home");
});

test("one route per provider, and every credential names its variable rather than carrying a value", () => {
  const generated = generate();
  const profile = readFileSync(generated.profileFile, "utf8");
  assert.match(profile, /\[egress\.opencode-go-private\]/);
  assert.match(profile, /\[egress\.openrouter\]/);
  assert.match(profile, /\[egress\.litellm\]/);
  assert.match(profile, /secret\.ref = "env:\/\/OPENCODE_GO_PRIVATE_API_KEY"/);

  // Read from sourceDir, not from the profile's own folder: the files live under Pi Central's state
  // because a storage source that resolves into ~/.strands/box is refused (measured).
  const files =
    readFileSync(join(generated.sourceDir, "models.json"), "utf8") +
    readFileSync(join(generated.sourceDir, "auth.json"), "utf8");
  assert.ok(!files.includes("!security"), "a host command must not be written into the profile");
  assert.ok(!files.includes("SECRET_IN_ENV"), "the host's own value must not survive into the profile");

  // A NAMED VARIABLE, not a literal. This assertion previously demanded BOX_KEY_STANDIN, and that was
  // the defect: a literal is a value the agent sends, while a route's `secret.inject` defaults to
  // `phantom` — the gateway adds the credential only to a request that carries ITS placeholder and
  // refuses every other request with `403 blocked by egress control`. pi's `apiKey` takes a `$NAME`
  // interpolation, which reads the placeholder the box provisioned.
  assert.ok(
    files.includes('"$OPENCODE_GO_PRIVATE_API_KEY"'),
    "the projected credential must name the variable pi interpolates",
  );
  assert.ok(!files.includes(BOX_KEY_STANDIN), "a literal placeholder is a request the gateway refuses");
});

test("the model a session starts on comes from the operator's own preference, never from file order", () => {
  // Measured on box 0.3.3 with @box/pi: the pack's 13-key allowlist drops `defaultModel` and
  // `enabledModels`, so a boxed pi has no preference and takes the FIRST model the provider file
  // declares. On the operator's machine that was `grok-4.6`, which opencode lists and does not serve:
  //   400 {"type":"server_error","message":"Model grok-4.6 isn't included in OpenCode Go."}
  // Every credential was right by then, the route was right, and the session still could not answer.
  //
  // So the profile names the model, and it names the operator's first choice rather than ours.
  const agentDir = piEnv();
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({
      "litellm-autodiscover": { baseUrl: "http://127.0.0.1:4000" },
      // openrouter is preferred but has no ACTIVE route in this call, so it must not be chosen: naming
      // a model on an unrouted provider is the defect that produced a proxy 403 in an earlier round.
      enabledModels: ["openrouter/some-model", "opencode-go-private/m3", "opencode-go-private/m1"],
    }),
  );

  const generated = generate({
    agentDir,
    // opencode routed, openrouter NOT: the fallback must respect the active route, not the preference.
    env: { OPENCODE_GO_PRIVATE_API_KEY: "x" },
  });

  const profile = readFileSync(generated.profileFile, "utf8");
  assert.match(
    profile,
    /^agent-args = \["--model", "opencode-go-private\/m3"\]$/m,
    "the first model the operator lists for a ROUTED provider is the one the session starts on",
  );
  assert.ok(
    !profile.includes("openrouter/some-model"),
    "a preference on a provider with no active route must not be written: the box cannot reach it",
  );

  // And the choice is recorded where a person reads it, not only in the file.
  assert.ok(
    generated.notes.some((n) => n.includes("starts on m3")),
    "the operator is told which model was pinned and why",
  );
});

test("with no usable preference the profile pins NOTHING, rather than guessing", () => {
  // The other half. An absent enabledModels must not make the generator invent a model: naming one it
  // has not been told to use is how `grok-4.6` happened. pi's own fallback is left to stand, and the
  // note says so, because that fallback is the thing that failed.
  const agentDir = piEnv();
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({
      "litellm-autodiscover": { baseUrl: "http://127.0.0.1:4000" },
      enabledModels: ["openrouter/only-on-an-unrouted-provider"],
    }),
  );

  const generated = generate({
    agentDir,
    env: { OPENCODE_GO_PRIVATE_API_KEY: "x" },
  });

  const profile = readFileSync(generated.profileFile, "utf8");
  assert.ok(!/^agent-args = /m.test(profile), "no model may be written without a usable preference");
  assert.ok(
    generated.notes.some((n) => n.includes("no model was pinned")),
    "and the omission is reported rather than left silent",
  );
});

test("the deny list comes from the baseline, not from a copy of it", () => {
  // The seam ADR-0021 describes: a profile the user owns still starts from the deny set that is not an
  // opinion. Falsified by hand-writing a list here — the two would then drift, and nothing would say so.
  const lists = denyLists(dir);
  const generated = generate();
  const profile = readFileSync(generated.profileFile, "utf8");
  for (const path of lists.deny) {
    assert.ok(profile.includes(JSON.stringify(path)), "the profile must deny " + path);
  }
  assert.ok(lists.deny.some((p) => p.endsWith("/.ssh")), "the baseline denies ~/.ssh and so must this");
  assert.ok(lists.denyWrite.length > 0, "at least one baseline rule is a write deny");
});

test("the profile carries no [agent] command, because the pack compiles one", () => {
  // C23, measured three ways: command = ["pi"] is accepted and discards the pack's whole argv, and
  // command = ["pi", "${{ root }}/cli.js"] is refused outright.
  const profile = readFileSync(generate().profileFile, "utf8");
  assert.ok(!/^command = /m.test(profile), "a pack profile must not name a program");
});


test("every deny_write entry is an existing FOLDER, which is what Box requires", () => {
  // Measured against box 0.3.1: deny_write = ["~/.ssh/allowed_signers"] is refused with "is not a folder;
  // deny_write names a folder, so list the folder that holds it", while deny accepts the same file — and an
  // ABSENT path passes, so the list is checked against the filesystem. Falsified by putting the baseline
  // paths into deny_write unchanged: the Box test above then fails with that refusal.
  const home = mkdtempSync(join(dir, "dw-home-"));
  mkdirSync(join(home, ".ssh"), { recursive: true });
  writeFileSync(join(home, ".ssh", "allowed_signers"), "x\n");
  writeFileSync(join(home, ".gitconfig"), "x\n");

  const lists = denyLists(home);
  for (const entry of lists.denyWrite) {
    assert.ok(statSync(entry).isDirectory(), "deny_write must name a folder, and " + entry + " is not one");
  }
  // A file the baseline denies for WRITING is expressed as its folder, never as itself.
  assert.ok(!lists.denyWrite.includes(join(home, ".ssh", "allowed_signers")));
  assert.ok(lists.denyWrite.includes(join(home, ".ssh")));
  // …and `deny` still names the file, because that list accepts one.
  assert.ok(lists.deny.includes(join(home, ".ssh", "allowed_signers")));
});

test("a write deny whose folder does not exist is REPORTED rather than silently dropped", () => {
  // Saying less than the baseline is the safe direction, but it has to be said: a generated profile that
  // quietly denies less than the mechanism promises is the shape this project keeps having to correct.
  // A home with nothing in it still yields some write denies, and both of them are folders that exist on
  // any machine — /Library (the system keychain store) and the home itself, which the baseline's
  // credential rules resolve into. So the assertion is the INVARIANT, not a count: what is written is
  // always a folder, and what could not be expressed is always reported.
  const home = mkdtempSync(join(dir, "dw-empty-"));
  const lists = denyLists(home);
  for (const entry of lists.denyWrite) assert.ok(statSync(entry).isDirectory());
  // The note's own wording contains a backtick-quoted `deny_write`, so the match is on the phrase rather
  // than on the punctuation — asserting the marker text is a test of the message, not of the behaviour.
  assert.ok(
    lists.notes.some((note) => /deny_write\b/.test(note) && /does not exist on this machine/.test(note)),
    "a baseline write deny that could not be expressed must be reported",
  );
});

test("a route whose variable is unset is COMMENTED OUT, because Box fails the whole run on it", () => {
  // Measured, and it cost a real run: "credential setup failed: credential variable
  // OPENROUTER_API_KEY is not set, or holds only whitespace" aborts a session that only ever uses
  // another provider. So availability decides whether a route is a table or a record.
  // Falsified by writing every route as an active table: the first assertion fails.
  const generated = generate({ env: { OPENCODE_GO_PRIVATE_API_KEY: "x" } });
  const profile = readFileSync(generated.profileFile, "utf8");

  assert.match(profile, /^\[egress\.opencode-go-private\]$/m, "a set variable makes an active route");
  assert.match(profile, /^# \[egress\.openrouter\]$/m, "an unset variable leaves it commented");
  assert.ok(
    !/^\[egress\.openrouter\]$/m.test(profile),
    "an unset route must not be a table, or Box refuses to start the box at all",
  );
  // And the file says what to do about it, rather than leaving a silent absence.
  assert.match(profile, /routes found but NOT active/);
  assert.match(profile, /OPENROUTER_API_KEY/);
});

test("a Homebrew node's OpenSSL config is GRANTED, or node dies before pi runs", () => {
  // Measured on the operator's machine, and it is handover report 3:
  //   node: OpenSSL configuration error: … fopen(/opt/homebrew/etc/openssl@4/openssl.cnf, rb)
  // Node refuses to start on a missing TLS config, so the box never reaches pi. The path is derived from
  // process.versions.openssl because two openssl@N formulae can be installed and only the linked one is
  // opened. Falsified by rendering with no opensslConfig on a machine that needs one — the profile still
  // resolves, and the session dies at node instead.
  const derived = opensslConfigFor();
  if (derived === undefined) {
    // Not a Homebrew machine: the grant must be ABSENT rather than a path that does not exist.
    const profile = readFileSync(generate().profileFile, "utf8");
    assert.ok(!profile.includes("openssl.cnf"), "no Homebrew node means no grant to write");
    return;
  }

  assert.ok(existsSync(derived), "the derived config must be a real file: " + derived);
  assert.match(derived, /openssl/);
  const profile = readFileSync(generate().profileFile, "utf8");
  assert.ok(profile.includes(JSON.stringify(derived)), "the profile must grant read on the derived config");
  // And it says WHY: this is the most machine-specific line in the file, and a reader who finds it
  // unexplained will assume it is furniture that can be deleted.
  assert.match(profile, /dies before pi runs/);
});

// --- 2. The boundaries of the licence --------------------------------------------------------------

test("an existing profile is REFUSED, because generation is a one-time act", () => {
  // ADR-0021: the file is the operator's the moment it exists. A generator that overwrote it would be
  // a silent repair of a governance document.
  const profilesDir = join(dir, "one-time-profiles");
  const first = generate({ profilesDir });
  assert.throws(
    () => generateProfile({ profilesDir, home: dir, agentDir: piEnv(), pinned: PINNED, env: EVERY_CREDENTIAL }),
    /already exists/,
  );
  // And the file is untouched: its digest is the same object it wrote.
  assert.ok(readFileSync(first.profileFile, "utf8").includes("packs"));
});

test("an unsafe profile name is refused rather than made into a directory", () => {
  assert.throws(() => generate({ name: "../escape" }), /refusing a profile name/);
  assert.throws(() => generate({ name: "Upper Case" }), /refusing a profile name/);
});

test("an environment with no provider is refused, and nothing is written", () => {
  // A generated profile that starts pi with no models reproduces the defect C23 exists to close, and
  // the user could not tell a generation bug from their own misconfiguration.
  const empty = join(dir, "empty-env");
  mkdirSync(empty, { recursive: true });
  const profilesDir = join(dir, "empty-profiles");
  assert.throws(
    () => generateProfile({ profilesDir, home: dir, agentDir: empty }),
    /no provider was found/,
  );
  assert.equal(hasProfile("pi-central", profilesDir), false, "a refused generation must leave no profile behind");
});

test("the files are 0600 in a 0700 directory, because they describe a confinement", () => {
  const generated = generate();
  assert.equal(statSync(generated.dir).mode & 0o777, 0o700);
  assert.equal(statSync(generated.profileFile).mode & 0o777, 0o600);
  assert.equal(statSync(generated.policyFile).mode & 0o777, 0o600);
});

// --- 3. Box accepts it -------------------------------------------------------------------------

test("a provider whose key is in the keychain is not called ready, and not called unconfigured either", () => {
  /*
   * Falsification: return the old "Set VAR where Pi Central starts" sentence and the first assertion fails.
   *
   * Measured on the operator's machine: no `*_API_KEY` variable exists in any shell profile, yet their own `pi` reaches
   * every provider, because `auth.json` stores each key as `!security find-generic-password …` and pi runs that on the
   * host. A box cannot run it (C23). So the correct answer is neither "ready" — the review said that, and it was the
   * claim that prompted this test — nor "not configured", which is false about their machine. The two cases are
   * different facts with different remedies and must not share a sentence.
   */
  const home = mkdtempSync(join(tmpdir(), "pc-keychain-"));
  const agentDir = join(home, "agent");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: {
    keyed: { baseUrl: "https://keyed.test/v1", api: "openai-completions", models: [{ id: "m1" }] },
    bare: { baseUrl: "https://bare.test/v1", api: "openai-completions", models: [{ id: "m2" }] },
  } }));
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({
    keyed: { type: "api_key", key: "!security find-generic-password -ws 'keyed'" },
  }));
  const input = { home, agentDir, profilesDir: join(home, "profiles"), stateDir: join(home, "state"), env: {} };
  const available = previewProfile(input).preview.available;
  assert.match(available.find((p) => p.name === "keyed")?.blocked ?? "", /login keychain/);
  assert.match(available.find((p) => p.name === "keyed")?.blocked ?? "", /KEYED_API_KEY/);
  assert.equal(available.find((p) => p.name === "bare")?.blocked, "No credential is configured for this provider.");

  // An exported variable wins, because a variable is the one thing a box can actually read at launch.
  const exported = previewProfile({ ...input, env: { KEYED_API_KEY: "x" } }).preview.available;
  assert.equal(exported.find((p) => p.name === "keyed")?.blocked, undefined);
});

test("paths that cannot be denied for writing are grouped by folder, and say the true remedy", () => {
  /*
   * Falsification: one note per path, and the first assertion fails. That is what shipped, and on the machine that
   * prompted it the review showed five consecutive notes about `~/.ssh`, each repeating the same sentence about
   * `deny_write` taking folders. The repeat buried the notes that were actually distinct.
   *
   * The second half is a separate defect in the same surface: the route note advised "restart with the variable set",
   * which an operator whose key is in the login keychain cannot do — the value is not in their shell. It now says what
   * the provider row says.
   */
  const home = mkdtempSync(join(tmpdir(), "pc-notes-"));
  const agentDir = join(home, "agent");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: {
    keyed: { baseUrl: "https://keyed.test/v1", api: "openai-completions", models: [{ id: "m1" }] },
  } }));
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({
    keyed: { type: "api_key", key: "!security find-generic-password -ws 'keyed'" },
  }));
  const input = { home, agentDir, profilesDir: join(home, "profiles"), stateDir: join(home, "state"), env: {} };

  const { preview } = previewProfile(input);
  const ssh = preview.unwritable?.find((group) => group.folder.endsWith("/.ssh"));
  assert.ok(ssh !== undefined, "the fallback is reported as data");
  assert.ok(ssh.paths.length > 1, "the fixture has several, or this proves nothing");
  /*
   * ONCE, as data. The prose note is for callers with nowhere to put a list; the review has a list, so rendering both
   * showed the reader the same five paths twice — measured on the screen, which is how this was caught.
   */
  assert.equal(preview.notes.filter((note) => note.includes("/.ssh")).length, 0,
    "the screen renders the grouped list, not a paragraph repeating it");
  // A caller with no list still gets a sentence, and one per folder rather than one per file.
  const asProse = denyListsByFolder(home).folded.notes.filter((note) => note.includes("/.ssh"));
  assert.equal(asProse.length, 1, "one note per folder, not one per file");
  assert.match(asProse[0] ?? "", /which does not exist on this machine/);

  const route = preview.notes.find((note) => note.startsWith("keyed:")) ?? "";
  assert.match(route, /login keychain/, "the remedy names where a keychain-backed credential actually is");
  assert.doesNotMatch(route, /restart with the variable set/, "and does not repeat advice nobody can follow");
  assert.match(route, /KEYED_API_KEY/, "it names the variable a box would need");
});

const hasBox = ((): boolean => {
  try {
    execFileSync("box", ["--version"], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
})();

test("Box ACCEPTS the generated profile — the only oracle that matters", { skip: !hasBox }, () => {
  // The generated profile must be shown under the home it was written for, because a profile is
  // identified by its location under ~/.strands/box/profiles (ADR-0021, measured).
  const home = mkdtempSync(join(dir, "box-home-"));
  const env = { ...boxOracleEnv(join(home, ".strands", "box")), HOME: home };
  // npm puts its own pi on PATH. A project may not supply the executable that Box launches.
  const cwd = mkdtempSync(join(dir, "box-workspace-"));
  const generated = generateProfile({ home, agentDir: piEnv(), pinned: PINNED, env: EVERY_CREDENTIAL });
  assert.equal(generated.dir, join(home, ".strands", "box", "profiles", "pi-central"));

  const summary = execFileSync("box", ["profile", "show", "pi-central"], { cwd, encoding: "utf8", env });
  assert.match(summary, /Resolves for this directory/);

  const full = execFileSync("box", ["profile", "show", "pi-central", "--full"], { cwd, encoding: "utf8", env });
  assert.match(full, /\[egress\.opencode-go-private\]/);
  assert.match(full, /route_opencode-go-private_connect/);
  // Drop the second agent segment and history can no longer find files Pi creates in the resolved directory.
  const agentDir = full.match(/^PI_CODING_AGENT_DIR = (".*")$/m)?.[1];
  assert.ok(agentDir, "the resolved pack must name its agent directory");
  const boxHome = realpathSync(join(home, ".strands", "box"));
  const sessionsRoot = resolveSessionsRoot({ kind: "box", binary: "box", profile: "pi-central" }, { BOX_HOME: boxHome }, home);
  assert.equal(sessionsRoot, join(JSON.parse(agentDir), "sessions"));
  // The deny list must reach the filesystem surface, which is the one the agent's own tools obey.
  assert.match(full, /\.ssh/);
});

test("a provider can be left out of the generated profile, and the choice reaches every file", () => {
  /*
   * Falsification: drop the `include` filter from `projectProviders` and this fails — every provider appears in
   * models.json, auth.json and the routes again. Reported from use: the review listed only some of the host's
   * providers, each labelled with an outcome the reader never chose, and gave no way to add one.
   *
   * The three files are asserted together because C23 makes them ONE decision: a provider credentialed WITHOUT a
   * route wins pi's fallback pick and dies at the proxy with a 403 that names no host.
   */
  const home = mkdtempSync(join(tmpdir(), "pc-include-"));
  const agentDir = join(home, "agent");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: {
    alpha: { baseUrl: "https://alpha.test/v1", api: "openai-completions", models: [{ id: "a1" }] },
    beta: { baseUrl: "https://beta.test/v1", api: "openai-completions", models: [{ id: "b1" }] },
  } }));
  writeFileSync(join(agentDir, "auth.json"), "{}");
  const env = { ALPHA_API_KEY: "x", BETA_API_KEY: "y" };
  const input = { home, agentDir, profilesDir: join(home, "profiles"), stateDir: join(home, "state"), env };

  const both = previewProfile(input);
  assert.deepEqual(both.preview.providers.map((entry) => entry.name).sort(), ["alpha", "beta"]);
  assert.deepEqual(both.preview.available.map((entry) => entry.name).sort(), ["alpha", "beta"], "and both are offered");

  const only = previewProfile({ ...input, include: ["beta"] });
  assert.deepEqual(only.preview.providers.map((entry) => entry.name), ["beta"]);
  assert.deepEqual(only.preview.available.map((entry) => entry.name).sort(), ["alpha", "beta"],
    "leaving one out must not hide it from the list that can put it back");

  const written = generateProfile({ ...input, include: ["beta"] });
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(written.sourceDir, "models.json"), "utf8")).providers), ["beta"]);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(written.sourceDir, "auth.json"), "utf8"))), ["beta"]);
  const profile = readFileSync(written.profileFile, "utf8");
  assert.match(profile, /\[egress\.beta\]/);
  assert.doesNotMatch(profile, /\[egress\.alpha\]/, "no route, no reach");
});
