/**
 * The policy as data, and the one direction it may move (ADR-0020 §6, issue #314).
 *
 * The load-bearing test is the refusal. A test that only shows a narrowing overlay being accepted would
 * pass just as happily against a composer that merged everything, so every refusal here is paired with an
 * acceptance of the same shape — and the widening arm is written to FAIL if the refusal is removed.
 *
 * The shipped profile's rules are also read back and compared to what fragment.ts renders, because
 * "the rules do not change, only where they live" is a claim about two artifacts agreeing. A restatement
 * that had quietly dropped a path would otherwise be indistinguishable from a move.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BASELINE_PROFILE_NAME,
  PACKAGE_MANAGER_PREFIXES,
  composeProfile,
  describeProfile,
  readShippedProfile,
  validateProfile,
  wideningReason,
  type PolicyProfile,
  type ProfileRule,
} from "../src/policy-profile.ts";

// No profile configured in the environment a test runs in, so this is the baseline: the mechanism, which
// is the thing this project actually ships. A profile is an installation's, and reading one here would
// make the suite depend on a developer's machine.
const solo = readShippedProfile();

const rule = (over: Partial<ProfileRule> = {}): ProfileRule => ({
  id: "overlay-rule",
  path: "/.ssh",
  kind: "home-subpath",
  operations: ["read"],
  why: "a test rule",
  ...over,
});

const overlay = (over: { name?: string; deny?: ProfileRule[]; allow?: ProfileRule[] } = {}) => ({
  name: over.name ?? "test-overlay",
  profile: { deny: over.deny ?? [], allow: over.allow ?? [] },
});

// --- The shipped profile -------------------------------------------------------------------------

test("the baseline carries no name an installation would recognise, is versioned, and every rule states its reason", () => {
  // It is named for what it is. Calling it "solo" made it read like a recommendation, which is exactly the
  // confusion that led to a project shipping a governance opinion as though it were a default.
  assert.equal(solo.name, BASELINE_PROFILE_NAME);
  assert.equal(solo.name, "pi-central-baseline");
  assert.ok(Number.isInteger(solo.version) && solo.version >= 1);
  for (const rule of [...solo.deny, ...solo.allow]) {
    assert.ok(rule.why.trim().length > 0, rule.id + " must state why it exists");
  }
});

test("the shipped profile names no package-manager tree, on either surface", () => {
  // The rule POLICY.md states, asserted against the data rather than against a restatement of it.
  // Falsified by adding /opt/homebrew/etc/openssl@4/openssl.cnf to allow: this fails, and so does
  // scripts/check-profile-portability.mjs.
  for (const rule of [...solo.deny, ...solo.allow]) {
    for (const prefix of PACKAGE_MANAGER_PREFIXES) {
      assert.ok(
        rule.path !== prefix && !rule.path.startsWith(prefix + "/"),
        rule.id + " names " + prefix + ", which is one machine's furniture",
      );
    }
  }
});

test("solo carries the host's credential denies, so the move to data did not drop one", () => {
  // "The rules do not change, only where they live and what they are called" is a claim about two artifacts
  // agreeing, so it is measured. Each of these is a path fragment.ts renders a deny for; a move that lost
  // one would be silent otherwise.
  const denied = solo.deny.map((entry) => entry.path);
  for (const path of [
    "/.gitconfig",
    "/.config/git",
    "/.gitattributes",
    "/.config/gh",
    "/.ssh",
    "/Library/Keychains",
  ]) {
    assert.ok(denied.includes(path), "solo must deny " + path + ", as fragment.ts does");
  }
  // The directory, not a list of key names: the property C15c records.
  assert.ok(denied.includes("/.ssh"), "~/.ssh is denied as a directory");
  assert.ok(
    !denied.some((path) => /id_|_rsa|_ed25519/.test(path)),
    "no key-name pattern may appear, which is the failure the directory deny replaced",
  );
});

test("the agent's own root is granted, or the denies above make the session unusable", () => {
  // The C12 shape: configuring the session to read a file its own sandbox denies. Measured twice in this
  // project's history, so it is asserted rather than trusted.
  const allowed = solo.allow.find((entry) => entry.path === "{{agentRoot}}");
  assert.ok(allowed !== undefined, "solo must grant the agent's own root");
  assert.deepEqual([...allowed.operations].sort(), ["read", "write"]);
});

test("validateProfile refuses a rule with no reason, and one that mixes a template", () => {
  // Both are refusals rather than warnings: the first makes review impossible, the second makes the path
  // something other than the directory the installation chose.
  const base = { name: "x", version: 1, description: "", notes: [], deny: [], allow: [] };
  assert.throws(() => validateProfile({ ...base, deny: [rule({ why: "  " })] }, "test"), /why/);
  assert.throws(() => validateProfile({ ...base, deny: [rule({ path: "{{agentRoot}}/sub" })] }, "test"), /mixes a template/);
  assert.throws(() => validateProfile({ ...base, deny: [rule({ kind: "nonsense" as never })] }, "test"), /unknown kind/);
  assert.throws(() => validateProfile({ ...base, deny: [rule({ operations: [] })] }, "test"), /no operations/);
});

// --- The direction: narrowing accepted, widening refused ----------------------------------------

test("an overlay that ADDS a deny is accepted, because narrowing cannot hurt anyone", () => {
  const result = composeProfile(solo, [overlay({ deny: [rule({ id: "extra-read", path: "/.secrets", operations: ["read"] })] })]);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.ok(result.profile.deny.some((entry) => entry.id === "extra-read"));
  assert.ok(result.profile.deny.length === solo.deny.length + 1);
});

test("an overlay that PERMITS a path the shipped profile denies is REFUSED", () => {
  // THE criterion. Removing the loop in wideningReason makes this pass with a merged profile, which is the
  // accept-and-merge defect the slice exists to prevent.
  const result = composeProfile(solo, [overlay({ allow: [rule({ id: "sneak-ssh", path: "/.ssh", operations: ["read"] })] })]);
  assert.equal(result.ok, false);
  if (result.ok) return;
  // More than one refusal is CORRECT rather than a bug: the shipped profile denies ~/.ssh at two
  // specificities (the directory, and the base profile's own narrower literals restated), so one overlay
  // permit collides with each. Asserting a count here would fail the moment the profile grew a rule,
  // which it did — so the assertion is the property: every refusal is about THIS rule, and each says why.
  assert.ok(result.refusals.length >= 1, "permitting a denied path must be refused");
  for (const refusal of result.refusals) {
    assert.equal(refusal.rule, "sneak-ssh");
    assert.match(refusal.reason, /may only narrow the boundary/);
  }
});

test("the refusal names the shipped rule it would have undone, so a reader knows what they hit", () => {
  const refusals = wideningReason(
    { deny: [], allow: [rule({ id: "sneak-gitconfig", path: "/.gitconfig", operations: ["read"] })] },
    solo,
  );
  assert.equal(refusals.length, 1);
  assert.match(refusals[0]!.reason, /host-gitconfig/);
});

test("an overlay that names a package-manager tree is refused, so it cannot enter by the side door", () => {
  // The AND is deliberate: ~/.cargo is that user's own tree, while /opt/homebrew is a prefix that would
  // ship to everyone. Only the absolute form is refused.
  const absolute = composeProfile(solo, [
    overlay({ deny: [rule({ id: "brew", path: "/opt/homebrew/etc/openssl@4/openssl.cnf", kind: "literal" })] }),
  ]);
  assert.equal(absolute.ok, false);
  if (absolute.ok) return;
  assert.match(absolute.refusals[0]!.reason, /package manager's tree/);
});

test("one widening overlay refuses the WHOLE set, rather than applying the narrowing ones", () => {
  // All-or-nothing: starting a session under a boundary assembled from files whose authors each believed
  // theirs took effect is the composition failure C15c records, arrived at from configuration.
  const result = composeProfile(solo, [
    overlay({ name: "narrowing-is-fine", deny: [rule({ id: "extra", path: "/.secrets", operations: ["read"] })] }),
    overlay({ name: "widening-is-not", allow: [rule({ id: "sneak", path: "/.ssh", operations: ["read"] })] }),
  ]);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.refusals[0]?.overlay, "widening-is-not");
});

test("an overlay with nothing in it is accepted and changes nothing", () => {
  const result = composeProfile(solo, [overlay()]);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.profile.deny.length, solo.deny.length);
  assert.deepEqual(result.appliedOverlays, ["test-overlay"]);
});

test("a permit for a path nobody denies is NOT widening, so an overlay can still grant what it needs", () => {
  // Without this the rule would be unusable: an installation overlay exists partly to grant one machine's
  // furniture (the Homebrew OpenSSL case), and a blanket refusal of permits would make POLICY.md's own
  // worked example inexpressible.
  const result = composeProfile(
    { ...solo } as PolicyProfile,
    [overlay({ allow: [rule({ id: "own-tree", path: "{{workspace}}", kind: "subpath", operations: ["read", "write"] })] })],
    { workspace: "/work/here" },
  );
  assert.equal(result.ok, true);
});

// --- The flag that must never be passed ---------------------------------------------------------

test("no source file passes --trust-workdir-config (a repository must not widen the boundary)", () => {
  // Measured: Safehouse's <workdir>/.safehouse takes key=value options and granted a path the appended
  // fragment never named, three times over. So the product does not read that file, and a repository cannot
  // widen the boundary by committing one.
  //
  // This is an assertion rather than a note because reintroducing it is ONE LINE, and the line looks like
  // enabling a feature rather than widening a boundary. The check reads every orchestrator source file,
  // and the flag is legitimately named in comments that explain why it is not passed — so the test looks
  // for the flag as an ARGUMENT, in a string literal that is not a comment line.
  const src = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");
  const offenders: string[] = [];
  for (const file of readdirSync(src)) {
    if (!file.endsWith(".ts")) continue;
    const lines = readFileSync(join(src, file), "utf8").split("\n");
    lines.forEach((line, index) => {
      const trimmed = line.trimStart();
      if (trimmed.startsWith("*") || trimmed.startsWith("//")) return;
      if (!line.includes("trust-workdir-config")) return;
      offenders.push(file + ":" + (index + 1) + ": " + trimmed);
    });
  }
  assert.deepEqual(offenders, [], "a workdir config must never be trusted: " + offenders.join("; "));
});

// --- The status a machine reports (slice 9-9 reads this) -----------------------------------------

test("describeProfile states the profile, its version, and whether an overlay applied", () => {
  // The status line must not claim more than the profile holds, so the overlay is named rather than folded
  // into a single number.
  assert.match(describeProfile(solo), /^pi-central-baseline v\d+: \d+ denies, no installation overlay$/);
  assert.match(describeProfile(solo, ["homebrew"]), /overlays homebrew$/);
});
