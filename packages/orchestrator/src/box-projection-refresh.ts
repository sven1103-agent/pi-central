/**
 * Refresh the provider projection the profile points at, without touching the profile.
 *
 * ## The defect this exists for
 *
 * `planProfile()` writes `models.json` and `auth.json` with an `[[storage.files]] … sync = true` row, and
 * the pack's own comment says sync means *"brought up to date with the host on each run after it"*. It
 * does — from Pi Central's copy. That copy was written ONCE, at generation, and regeneration is refused
 * for an existing profile by design (ADR-0021), so after adding a provider the boxed sessions kept
 * yesterday's answer with no path to fix it. The row said `sync`; nothing synced.
 *
 * ## What is refreshed, and what is deliberately not
 *
 * Only the two files under the installation's state root. `profile.toml` and `policy.dw` are the
 * operator's and are never written here — that boundary is the whole point: refreshing THIS changes
 * which models a box can see, never what it can reach. A route's activation, the deny lists and the
 * pinned model stay exactly as the operator approved them.
 *
 * ## Why the refresh reads the FILE environment rather than the current one
 *
 * `auth.json` holds an entry per provider whose credential variable is available, because a stand-in on
 * an unrouted provider wins pi's fallback pick and dies at the gateway with a 403 that names no host
 * (measured, C23). That decision is environment-dependent, so a naive refresh would make one profile mean
 * different things depending on which terminal started the server. It is therefore taken from the
 * environment the operator had when the profile was created — recorded beside the projection at creation
 * — so a refresh can only pick up what changed on disk. A route that lost its variable is REPORTED, not
 * removed: silently shrinking what a box can reach is not a refresh, it is a change of governance.
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectProviders, secretEnvFor, type ProjectionInput, type ProviderProjection } from "./box-agent-projection.ts";
import { previewableModels } from "./box-profile-generate.ts";

/** The environment facts a profile was generated under, recorded so a refresh is not re-decided by a new shell. */
export interface ProjectionRecord {
  /** The provider whose credential variable was set when the profile was created. */
  readonly credentialProviders: readonly string[];
  /** The scheme the profile's routes use, so a refreshed auth.json agrees with the profile. */
  readonly secretScheme: string;
  /** When the projection was last written, ISO-8601. `undefined` for a profile created before records existed. */
  readonly refreshedAt?: string;
}

export interface ProjectionRefresh {
  /** True when the two files' content changed. False covers "already current" and "nothing to write". */
  readonly changed: boolean;
  /** Providers the box can now see, so a caller can report what changed without re-reading the files. */
  readonly providers: ProviderProjection["providers"];
  /**
   * Providers the projection now carries that the PROFILE has no route for.
   *
   * Reported rather than fixed: adding an `[egress]` table would be Pi Central editing governance. This is
   * the sentence that tells an operator to open their profile, and it is the honest shape of "in sync".
   */
  readonly unrouted: readonly string[];
  /**
   * Providers the profile has a route for whose credential variable is not set right now.
   *
   * Distinct from `unrouted` because the remedy differs: this one is about the server's environment, not
   * the profile.
   */
  readonly missingCredentials: readonly string[];
  /** Why a refresh could not run, when it did not. Absent on success. */
  readonly problem?: string;
}

/** Where the projection files live for a profile. Outside `~/.strands/box` — Box refuses a source there. */
export function projectionDirFor(stateRoot: string, name: string): string {
  return join(stateRoot, "box", name);
}

/** The record that keeps a refresh from being re-decided by a different shell. */
function recordFileFor(dir: string): string {
  return join(dir, "projection.json");
}

export function readProjectionRecord(stateRoot: string, name: string): ProjectionRecord | undefined {
  try {
    const raw: unknown = JSON.parse(readFileSync(recordFileFor(projectionDirFor(stateRoot, name)), "utf8"));
    if (typeof raw !== "object" || raw === null) return undefined;
    const record = raw as Partial<ProjectionRecord>;
    if (!Array.isArray(record.credentialProviders) || typeof record.secretScheme !== "string") return undefined;
    return {
      credentialProviders: record.credentialProviders.filter((entry): entry is string => typeof entry === "string"),
      secretScheme: record.secretScheme,
      ...(typeof record.refreshedAt === "string" ? { refreshedAt: record.refreshedAt } : {}),
    };
  } catch {
    // An unreadable record is "not reported", never "no providers": the caller falls back to the current
    // environment and says so, rather than writing an auth.json with fewer providers than the profile routes.
    return undefined;
  }
}

/** Write the record beside the projection, atomically, so a crash cannot leave half of it. */
function writeRecord(dir: string, record: ProjectionRecord): void {
  writeAtomically(recordFileFor(dir), JSON.stringify(record, null, 2) + "\n");
}

