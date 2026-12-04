#!/usr/bin/env node
/**
 * Every profile a session could be confined by may name only what it can derive.
 *
 * The rule exists because the temptation is specific and reasonable-looking: a Homebrew
 * macOS machine cannot start the agent in an @box/pi box without granting
 * /opt/homebrew/etc/openssl@4/openssl.cnf next to node's formula, and the fix is one line.
 * Shipping that line would put four local facts -- a prefix, a formula version, a layout
 * choice, and one node build's compiled OPENSSLDIR -- into every installation, where they
 * rot silently on the next version bump.
 *
 * ## What it checks, now that Pi Central ships no profile
 *
 * Two sets, because the project moved:
 *
 *   1. the BASELINE in code, the mechanism every session starts inside
 *   2. the installed JSON policy named by PI_CENTRAL_POLICY_PROFILE, if one is configured
 *
 * The second is the one that matters for an installation: an organisation's profile is where
 * a package-manager path actually gets written, so it is checked before a session runs rather
 * than after one rots.
 *
 * Falsification: add a deny on /opt/homebrew/etc/openssl@4/openssl.cnf to either set and watch
 * it fail. A check that only passes is decoration.
 *
 *   node scripts/check-profile-portability.mjs
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Where an installed profile lives, and the variable that names it. Mirrors policy-profile.ts. */
const PROFILE_DIR = join(homedir(), ".strands", "box", "profiles");
const PROFILE_ENV = "PI_CENTRAL_POLICY_PROFILE";

/**
 * The baseline, as data.
 *
 * Read through the module rather than restated here: this script is plain Node and the module is
 * TypeScript, so it runs the same way the test suite does. One source, no second copy to drift.
 */
function readBaseline() {
  const source = join(ROOT, "packages", "orchestrator", "src", "baseline-policy.ts");
  const text = execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "--input-type=module",
      "-e",
      'import { BASELINE_POLICY } from ' + JSON.stringify(source) +
        '; process.stdout.write(JSON.stringify(BASELINE_POLICY));',
    ],
    { encoding: "utf8" },
  );
  return JSON.parse(text);
}

/** The configured profile, or undefined when the installation uses the baseline. */
function readConfigured() {
  const configured = process.env[PROFILE_ENV];
  if (!configured) return undefined;
  const file =
    configured.includes(sep) || configured.includes("/")
      ? resolve(configured)
      : join(PROFILE_DIR, configured + ".json");
  if (!existsSync(file)) {
    // Not a portability verdict: an installation naming a missing profile has a different problem,
    // and this check is not where it should be found. Say so and check the baseline only.
    console.warn("check-profile-portability: " + PROFILE_ENV + " names " + file + ", which does not exist");
    return undefined;
  }
  return { name: file, profile: JSON.parse(readFileSync(file, "utf8")) };
}

const configured = readConfigured();
const PROFILES = [
  { name: "pi-central-baseline (in code)", profile: readBaseline() },
  ...(configured ? [configured] : []),
];

/** Every path either surface names, so a GRANT of a package-manager file is caught too. */
const PATHS = PROFILES.flatMap(({ name, profile }) =>
  [...(profile.deny ?? []), ...(profile.allow ?? [])].map((rule) => ({
    path: rule.path,
    surface: (profile.deny ?? []).includes(rule) ? "deny" : "allow",
    profile: name,
  })),
);

/** Prefixes that belong to one machine's package manager, never to a profile. */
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

const problems = [];
for (const { path, surface, profile } of PATHS) {
  for (const prefix of PACKAGE_MANAGER_PREFIXES) {
    if (path === prefix || path.startsWith(prefix + "/")) {
      problems.push(
        profile + ": " + surface + ' "' + path + '" names a package-manager tree (' + prefix + ")." +
          "\n  A profile may interpolate what the box provides, or name a path true on any POSIX machine." +
          "\n  A prefix, a formula version, or one build's OPENSSLDIR is one machine's furniture.",
      );
    }
  }
}

if (problems.length > 0) {
  console.error("check-profile-portability: " + problems.length + " problem(s)\n");
  for (const problem of problems) console.error("  " + problem);
  process.exit(1);
}

console.log(
  "check-profile-portability: OK — " + PROFILES.length + " profile(s), " + PATHS.length +
    " paths across both surfaces, none naming a package manager",
);
for (const { name, profile } of PROFILES) {
  console.log("  " + name + ": " + (profile.deny ?? []).length + " deny, " + (profile.allow ?? []).length + " allow");
}
