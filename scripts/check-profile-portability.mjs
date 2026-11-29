#!/usr/bin/env node
/**
 * A shipped profile may name only what it can derive.
 *
 * The rule exists because the temptation is specific and reasonable-looking: a Homebrew
 * macOS machine cannot start the agent in an @box/pi box without granting
 * /opt/homebrew/etc/openssl@4/openssl.cnf next to node's formula, and the fix is one line.
 * Shipping that line would put four local facts -- a prefix, a formula version, a layout
 * choice, and one node build's compiled OPENSSLDIR -- into every installation, where they
 * rot silently on the next version bump.
 *
 * So the rule is asserted rather than written down. A profile may interpolate what Box
 * provides (home, root, workspace) and may name paths true on any POSIX machine. It may
 * not name a package manager's tree.
 *
 * Falsification for this check: add a deny on "/opt/homebrew/etc/openssl@4/openssl.cnf"
 * to the shipped set below and watch it fail. A check that only passes is decoration.
 *
 *   node scripts/check-profile-portability.mjs
 */

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The shipped profiles, as data — READ from policies/solo.json, not restated here.
 *
 * It used to be a literal copy of renderPolicyFragment()'s paths, with a note saying that when the profile
 * moved to data (slice 9-11) this array would become a read. That is now true. Keeping the copy would have
 * been the failure the note was guarding against: a check asserting a rule about a set it does not read.
 */
const PROFILE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "policies");
const shippedProfileFiles = readdirSync(PROFILE_DIR)
  .filter((name) => name.endsWith(".json"))
  .sort();

const SHIPPED_PROFILES = shippedProfileFiles.map((name) => ({
  name,
  profile: JSON.parse(readFileSync(join(PROFILE_DIR, name), "utf8")),
}));

/**
 * Every path a shipped profile names, from both surfaces.
 *
 * The deny list is the one the rule was written for, and the allow list is checked too: the Homebrew
 * temptation is a GRANT of OpenSSL's config, so a check that read only denies would miss the case that
 * produced the rule.
 */
const SHIPPED_DENY_PATHS = SHIPPED_PROFILES.flatMap(({ name, profile }) =>
  [...(profile.deny ?? []), ...(profile.allow ?? [])].map((rule) => ({
    path: rule.path,
    surface: (profile.deny ?? []).includes(rule) ? "deny" : "allow",
    profile: name,
  })),
);

/** Prefixes that belong to one machine's package manager, never to a shipped profile. */
const PACKAGE_MANAGER_PREFIXES = [
  "/opt/homebrew",
  "/usr/local/Cellar",
  "/usr/local/opt",
  "/nix/store",
  "/home/linuxbrew",
  "/opt/local",
  "/snap",
  "/var/lib/flatpak",
];

/** Derivable, because Pi Central or Box interpolates them. */
const ALLOWED_TOKENS = ["${{ home }}", "${{ root }}", "${{ workspace }}", "{{agentRoot}}", "{{workspace}}"];

const problems = [];

for (const { path, surface, profile } of SHIPPED_DENY_PATHS) {
  // A shipped profile names only what it can derive: a home-relative path (a leading slash, which the
  // renderer expands against HOME_DIR) or a template. A package-manager tree is one machine's furniture.
  const usesToken = ALLOWED_TOKENS.some((t) => path.includes(t));
  if (usesToken) continue;
  const homeRelative = path.startsWith("/") && !PACKAGE_MANAGER_PREFIXES.some((p) => path === p || path.startsWith(p + "/"));
  if (homeRelative) continue;

  for (const prefix of PACKAGE_MANAGER_PREFIXES) {
    if (path === prefix || path.startsWith(prefix + "/")) {
      problems.push(
        profile + " " + surface + ": " + path +
          "\n    names the package-manager prefix " +
          prefix +
          ", which is one machine's furniture." +
          "\n    An installation overlay owns this, or upstream does. See docs/POLICY.md.",
      );
    }
  }

  if (!path.startsWith("/") && !usesToken) {
    problems.push(path + "\n    is neither absolute nor token-prefixed, so it resolves nowhere.");
  }
}

if (SHIPPED_DENY_PATHS.length === 0) {
  problems.push(
    "the shipped deny set is empty, so this check proves nothing." +
      "\n    A check that passes on an empty corpus is decoration -- see fragment.test.ts," +
      "\n    which asserts that a deliberately broken fragment DOES report a syntax error.",
  );
}

if (problems.length > 0) {
  console.error("check-profile-portability: " + problems.length + " problem(s)\n");
  for (const p of problems) console.error("  " + p + "\n");
  process.exit(1);
}

console.log(
  "check-profile-portability: OK — " +
    SHIPPED_PROFILES.length +
    " shipped profile(s), " +
    SHIPPED_DENY_PATHS.length +
    " paths across both surfaces, none naming a package manager",
);
