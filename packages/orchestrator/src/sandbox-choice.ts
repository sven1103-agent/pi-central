import { randomUUID } from "node:crypto";
import { accessSync, constants, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, normalize } from "node:path";
import type { SandboxChoice } from "@pi-central/protocol";

export function isNamedBoxProfile(name: unknown): name is string {
  return typeof name === "string" && /^[a-z0-9_][a-z0-9_.-]{0,63}$/i.test(name) && !/\.toml$/i.test(name);
}

export function sameSandboxChoice(a: SandboxChoice, b: SandboxChoice): boolean {
  return a.kind === "safehouse" ? b.kind === "safehouse" : b.kind === "box" && a.profile === b.profile && a.boxHome === b.boxHome;
}

export function readSandboxChoice(stateRoot: string): SandboxChoice | undefined {
  const path = join(stateRoot, "sandbox.json");
  try {
    const data = JSON.parse(readFileSync(path, "utf8")) as Partial<SandboxChoice> | null;
    if (data?.kind === "safehouse") return { kind: "safehouse" };
    if (data?.kind === "box" && isNamedBoxProfile(data.profile) &&
        (data.boxHome === undefined || (typeof data.boxHome === "string" && isAbsolute(data.boxHome) && !data.boxHome.includes("\0")))) {
      return { kind: "box", profile: data.profile, ...(data.boxHome === undefined ? {} : { boxHome: data.boxHome }) };
    }
    throw new Error("expected Safehouse or a named Box profile");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`Could not read the saved sandbox choice at ${path}: ${(error as Error).message}`);
  }
}

/** Persist only the backend and profile name, never Box policy, credentials, or binaries. */
export function saveSandboxChoice(stateRoot: string, choice: SandboxChoice): void {
  if (choice.kind === "box" && !isNamedBoxProfile(choice.profile)) throw new Error("Expected a named Box profile.");
  const path = join(stateRoot, "sandbox.json");
  const temporary = `${path}.${randomUUID()}.tmp`;
  mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
  try {
    writeFileSync(temporary, JSON.stringify(choice) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(temporary, path);
  } finally {
    try { unlinkSync(temporary); } catch { /* already published, or creation failed */ }
  }
}

/** A prior installation keeps its current default until the operator asks to change it. */
export function freshSandboxInstallation(stateRoot: string): boolean {
  try {
    return readdirSync(stateRoot).every((entry) => entry === ".DS_Store");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

export function boxSearchPath(env: NodeJS.ProcessEnv): string | undefined {
  if (env.PATH === undefined) return undefined;
  // npm workspace bins can select a Pi whose hoisted dependencies Box cannot read.
  return env.PATH.split(delimiter).filter((entry) => {
    if (!isAbsolute(entry)) return false;
    const path = normalize(entry);
    const npmBin = basename(path) === ".bin" && basename(dirname(path)) === "node_modules";
    return !npmBin || env.npm_lifecycle_event === undefined;
  }).join(delimiter) || "/usr/bin:/bin";
}

export function hasHostExecutable(binary: string, path: string | undefined): boolean {
  const candidates = isAbsolute(binary) ? [binary] : (path ?? "/usr/bin:/bin").split(delimiter)
    .filter(isAbsolute).map((dir) => join(dir, binary));
  return candidates.some((candidate) => {
    try {
      accessSync(candidate, constants.X_OK);
      return statSync(candidate).isFile();
    } catch { return false; }
  });
}
