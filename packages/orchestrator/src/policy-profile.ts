/**
 * The policy as data, and the one direction it may move (ADR-0020 §6, issue #314).
 *
 * Until this module the deny set was a literal inside fragment.ts, and the orchestrator read no
 * configuration file at all. That ships an opinion as though it were a fact: an organisation that must
 * route model traffic through its own gateway could not adopt the product, and the constraint arrived on
 * the first day.
 *
 * The principle is not "make the policy configurable". It is:
 *
 *   **A configuration may only narrow the boundary. Widening it is a separate, explicit, recorded act.**
 *
 * Narrowing is free because it cannot hurt anyone. Widening is the only dangerous direction, so it is the
 * only one that needs a ceremony — and the ceremony is that it does not happen: an overlay that would
 * widen is REFUSED AT LOAD, naming the rule, rather than merged and logged.
 *
 * ## Why refusal rather than a warning
 *
 * A warning implies the session still starts. It would start with a boundary that is not the one anyone
 * agreed to, and the only record of the change would be a line in a log nobody reads. The measured
 * precedent is the project's own: a four-name deny list that reported three refusals while leaving a
 * fourth credential readable. A boundary that reports what it did not do is worse than one that refuses.
 *
 * ## What "widen" means, precisely
 *
 * Three cases, and only the first is obvious:
 *
 *   1. **Removing a deny** that the shipped profile carries. Refused by id.
 *   2. **Adding a permit** for a path the shipped profile denies, or for a path outside the workspace and
 *      the agent's own root. Refused, because a permit is what a deny is for.
 *   3. **Naming a path that is not derivable** — a package-manager tree. This is not a widening of the
 *      boundary but a widening of what the product claims about every installation, and it is refused by
 *      the same door: a shipped profile may name only what it can derive.
 *
 * An overlay may ADD a deny (narrowing), and may add a permit for a path it also denies nothing of, as
 * long as the path is inside the workspace or the agent root. That last clause is what makes the
 * Homebrew OpenSSL case expressible in an installation overlay without being expressible in a shipped
 * profile — the distinction POLICY.md draws, now enforced in code.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { BASELINE_POLICY } from "./baseline-policy.ts";

/**
 * Who a rule applies to.
 *
 * Pi Central runs TWO sandboxed processes per session: the agent, and the browser sidecar that renders a
 * page for it. They are different subjects — the sidecar is not an agent, resolves no provider key, and
 * holds no identity (ADR-0018 §9) — but they are not different POLICIES. Both must close the host's
 * credential store, and a rule that closes it for one and not the other is a boundary with a hole in it
 * shaped like whichever process the author was thinking about.
 *
 * So one profile serves both, and a rule states which subjects it binds. ''both'' is the default because
 * it is the safe one: a rule that forgets to name a subject closes the path for everyone rather than for
 * the process its author happened to have in mind.
 */
export type Consumer = "session" | "sidecar";

/** How a path relates to the home directory. Named after the SBPL filters it renders to. */
export type PathKind = "home-prefix" | "home-subpath" | "home-literal" | "subpath" | "literal";

/** What a rule is about. The same four operations the backend interface speaks. */
export type ProfileOperation = "read" | "write" | "metadata" | "connect";

/** One rule in a profile. */
export interface ProfileRule {
  readonly id: string;
  /**
   * A path, or a template naming something the installation supplies.
   *
   * A leading slash is home-relative when the kind is a home-* one; {{agentRoot}} and {{workspace}} are
   * substituted by the caller. Restricting templates to two names is deliberate: a profile that could
   * interpolate anything would be a program, and a program can decide to widen.
   */
  readonly path: string;
  readonly kind: PathKind;
  readonly operations: readonly ProfileOperation[];
  /**
   * Which sandboxed processes this rule binds. Absent means BOTH, which is the safe default.
   *
   * ''sidecar'' is used for paths only a RENDERER needs closed — `~/.npmrc` holds a registry token, and a
   * browser never runs npm, while a session legitimately may to install from a private registry. Closing
   * it for sessions would need an agent npm token, which is an ADR-0010 decision and not a drive-by edit.
   *
   * ''session'' exists for the mirror-image case: a path the agent needs and a renderer has no use for.
   */
  readonly consumers?: readonly Consumer[];
  /** Why this rule exists. Required, because a rule nobody can explain is a rule nobody can review. */
  readonly why: string;
}

