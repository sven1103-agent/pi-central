/**
 * The projection refresh.
 *
 * The property under test is the one the operator asked for and the one that is easy to lose: a change in
 * `~/.pi/agent` reaches the box without anyone regenerating a profile, and the profile itself is never
 * written. Each test names what breaks if it is reverted.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readRoutedProviders, routedProvidersFrom } from "../src/box-profile-routes.ts";
import { projectionDirFor, readProjectionRecord, refreshProjection } from "../src/box-projection-refresh.ts";
import { generateProfile } from "../src/box-profile-generate.ts";
import { profileFileIn } from "../src/box-profile-routes.ts";

function fixture(t: { after: (fn: () => void) => void }) {
  const root = mkdtempSync(join(tmpdir(), "pi-central-projection-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const agentDir = join(root, "host-pi");
  const stateRoot = join(root, "state");
  mkdirSync(agentDir, { recursive: true });
  const writeModels = (providers: Record<string, unknown>) =>
    writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers }, null, 2));
  writeModels({
    alpha: { baseUrl: "https://alpha.example/v1", api: "openai-completions", models: [{ id: "a1" }] },
  });
  return { root, agentDir, stateRoot, writeModels };
}

test("a provider added to the host reaches the projection, and the profile is never written", (t) => {
  /*
   * Falsification: drop the models/auth writes from `refreshProjection` and the first assertion fails; write
   * through `profileFile` as well and the last one fails. This is the whole point of the module: `sync = true`
   * in the profile pointed at a copy that was frozen at generation, so a new provider was invisible with no
   * route to fix it, because regeneration is refused for an existing profile.
   */
  const f = fixture(t);
  const profile = generateProfile({ name: "operator", agentDir: f.agentDir, stateDir: f.stateRoot, home: f.root, env: { ALPHA_API_KEY: "x" } });
  const profileText = readFileSync(profile.profileFile, "utf8");
  const projection = projectionDirFor(f.stateRoot, "operator");
  assert.match(readFileSync(join(projection, "models.json"), "utf8"), /alpha/);

  f.writeModels({
    alpha: { baseUrl: "https://alpha.example/v1", api: "openai-completions", models: [{ id: "a1" }] },
    beta: { baseUrl: "https://beta.example/v1", api: "openai-completions", models: [{ id: "b1" }] },
  });
  const report = refreshProjection({
    stateRoot: f.stateRoot, name: "operator", agentDir: f.agentDir,
    env: { ALPHA_API_KEY: "x", BETA_API_KEY: "y" }, routedProviders: ["alpha"],
  });
  assert.equal(report.changed, true);
  assert.deepEqual(report.providers.map((provider) => provider.name).sort(), ["alpha", "beta"]);
  assert.match(readFileSync(join(projection, "models.json"), "utf8"), /beta/, "the box can see the new provider");
  assert.equal(readFileSync(profile.profileFile, "utf8"), profileText, "the operator's profile is untouched");
});

test("a second refresh with nothing changed writes nothing", (t) => {
  // Churn would make the file's mtime meaningless, so "when did my boxed sessions pick this up" has no answer.
  const f = fixture(t);
  generateProfile({ name: "operator", agentDir: f.agentDir, stateDir: f.stateRoot, home: f.root, env: { ALPHA_API_KEY: "x" } });
  const projection = projectionDirFor(f.stateRoot, "operator");
  const first = refreshProjection({ stateRoot: f.stateRoot, name: "operator", agentDir: f.agentDir,
    env: { ALPHA_API_KEY: "x" }, routedProviders: ["alpha"] });
  const before = statSync(join(projection, "models.json")).mtimeMs;
  const second = refreshProjection({ stateRoot: f.stateRoot, name: "operator", agentDir: f.agentDir,
    env: { ALPHA_API_KEY: "x" }, routedProviders: ["alpha"] });
  assert.equal(first.changed, false, "generation already wrote this content");
  assert.equal(second.changed, false);
  assert.equal(statSync(join(projection, "models.json")).mtimeMs, before);
});

