/**
 * Where pi's own directory is inside a Box's storage, read from the operator's profile.
 *
 * ## The defect this exists for
 *
 * Pi Central looked for session transcripts at `…/storage/<profile>/default/agent/agent/sessions`. That is
 * the @box/pi pack's default: its `[env]` sets `PI_CODING_AGENT_DIR = "${{ storage.agent }}"`. A profile may
 * redirect that variable — the reference profile does, to `${{ storage.pi }}` — and then pi writes and reads
 * `…/default/agent/pi/sessions`, while Pi Central keeps looking in the pack's directory. The stores differed
 * silently; the visible symptom was every stop-and-delete reporting "the session store does not exist:
 * …/default/agent/agent/sessions", because the directory Pi Central named had never been created.
 *
 * ## What it reads
 *
 * One key in one table of the profile text: `[agent.env] PI_CODING_AGENT_DIR`. The value is either a storage
 * placeholder (`${{ storage.<name> }}`, resolved under `<boxHome>/storage/<profile>/default/agent/<name>`) or
 * an absolute path. Absent or unreadable means the pack default, `agent`. A text scan rather than a TOML
 * parse, for the same reason `box-profile-routes.ts` scans: the question is one key, Box's dialect has keys
 * this repository does not model, and an unreadable file must fall back to the documented default rather
 * than guess.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const STORAGE = /^\$\{\{\s*storage\.([A-Za-z0-9_-]+)\s*\}\}$/;

/** The raw value of `[agent.env] PI_CODING_AGENT_DIR`, or undefined when the profile does not set it. */
export function piAgentDirFrom(toml: string): string | undefined {
  let inAgentEnv = false;
  for (const raw of toml.split("\n")) {
    const line = raw.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      inAgentEnv = /^\[\s*agent\s*\.\s*env\s*\]$/.test(line);
      continue;
    }
    if (!inAgentEnv) continue;
    const assignment = /^PI_CODING_AGENT_DIR\s*=\s*"([^"]*)"\s*(?:#.*)?$/.exec(line);
    if (assignment !== null) return assignment[1];
  }
  return undefined;
}

/** The raw value from the profile file on disk, or undefined when it cannot be read. */
export function readPiAgentDir(profileFile: string): string | undefined {
  try {
    return piAgentDirFrom(readFileSync(profileFile, "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * Where sessions live for a Box profile: `<agent dir>/sessions`, with the agent dir resolved from the
 * profile's `PI_CODING_AGENT_DIR` — a storage placeholder, an absolute path, or the pack's `agent` default.
 */
export function boxSessionsRoot(input: {
  readonly boxHome: string;
  readonly profile: string;
  readonly profileFile: string;
}): string {
  const storageRoot = resolve(input.boxHome, "storage", input.profile, "default", "agent");
  const value = readPiAgentDir(input.profileFile);
  if (value === undefined) return join(storageRoot, "agent", "sessions");
  const storage = STORAGE.exec(value);
  if (storage !== null) return join(storageRoot, storage[1] ?? "agent", "sessions");
  if (value.startsWith("/")) return join(resolve(value), "sessions");
  return join(storageRoot, "agent", "sessions");
}