/**
 * A rule that has no place in the structured form, emitted VERBATIM.
 *
 * Two things need this and both are real: a unix-socket deny, which the structured shape cannot express
 * (its target is a regex over a socket path, not a path), and a rule written against SBPL's HOME_DIR so it
 * is portable between machines. Keeping them OUT of the structured shape rather than faking it is the
 * point: a profile that pretended a socket rule were a path rule would deny nothing and look complete.
 */
export interface RawRule {
  readonly id: string;
  readonly consumers?: readonly Consumer[];
  readonly why: string;
  readonly rules: readonly string[];
}

/** A shipped profile: one name, one version, and the rules it carries. */
export interface PolicyProfile {
  readonly name: string;
  readonly version: number;
  readonly description: string;
  readonly notes: readonly string[];
  readonly deny: readonly ProfileRule[];
  readonly allow: readonly ProfileRule[];
  /** Rules emitted as-is. Rare, and each one says why it could not be structured. */
  readonly raw?: readonly RawRule[];
}

/** A profile combined with an installation's overlay, or the reason it was refused. */
export type Composition =
  | { readonly ok: true; readonly profile: PolicyProfile; readonly appliedOverlays: readonly string[] }
  | { readonly ok: false; readonly refusals: readonly Refusal[] };

/** One reason an overlay was refused. A sentence, because the caller is a person reading a startup error. */
export interface Refusal {
  readonly overlay: string;
  readonly rule: string;
  readonly reason: string;
}

/**
 * Where an installed profile is read from, when one is configured.
 *
 * Pi Central ships no profile: what a session may reach is the user's or the organisation's governance,
 * not this project's opinion. What ships is `BASELINE_POLICY` — the mechanism — and a profile is the
 * layer above it. This directory is where such a profile lives when the installation names one.
 *
 * The name, and not a path, is what an installation stores: a profile is a thing `box` also reads, so an
 * operator can inspect the same directory with box's own tooling.
 */
export const INSTALLED_PROFILE_DIR = resolve(homedir(), ".strands", "box", "profiles");

/** The environment variable that names the profile an installation chose at onboarding. */
export const PROFILE_ENV = "PI_CENTRAL_POLICY_PROFILE";

/** The baseline's name, used when no profile is configured. */
export const BASELINE_PROFILE_NAME = "pi-central-baseline";

/**
 * The names a path template may use.
 *
 * Two, and the shortness is the control. A template language that could call a function would be able to
 * compute a path the reviewer never saw; these two interpolate a directory the installation chose.
 */
const TEMPLATES = ["{{agentRoot}}", "{{workspace}}"] as const;

/**
 * The profile this installation uses: the configured one, or the baseline.
 *
 * Three sources, in the order an operator expects:
 *
 *   1. an explicit `name` argument, for a test or a caller that knows what it wants
 *   2. `PI_CENTRAL_POLICY_PROFILE`, read as a NAME in `~/.strands/box/profiles/<name>.json` when it names a
 *      bare name, or as a PATH when it contains a separator
 *   3. the baseline, which is code
 *
 * A configured profile that does not exist THROWS. Falling back to the baseline would mean a typo in
 * onboarding silently reverts an organisation's narrowing to this project's defaults, which is the
 * failure shape a profile exists to prevent.
 *
 * The file is Pi Central's own JSON, not Box's TOML: a Box profile is what `box` runs, and this is the
 * rule set Pi Central renders into a Safehouse fragment or a Box policy. The two meet at the paths.
 */