test("a provider with no route is REPORTED, never given one", (t) => {
  /*
   * Adding an `[egress]` table would be Pi Central writing governance (ADR-0021). The honest output is the
   * name, which is what makes "open your profile" discoverable.
   */
  const f = fixture(t);
  generateProfile({ name: "operator", agentDir: f.agentDir, stateDir: f.stateRoot, home: f.root, env: { ALPHA_API_KEY: "x" } });
  f.writeModels({
    alpha: { baseUrl: "https://alpha.example/v1", api: "openai-completions", models: [{ id: "a1" }] },
    beta: { baseUrl: "https://beta.example/v1", api: "openai-completions", models: [{ id: "b1" }] },
  });
  const report = refreshProjection({ stateRoot: f.stateRoot, name: "operator", agentDir: f.agentDir,
    env: { ALPHA_API_KEY: "x" }, routedProviders: ["alpha"] });
  assert.deepEqual(report.unrouted, ["beta"]);
  const profile = join(f.root, ".strands", "box", "profiles", "operator", "profile.toml");
  assert.doesNotMatch(readFileSync(profile, "utf8"), /egress\.beta/, "no route was invented");
});

test("a route that lost its credential is reported, and its provider entry is kept", (t) => {
  /*
   * The captured environment decides which providers get an auth entry, so a refresh started from a shell
   * without the variable cannot silently shrink what the box can reach. Removing it would be a change of
   * governance wearing a refresh's clothes.
   */
  const f = fixture(t);
  generateProfile({ name: "operator", agentDir: f.agentDir, stateDir: f.stateRoot, home: f.root, env: { ALPHA_API_KEY: "x" } });
  const report = refreshProjection({ stateRoot: f.stateRoot, name: "operator", agentDir: f.agentDir,
    env: {}, routedProviders: ["alpha"] });
  assert.deepEqual(report.missingCredentials, ["alpha"]);
  assert.deepEqual(report.providers.map((provider) => provider.name), ["alpha"], "still in the projection");
  assert.match(readFileSync(join(projectionDirFor(f.stateRoot, "operator"), "auth.json"), "utf8"), /alpha/,
    "the recorded environment, not the current one, decides the entry");
});

test("a projection with no providers is left as it was, with the reason", (t) => {
  // Overwriting a working projection with an empty one is the failure a refresh must not have: it would take
  // the box's only provider away because the host file was mid-edit.
  const f = fixture(t);
  generateProfile({ name: "operator", agentDir: f.agentDir, stateDir: f.stateRoot, home: f.root, env: { ALPHA_API_KEY: "x" } });
  const path = join(projectionDirFor(f.stateRoot, "operator"), "models.json");
  const before = readFileSync(path, "utf8");
  f.writeModels({});
  const report = refreshProjection({ stateRoot: f.stateRoot, name: "operator", agentDir: f.agentDir,
    env: { ALPHA_API_KEY: "x" }, routedProviders: ["alpha"] });
  assert.equal(report.changed, false);
  assert.match(report.problem ?? "", /no provider was found/);
  assert.equal(readFileSync(path, "utf8"), before, "the previous projection survives");
});

test("the refresh records what it projected, so the next one is not re-decided by a new shell", (t) => {
  const f = fixture(t);
  generateProfile({ name: "operator", agentDir: f.agentDir, stateDir: f.stateRoot, home: f.root, env: { ALPHA_API_KEY: "x" } });
  const created = readProjectionRecord(f.stateRoot, "operator");
  assert.deepEqual(created?.credentialProviders, ["alpha"]);
  refreshProjection({ stateRoot: f.stateRoot, name: "operator", agentDir: f.agentDir,
    env: { ALPHA_API_KEY: "x" }, routedProviders: ["alpha"], now: () => new Date("2026-01-02T03:04:05Z") });
  const after = readProjectionRecord(f.stateRoot, "operator");
  assert.equal(after?.refreshedAt, "2026-01-02T03:04:05.000Z");
});