/**
 * Write a file so a reader sees either the old content or the new one, never a partial write.
 *
 * A session launch reads these files (Box copies them into the box), so a plain `writeFileSync` would let
 * a launch between truncate and write copy an empty `auth.json` into a box — which reads as "no providers"
 * and looks like a projection bug rather than a race.
 */
function writeAtomically(path: string, content: string): void {
  const temporary = path + "." + process.pid + ".tmp";
  const fd = openSync(temporary, "w", 0o600);
  try {
    writeFileSync(fd, content);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(temporary, path);
  } catch (error) {
    try { unlinkSync(temporary); } catch { /* best effort */ }
    throw error;
  }
}

export interface RefreshInput {
  readonly stateRoot: string;
  readonly name: string;
  /** The pi agent directory to read — `~/.pi/agent` unless `PI_CODING_AGENT_DIR` says otherwise. */
  readonly agentDir: string;
  /** The environment to fall back on when no record exists. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The providers the OPERATOR's profile routes, so the report can name what has no route. */
  readonly routedProviders: readonly string[];
  /** Injected for a test that must not depend on the clock. */
  readonly now?: () => Date;
}

/**
 * Bring the projection's two files up to date with the host's Pi settings.
 *
 * Returns a report rather than throwing for the ordinary "cannot" cases, because a refresh that fails must
 * not stop Pi Central from starting: the profile still resolves and the previous projection is still usable.
 */
export function refreshProjection(input: RefreshInput): ProjectionRefresh {
  const dir = projectionDirFor(input.stateRoot, input.name);
  const record = readProjectionRecord(input.stateRoot, input.name);
  const routed = new Set(input.routedProviders);
  const missingCredentials = input.routedProviders.filter((provider) => {
    const value = input.env[secretEnvFor(provider)];
    return value === undefined || value === "";
  });
  const reportedMissing = (providers: ProviderProjection["providers"]): string[] =>
    providers.filter((provider) => missingCredentials.includes(provider.name)).map((provider) => provider.name);

  /*
   * The environment the projection is decided by.
   *
   * A record exists → use the providers it captured, so this refresh can ONLY pick up what changed on
   * disk. No record (a profile made before records existed, or a hand-written one) → use the current
   * environment, which is the best available answer, and record it so the next refresh is stable.
   */
  const captured = record?.credentialProviders;
  const projectionInput: ProjectionInput = {
    agentDir: input.agentDir,
    // Only the variable NAMES matter to the projection; its values are never read or written.
    ...(captured === undefined
      ? { env: input.env }
      : {
          env: Object.fromEntries(
            captured.map((provider) => [secretEnvFor(provider), input.env[secretEnvFor(provider)] ?? "captured"]),
          ),
        }),
  };

  let projection: ProviderProjection;
  try {
    projection = projectProviders(projectionInput);
  } catch (error) {
    return { changed: false, providers: [], unrouted: [], missingCredentials, problem: (error as Error).message };
  }
  if (projection.providers.length === 0) {
    return {
      changed: false, providers: [], unrouted: [], missingCredentials,
      problem: "no provider was found in " + input.agentDir + ", so the projection was left as it was",
    };
  }

  // The same reduction the generator applies (custom headers dropped, a credential-bearing URL refused).
  // Reused rather than re-implemented: a refresh that undid it would undo the property the first write made.
  /*
   * A projection Pi Central never wrote is not one it refreshes.
   *
   * `existsSync` on the directory, not on the two files: a hand-written profile has neither, and creating
   * them would mean inventing a projection for a profile that may route providers this module knows
   * nothing about.
   */
  if (!existsSync(dir)) {
    return {
      changed: false, providers: projection.providers, unrouted: [], missingCredentials,
      problem: "no projection was generated for this profile, so nothing was refreshed",
    };
  }

  const models = previewableModels(projection.models);
  const auth = projection.auth;
  const modelsPath = join(dir, "models.json");
  const authPath = join(dir, "auth.json");
  const current = { models: readOrUndefined(modelsPath), auth: readOrUndefined(authPath) };
  const changed = current.models !== models || current.auth !== auth;

  if (changed) {
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeAtomically(modelsPath, models);
      writeAtomically(authPath, auth);
    } catch (error) {
      return { changed: false, providers: projection.providers, unrouted: [], missingCredentials, problem: (error as Error).message };
    }
  }

  const refreshedAt = (input.now?.() ?? new Date()).toISOString();
  try {
    writeRecord(dir, {
      credentialProviders: projection.providers.map((provider) => provider.name),
      secretScheme: record?.secretScheme ?? "env",
      refreshedAt,
    });
  } catch {
    // The files are what matter; a record that could not be written only makes the NEXT refresh fall back
    // to the current environment, which is the behaviour that shipped before records existed.
  }

  return {
    changed,
    providers: projection.providers,
    unrouted: projection.providers.filter((provider) => !routed.has(provider.name)).map((provider) => provider.name),
    missingCredentials: reportedMissing(projection.providers),
  };
}

function readOrUndefined(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}