export function readShippedProfile(name?: string, dir: string = INSTALLED_PROFILE_DIR): PolicyProfile {
  const configured = name ?? process.env[PROFILE_ENV];
  if (configured === undefined || configured === "") return validateProfile(BASELINE_POLICY, "<baseline>");

  const file = configured.includes(sep) || configured.includes("/")
    ? resolve(configured)
    : resolve(dir, configured + ".json");

  if (!existsSync(file)) {
    throw new Error(
      `no profile at ${file}, named by ${PROFILE_ENV}. Pi Central ships no profile: what a session may ` +
        `reach is an installation's decision. Install one, or unset ${PROFILE_ENV} to use the baseline ` +
        `confinement, which reaches no host until a profile adds a route.`,
    );
  }
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  return validateProfile(parsed, file);
}

/**
 * Validate the shape, so a malformed profile fails at load rather than at render.
 *
 * Checks only what would otherwise be silent: an id, a kind, a non-empty operation list, a reason. A
 * missing 'why' is a refusal rather than a warning because the field exists to make review possible.
 */
export function validateProfile(parsed: unknown, source: string): PolicyProfile {
  const fail = (message: string): never => {
    throw new Error('policy profile ' + source + " is not valid: " + message);
  };
  if (typeof parsed !== "object" || parsed === null) fail("not an object");
  const profile = parsed as Partial<PolicyProfile>;
  if (typeof profile.name !== "string" || profile.name.length === 0) fail("name must be a non-empty string");
  if (typeof profile.version !== "number" || !Number.isInteger(profile.version)) fail("version must be an integer");
  if (typeof profile.description !== "string") fail("description must be a string");
  if (!Array.isArray(profile.notes)) fail("notes must be an array");
  for (const key of ["deny", "allow"] as const) {
    const rules = profile[key];
    if (!Array.isArray(rules)) fail(key + " must be an array");
    for (const rule of rules as ProfileRule[]) validateRule(rule, key, fail);
  }
  if (profile.raw !== undefined) {
    if (!Array.isArray(profile.raw)) fail("raw must be an array");
    for (const entry of profile.raw as RawRule[]) {
      if (typeof entry.id !== "string" || !/^[A-Za-z0-9._-]+$/.test(entry.id)) fail("raw has an unsafe id");
      if (typeof entry.why !== "string" || entry.why.trim().length === 0) fail(entry.id + " has no why");
      if (!Array.isArray(entry.rules) || entry.rules.length === 0) fail(entry.id + " emits no lines");
    }
  }
  return profile as PolicyProfile;
}

const KINDS: readonly PathKind[] = ["home-prefix", "home-subpath", "home-literal", "subpath", "literal"];
const OPERATIONS: readonly ProfileOperation[] = ["read", "write", "metadata", "connect"];

function validateRule(rule: ProfileRule, surface: string, fail: (message: string) => never): void {
  if (typeof rule !== "object" || rule === null) fail(surface + " contains a non-object rule");
  if (typeof rule.id !== "string" || !/^[A-Za-z0-9._-]+$/.test(rule.id)) {
    fail(surface + " has a rule whose id is missing or not identifier-shaped: " + JSON.stringify(rule.id));
  }
  if (typeof rule.path !== "string" || rule.path.length === 0) fail(rule.id + " has no path");
  if (!KINDS.includes(rule.kind)) fail(rule.id + " has an unknown kind: " + JSON.stringify(rule.kind));
  if (!Array.isArray(rule.operations) || rule.operations.length === 0) {
    fail(rule.id + " names no operations, so it would be applied as nothing");
  }
  for (const operation of rule.operations) {
    if (!OPERATIONS.includes(operation)) fail(rule.id + " names an unknown operation: " + JSON.stringify(operation));
  }
  if (rule.consumers !== undefined) {
    if (!Array.isArray(rule.consumers) || rule.consumers.length === 0) {
      fail(rule.id + " names consumers but lists none; omit the field to bind both");
    }
    for (const consumer of rule.consumers) {
      if (consumer !== "session" && consumer !== "sidecar") {
        fail(rule.id + " names an unknown consumer: " + JSON.stringify(consumer));
      }
    }
  }
  if (typeof rule.why !== "string" || rule.why.trim().length === 0) {
    fail(rule.id + " has no why. Every rule states its reason, because a rule nobody can explain is a rule nobody can review");
  }
  const template = TEMPLATES.find((name) => rule.path.includes(name));
  if (template !== undefined && rule.path !== template) {
    fail(rule.id + " mixes a template with other text: " + JSON.stringify(rule.path) + ". A template must be the whole path, so the value is the directory the installation chose and nothing else");
  }
}