test("an unreadable record is unknown, not empty", (t) => {
  // "No providers were captured" would write an auth.json with fewer entries than the profile routes.
  const f = fixture(t);
  mkdirSync(projectionDirFor(f.stateRoot, "operator"), { recursive: true });
  writeFileSync(join(projectionDirFor(f.stateRoot, "operator"), "projection.json"), "not json");
  assert.equal(readProjectionRecord(f.stateRoot, "operator"), undefined);
});

test("routes are read from the profile's own shape, including quoted names and nesting", () => {
  /*
   * A parser dependency in the launch path would be worse than a scan: a parse failure would have to mean
   * "no routes", which reports every provider as unrouted — the one wrong answer.
   */
  const toml = [
    "[profile]",
    'name = "operator"',
    '[egress."my-provider"]',
    'destinations = ["https://a.example"]',
    "[egress.beta]",
    "[egress.beta.secret]",
    'ref = "env://BETA_API_KEY"',
    "# [egress.commented-out]",
    'deny = ["~/.ssh"]',
  ].join("\n");
  assert.deepEqual(routedProvidersFrom(toml).routed, ["beta", "my-provider"]);
});

test("an unreadable profile is reported as unknown, not as having no routes", (t) => {
  const f = fixture(t);
  const result = readRoutedProviders(join(f.root, "absent", "profile.toml"));
  assert.equal(result.unreadable, true);
  assert.deepEqual(result.routed, []);
});

test("the launch path reads routes without importing the generator", () => {
  /*
   * Falsification: make the supervisor/build use `profileFileFor` from the generator and
   * `invariants.test.ts` fails. Keeping profile GENERATION out of the session path is what makes "Pi Central
   * never writes the profile" a structural property rather than a promise, so the reader of a profile path
   * lives in its own module.
   */
  assert.equal(profileFileIn(undefined, "/home/op", "team"), "/home/op/.strands/box/profiles/team/profile.toml");
  assert.equal(profileFileIn("/other/box", "/home/op", "team"), "/other/box/profiles/team/profile.toml");
});

test("a refresh writes the projection atomically, so a launch never copies a half-written file", (t) => {
  /*
   * A plain truncate-and-write would let a Box launch between the two steps copy an empty auth.json into the
   * box, which reads as "no providers" and looks like a projection bug rather than a race. Asserted by content
   * after the fact: the file is either wholly old or wholly new, and there is no stray `.tmp` left behind.
   */
  const f = fixture(t);
  generateProfile({ name: "operator", agentDir: f.agentDir, stateDir: f.stateRoot, home: f.root, env: { ALPHA_API_KEY: "x" } });
  f.writeModels({
    alpha: { baseUrl: "https://alpha.example/v1", api: "openai-completions", models: [{ id: "a1" }] },
    gamma: { baseUrl: "https://gamma.example/v1", api: "openai-completions", models: [{ id: "g1" }] },
  });
  refreshProjection({ stateRoot: f.stateRoot, name: "operator", agentDir: f.agentDir,
    env: { ALPHA_API_KEY: "x", GAMMA_API_KEY: "y" }, routedProviders: ["alpha", "gamma"] });
  const dir = projectionDirFor(f.stateRoot, "operator");
  const leftovers = readdirSync(dir).filter((entry) => entry.endsWith(".tmp"));
  assert.deepEqual(leftovers, [], "no temporary file survives a successful refresh");
  assert.doesNotThrow(() => JSON.parse(readFileSync(join(dir, "auth.json"), "utf8")), "and the file is complete JSON");
});

test("a profile directory that does not exist is not created by a refresh", (t) => {
  // A hand-written profile has no projection of Pi Central's; writing one would be inventing state.
  const f = fixture(t);
  const path = join(projectionDirFor(f.stateRoot, "handwritten"), "models.json");
  refreshProjection({ stateRoot: f.stateRoot, name: "handwritten", agentDir: f.agentDir,
    env: { ALPHA_API_KEY: "x" }, routedProviders: [] });
  assert.equal(existsSync(path), false);
});