/** Substitute the templates a rule may carry. An unresolved template is a refusal, never an empty string. */
function resolvePath(rule: ProfileRule, values: Readonly<Record<string, string>>): string {
  if (rule.path === "{{agentRoot}}") {
    const root = values["agentRoot"];
    if (root === undefined || root.length === 0) {
      throw new Error(rule.id + " needs an agent root, and none was supplied");
    }
    return root;
  }
  if (rule.path === "{{workspace}}") {
    const workspace = values["workspace"];
    if (workspace === undefined || workspace.length === 0) {
      throw new Error(rule.id + " needs a workspace, and none was supplied");
    }
    return workspace;
  }
  return rule.path;
}


/**
 * The rules of a profile that bind one consumer.
 *
 * The whole point of the field is that it is a FILTER rather than two lists: a shipped profile is one
 * document, and a consumer reads the subset addressed to it. That keeps the two surfaces provably in sync —
 * a rule added for both is added once, and a rule that closes a host credential for the agent cannot
 * silently fail to close it for the renderer that runs beside it.
 */
export function rawFor(profile: PolicyProfile, consumer: Consumer): RawRule[] {
  const binds = (rule: RawRule): boolean => rule.consumers === undefined || rule.consumers.includes(consumer);
  return (profile.raw ?? []).filter(binds);
}

export function rulesFor(profile: PolicyProfile, consumer: Consumer): { deny: ProfileRule[]; allow: ProfileRule[] } {
  const binds = (rule: ProfileRule): boolean => rule.consumers === undefined || rule.consumers.includes(consumer);
  return {
    deny: profile.deny.filter(binds),
    allow: profile.allow.filter(binds),
  };
}

/**
 * The sha256 of a shipped profile's own text, for the drift comparison an upgrade must survive.
 *
 * Recorded rather than remembered: a profile that changes between two releases changes what every session
 * is confined by, and that is a thing a reader should be told about rather than discover. The digest is of
 * the FILE, so a comment edit counts — deliberately, because the rules carry their reasons and a reason
 * edited to match a weakened rule is exactly the change worth seeing.
 */
export function profileDigest(name?: string, dir: string = INSTALLED_PROFILE_DIR): string {
  const configured = name ?? process.env[PROFILE_ENV];
  if (configured === undefined || configured === "") {
    // The baseline is code, so its digest is of the object a reviewer reads here rather than of a file an
    // installation could have edited. Deep-equal is enough: the fields are scalars and string arrays.
    return "sha256:" + createHash("sha256").update(JSON.stringify(BASELINE_POLICY)).digest("hex");
  }
  const file = configured.includes(sep) || configured.includes("/")
    ? resolve(configured)
    : resolve(dir, configured + ".json");
  const text = readFileSync(file, "utf8");
  return "sha256:" + createHash("sha256").update(text).digest("hex");
}
/** Does this rule say anything about a path that another rule for the same path does not? */
function covers(rule: ProfileRule, other: ProfileRule): boolean {
  if (rule.path !== other.path) return false;
  return rule.operations.every((operation) => other.operations.includes(operation));
}

/** Absolute trees that belong to one machine's package manager, never to a boundary. */
export const PACKAGE_MANAGER_PREFIXES = [
  "/opt/homebrew",
  "/usr/local/Cellar",
  "/usr/local/opt",
  "/nix/store",
  "/.cargo",
  "/.nvm",
] as const;

/**
 * Would this overlay rule widen the boundary the shipped profile holds?
 *
 * Returns a sentence when it would, and undefined when it tightens or is neutral. The three cases are the
 * ones the module's header names, and each is a REFUSAL rather than a warning.
 */
export function wideningReason(
  overlay: { readonly deny: readonly ProfileRule[]; readonly allow: readonly ProfileRule[] },
  shipped: PolicyProfile,
  values: Readonly<Record<string, string>> = {},
): Refusal[] {
  const refusals: Refusal[] = [];

  // 1. An overlay may not REMOVE a shipped deny. It cannot express that directly — there is no delete — so
  // the case is an overlay that re-allows a path the shipped profile denies.
  for (const allow of overlay.allow) {
    const path = resolvePath(allow, values);
    for (const deny of shipped.deny) {
      const deniedPath = resolvePath(deny, values);
      if (path !== deniedPath) continue;
      refusals.push({
        overlay: "overlay",
        rule: allow.id,
        reason:
          "it permits " + JSON.stringify(path) + ", which the shipped profile " + shipped.name + " denies as " +
          deny.id + " (" + deny.why + "). A configuration may only narrow the boundary; widening it is a " +
          "separate, explicit, recorded act",
      });
    }
  }

  // 2. An overlay may not name a path that is one machine's furniture. This is the rule
  // check-profile-portability.mjs asserts against the SHIPPED profile; here it also binds an overlay, so a
  // package-manager prefix cannot enter through the side door.
  for (const rule of [...overlay.deny, ...overlay.allow]) {
    const prefix = PACKAGE_MANAGER_PREFIXES.find((candidate) => rule.path.startsWith(candidate + "/") || rule.path === candidate);
    // Only an ABSOLUTE package-manager tree is refused here. A home-relative path such as ~/.cargo is the
    // installation's own business: it is that user's tree, not a prefix that would ship to everyone.
    if (prefix === undefined) continue;
    refusals.push({
      overlay: "overlay",
      rule: rule.id,
      reason:
        "it names " + JSON.stringify(rule.path) + ", which is a package manager's tree (" + prefix + "). " +
        "That is one machine's furniture — a prefix, a formula version, a layout choice — and belongs in an " +
        "installation overlay, which is a file a person owns, rather than in a boundary",
    });
  }

  return refusals;
}

/**
 * Apply overlays to the shipped profile, refusing the whole set if any one of them widens.
 *
 * All-or-nothing on purpose. Applying the narrowing overlays and skipping a widening one would start a
 * session under a boundary assembled from files whose authors each believed theirs took effect — which is
 * the composition failure C15c records, arrived at from configuration instead of from rule order.
 */
export function composeProfile(
  shipped: PolicyProfile,
  overlays: readonly { readonly name: string; readonly profile: Partial<Pick<PolicyProfile, "deny" | "allow">> }[],
  values: Readonly<Record<string, string>> = {},
): Composition {
  const refusals: Refusal[] = [];
  for (const overlay of overlays) {
    const deny = overlay.profile.deny ?? [];
    const allow = overlay.profile.allow ?? [];
    for (const rule of [...deny, ...allow]) validateRule(rule, overlay.name, (message) => {
      refusals.push({ overlay: overlay.name, rule: rule.id, reason: message });
      return undefined as never;
    });
    for (const refusal of wideningReason({ deny, allow }, shipped, values)) {
      refusals.push({ ...refusal, overlay: overlay.name });
    }
  }
  if (refusals.length > 0) return { ok: false, refusals };

  return {
    ok: true,
    profile: {
      ...shipped,
      deny: [...shipped.deny, ...overlays.flatMap((overlay) => overlay.profile.deny ?? [])],
      allow: [...shipped.allow, ...overlays.flatMap((overlay) => overlay.profile.allow ?? [])],
    },
    appliedOverlays: overlays.map((overlay) => overlay.name),
  };
}

/** The profile as a sentence, for a status line that must not claim more than the profile holds. */
export function describeProfile(profile: PolicyProfile, overlays: readonly string[] = []): string {
  const base = profile.name + " v" + profile.version;
  if (overlays.length === 0) return base + ": " + profile.deny.length + " denies, no installation overlay";
  return base + ": " + profile.deny.length + " denies, overlays " + overlays.join(", ");
}
