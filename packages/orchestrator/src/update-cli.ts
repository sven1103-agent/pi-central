/**
 * `pi-central update` — the single update route for an installer-created copy (ADR-0031).
 *
 * The sequence is deliberately the same shape as the desktop shell's update path:
 *
 *   1. Read the signed manifest and verify its signature with the key embedded in this build.
 *   2. Decide whether the manifest's version is newer; never downgrade.
 *   3. Download the archive and verify SHA-256 from the signed manifest.
 *   4. Extract and verify the new version into `versions/<version>/` while the old orchestrator is
 *      still running, so a network or checksum failure costs the reader nothing.
 *   5. Confirm, stop the recorded orchestrator, switch `current` atomically, and start the new copy.
 *
 * The previous version directory is kept, which is what makes rollback possible without a release
 * server or delta format: point `current` back at it.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { spawn } from "node:child_process";
import {
  RELEASE_MANIFEST_URL,
  assessReleaseUpdate,
  parseManifest,
  targetKey,
  verifyArtifactDigest,
  verifyManifestSignature,
  type ReleaseArtifact,
  type ReleaseManifest,
} from "./update-manifest.ts";
import { RELEASE_PUBLIC_KEY_PEM } from "./release-key.ts";
import { detectVersionedInstall, versionedPaths } from "./install-tree.ts";
import { readTarGz } from "./release-archive.ts";
import {
  livenessOf,
  probeProcess,
  removeServerRecord,
  type ServerRecord,
} from "./server-record.ts";
import { findOwnPackage } from "./package-meta.ts";
import { readOpenSessions } from "./open-sessions.ts";

const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_ARTIFACT_BYTES = 512 * 1024 * 1024;

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  statusText: string;
  headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
  url?: string;
}
export type FetchLike = (
  input: string,
  init?: { redirect?: "follow" | "manual" | "error"; signal?: AbortSignal },
) => Promise<FetchResponseLike>;

async function fetchBytes(
  url: string,
  fetchImpl: FetchLike,
  maxBytes: number,
  timeoutMs: number,
): Promise<{ ok: true; bytes: Buffer } | { ok: false; reason: string }> {
  let response: FetchResponseLike;
  try {
    response = await fetchImpl(url, { redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    return { ok: false, reason: `could not fetch ${url}: ${(error as Error).message}` };
  }
  if (!response.ok) {
    return { ok: false, reason: `could not fetch ${url}: HTTP ${response.status} ${response.statusText}` };
  }
  const lengthHeader = response.headers.get("content-length");
  if (lengthHeader !== null) {
    const length = Number(lengthHeader);
    if (Number.isFinite(length) && length > maxBytes) {
      return { ok: false, reason: `${url} is ${length} bytes, above the ${maxBytes} byte limit` };
    }
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > maxBytes) {
    return { ok: false, reason: `${url} is ${bytes.length} bytes, above the ${maxBytes} byte limit` };
  }
  return { ok: true, bytes };
}

export interface VerifiedManifest {
  manifest: ReleaseManifest;
  raw: Buffer;
}

export async function fetchVerifiedManifest(options: {
  manifestUrl: string;
  fetchImpl: FetchLike;
  publicKeyPem?: string;
}): Promise<{ ok: true; value: VerifiedManifest } | { ok: false; reason: string }> {
  const manifest = await fetchBytes(options.manifestUrl, options.fetchImpl, MAX_MANIFEST_BYTES, 30_000);
  if (!manifest.ok) return manifest;
  const signature = await fetchBytes(`${options.manifestUrl}.sig`, options.fetchImpl, 16 * 1024, 30_000);
  if (!signature.ok) return signature;
  if (!verifyManifestSignature(manifest.bytes, signature.bytes, options.publicKeyPem ?? RELEASE_PUBLIC_KEY_PEM)) {
    return { ok: false, reason: `the manifest signature from ${options.manifestUrl} did not verify` };
  }
  const parsed = parseManifest(manifest.bytes);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  return { ok: true, value: { manifest: parsed.manifest, raw: manifest.bytes } };
}

export async function downloadVerifiedArtifact(
  artifact: ReleaseArtifact,
  fetchImpl: FetchLike,
): Promise<{ ok: true; bytes: Buffer } | { ok: false; reason: string }> {
  const downloaded = await fetchBytes(artifact.url, fetchImpl, MAX_ARTIFACT_BYTES, 5 * 60_000);
  if (!downloaded.ok) return downloaded;
  if (downloaded.bytes.length !== artifact.size) {
    return {
      ok: false,
      reason: `${artifact.file} is ${downloaded.bytes.length} bytes, but the signed manifest says ${artifact.size}`,
    };
  }
  if (!verifyArtifactDigest(downloaded.bytes, artifact.sha256)) {
    return { ok: false, reason: `${artifact.file} does not match the SHA-256 in the signed manifest` };
  }
  return { ok: true, bytes: downloaded.bytes };
}

export type StageResult =
  | { ok: true; versionDir: string; version: string }
  | { ok: false; reason: string };

/**
 * Extract a verified archive into `versions/<version>/`.
 *
 * Extraction happens into a sibling temporary directory first; the rename is what makes a failed
 * extraction leave no half-installed version behind.
 */
export function stageArchive(input: {
  archiveBytes: Uint8Array;
  version: string;
  dataRoot: string;
  platform?: NodeJS.Platform | string;
  arch?: string;
}): StageResult {
  const paths = versionedPaths(input.dataRoot);
  const versionDir = paths.versionDir(input.version);
  const staging = join(paths.versionsDir, `.staging-${input.version}-${process.pid}-${Math.random().toString(16).slice(2)}`);
  try {
    mkdirSync(paths.versionsDir, { recursive: true });
    mkdirSync(staging, { recursive: true });
    const entries = readTarGz(input.archiveBytes);
    const prefix = "pi-central/";
    for (const entry of entries) {
      if (!entry.path.startsWith(prefix)) {
        throw new Error(`archive entry ${entry.path} is not under ${prefix}`);
      }
      const relative = entry.path.slice(prefix.length);
      const target = resolve(staging, relative);
      if (target !== staging && !target.startsWith(`${staging}/`)) {
        throw new Error(`archive entry ${entry.path} escapes the staging directory`);
      }
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, entry.data);
      if (entry.mode !== undefined && entry.mode !== 0) chmodSync(target, entry.mode);
    }
    const packageJsonPath = join(staging, "package.json");
    if (!existsSync(packageJsonPath)) throw new Error("archive has no package.json");
    const parsed = JSON.parse(readFileSync(packageJsonPath, "utf8")) as { name?: unknown; version?: unknown };
    if (parsed.name !== "pi-central") throw new Error(`archive package.json names ${JSON.stringify(parsed.name)}`);
    if (parsed.version !== input.version) {
      throw new Error(`archive is version ${JSON.stringify(parsed.version)}, expected ${input.version}`);
    }
    for (const required of ["bin/pi-central.js", "dist/ui/index.html", "runtime/bin/node"]) {
      if (!existsSync(join(staging, required))) throw new Error(`archive is missing ${required}`);
    }
    const node = join(staging, "runtime", "bin", "node");
    const bin = join(staging, "bin", "pi-central.js");
    chmodSync(node, 0o755);
    chmodSync(bin, 0o755);

    // Refuse to replace the version `current` already points at; that would be replacing a live copy.
    let currentTarget: string | undefined;
    try {
      currentTarget = readlinkSync(paths.currentLink);
    } catch {
      currentTarget = undefined;
    }
    if (currentTarget !== undefined && resolve(paths.dataRoot, currentTarget) === resolve(versionDir)) {
      throw new Error(`${input.version} is already the version current points at`);
    }
    if (existsSync(versionDir)) rmSync(versionDir, { recursive: true, force: true });
    renameSync(staging, versionDir);
    return { ok: true, versionDir, version: input.version };
  } catch (error) {
    try {
      rmSync(staging, { recursive: true, force: true });
    } catch {
      // best effort
    }
    return { ok: false, reason: (error as Error).message };
  }
}

/** Point `current` at `versions/<version>` atomically. */
export function switchCurrent(dataRoot: string, version: string): { ok: true; previous: string | undefined } | { ok: false; reason: string } {
  const { currentLink, versionsDir } = versionedPaths(dataRoot);
  let previous: string | undefined;
  try {
    const raw = readlinkSync(currentLink);
    previous = basename(resolve(dirname(currentLink), raw));
  } catch {
    previous = undefined;
  }
  const target = join(versionsDir, version);
  if (!existsSync(target)) return { ok: false, reason: `version directory ${target} does not exist` };
  const temporary = `${currentLink}.tmp-${process.pid}`;
  try {
    rmSync(temporary, { force: true });
    mkdirSync(dirname(currentLink), { recursive: true });
    // Relative link, so the whole data directory can be moved without breaking `current`.
    symlinkSync(`versions/${version}`, temporary, "dir");
    renameSync(temporary, currentLink);
    return { ok: true, previous };
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // best effort
    }
    return { ok: false, reason: `could not switch ${currentLink}: ${(error as Error).message}` };
  }
}

export type UpdateOutcome =
  | { ok: true; action: "up-to-date"; current: string; latest: string }
  | { ok: true; action: "installed"; current: string; installed: string; versionDir: string; previous: string | undefined }
  | { ok: false; reason: string; stage: "manifest" | "version" | "download" | "stage" | "switch" };

/** Pure-ish core used by both the CLI and tests: resolve, download, verify, stage, switch. */
export async function applyReleaseUpdate(options: {
  currentVersion: string;
  dataRoot: string;
  manifestUrl: string;
  platform?: NodeJS.Platform | string;
  arch?: string;
  fetchImpl: FetchLike;
  publicKeyPem?: string;
  checkOnly?: boolean;
}): Promise<
  | UpdateOutcome
  | { ok: true; action: "available"; current: string; latest: string; artifact: ReleaseArtifact }
  | { ok: false; reason: string; stage: string }
> {
  const fetched = await fetchVerifiedManifest({
    manifestUrl: options.manifestUrl,
    fetchImpl: options.fetchImpl,
    ...(options.publicKeyPem === undefined ? {} : { publicKeyPem: options.publicKeyPem }),
  });
  if (!fetched.ok) return { ok: false, reason: fetched.reason, stage: "manifest" };
  const assessment = assessReleaseUpdate(options.currentVersion, fetched.value.manifest.version);
  if (assessment.action === "refuse") {
    if (assessment.kind === "up-to-date") {
      return { ok: true, action: "up-to-date", current: options.currentVersion, latest: fetched.value.manifest.version };
    }
    return { ok: false, reason: assessment.reason, stage: "version" };
  }
  const key = targetKey(options.platform ?? process.platform, options.arch ?? process.arch);
  const artifact = (fetched.value.manifest.artifacts as Record<string, ReleaseArtifact | undefined>)[key];
  if (artifact === undefined) {
    return { ok: false, reason: `the latest release has no artifact for ${key}`, stage: "manifest" };
  }
  if (options.checkOnly === true) {
    return {
      ok: true,
      action: "available",
      current: options.currentVersion,
      latest: fetched.value.manifest.version,
      artifact,
    };
  }
  const downloaded = await downloadVerifiedArtifact(artifact, options.fetchImpl);
  if (!downloaded.ok) return { ok: false, reason: downloaded.reason, stage: "download" };
  const staged = stageArchive({
    archiveBytes: downloaded.bytes,
    version: fetched.value.manifest.version,
    dataRoot: options.dataRoot,
    ...(options.platform === undefined ? {} : { platform: options.platform }),
    ...(options.arch === undefined ? {} : { arch: options.arch }),
  });
  if (!staged.ok) return { ok: false, reason: staged.reason, stage: "stage" };
  const switched = switchCurrent(options.dataRoot, fetched.value.manifest.version);
  if (!switched.ok) return { ok: false, reason: switched.reason, stage: "switch" };
  return {
    ok: true,
    action: "installed",
    current: options.currentVersion,
    installed: fetched.value.manifest.version,
    versionDir: staged.versionDir,
    previous: switched.previous,
  };
}

export interface UpdateCliOptions {
  check: boolean;
  yes: boolean;
  noRestart: boolean;
  manifestUrl?: string;
}

export function parseUpdateArgs(argv: readonly string[]): { ok: true; options: UpdateCliOptions } | { ok: false; reason: string } {
  const options: UpdateCliOptions = { check: false, yes: false, noRestart: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--check") options.check = true;
    else if (arg === "--yes" || arg === "-y") options.yes = true;
    else if (arg === "--no-restart") options.noRestart = true;
    else if (arg === "--manifest-url") {
      const value = argv[++i];
      if (value === undefined || value === "") return { ok: false, reason: "--manifest-url expects a URL" };
      options.manifestUrl = value;
    } else return { ok: false, reason: `unknown update option: ${String(arg)}` };
  }
  return { ok: true, options };
}

async function askConfirmation(prompt: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await readline.question(prompt)).trim().toLowerCase();
    return answer === "y" || answer === "yes";
  } finally {
    readline.close();
  }
}

async function waitForStop(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const marks = probeProcess(pid);
    if (marks.status === "absent") return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
  }
}

export interface UpdateCliDeps {
  fetchImpl?: FetchLike;
  stateRoot?: string;
  packageRoot?: string;
  currentVersion?: string;
  platform?: NodeJS.Platform | string;
  arch?: string;
  publicKeyPem?: string;
  env?: NodeJS.ProcessEnv;
  ask?: (prompt: string) => Promise<boolean>;
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  spawnServer?: (node: string, bin: string, args: string[]) => Promise<number>;
  log?: (line: string) => void;
  error?: (line: string) => void;
}

export async function runUpdateCli(argv: readonly string[], deps: UpdateCliDeps = {}): Promise<number> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const error = deps.error ?? ((line: string) => console.error(line));
  const env = deps.env ?? process.env;
  const parsed = parseUpdateArgs(argv);
  if (!parsed.ok) {
    error(`pi-central update: ${parsed.reason}`);
    return 2;
  }
  const options = parsed.options;
  const own = findOwnPackage();
  const packageRoot = deps.packageRoot ?? own?.root;
  const currentVersion = deps.currentVersion ?? own?.version;
  if (packageRoot === undefined || currentVersion === undefined) {
    error("pi-central update: could not identify the installed package, so nothing was changed");
    return 1;
  }
  const detection = detectVersionedInstall(packageRoot);
  if (detection.kind !== "versioned") {
    error(`pi-central update: ${detection.reason}`);
    error("This installation is not managed by Pi Central's installer. Update it with the tool that installed it,");
    error("or reinstall from a signed release: https://github.com/sven1103-agent/pi-central/releases/latest/download/install.sh");
    return 1;
  }
  const manifestUrl = options.manifestUrl ?? env["PI_CENTRAL_UPDATE_MANIFEST"] ?? RELEASE_MANIFEST_URL;
  const stateRoot = deps.stateRoot ?? env["PI_CENTRAL_STATE"] ?? join(homedir(), ".config", "pi-central");
  const fetchImpl = deps.fetchImpl ?? (globalThis.fetch.bind(globalThis) as unknown as FetchLike);

  // Check/liveness before downloading the artifact, so --check never writes anything.
  const result = await applyReleaseUpdate({
    currentVersion,
    dataRoot: detection.dataRoot,
    manifestUrl,
    fetchImpl,
    checkOnly: options.check,
    ...(deps.platform === undefined ? {} : { platform: deps.platform }),
    ...(deps.arch === undefined ? {} : { arch: deps.arch }),
    ...(deps.publicKeyPem === undefined ? {} : { publicKeyPem: deps.publicKeyPem }),
  });

  if (!result.ok) {
    error(`pi-central update: ${result.reason}`);
    return 1;
  }
  if (result.action === "up-to-date") {
    log(`Pi Central ${result.current} is up to date.`);
    return 0;
  }
  if (result.action === "available") {
    log(`Pi Central ${result.current} -> ${result.latest} is available.`);
    log("Run `pi-central update` to install it.");
    return 0;
  }

  const installed = result;
  log(`Installed Pi Central ${installed.installed} (was ${installed.current}).`);
  if (installed.previous !== undefined && installed.previous !== installed.installed) {
    log(`The previous version is kept at ${join(detection.dataRoot, "versions", installed.previous)}.`);
  }

  const alive = livenessOf(stateRoot);
  if (alive.state !== "matching") {
    if (alive.state === "unknown") {
      log(`Warning: the running orchestrator could not be verified (${alive.reason}); it was not stopped.`);
      log("Restart it yourself so it loads the new version.");
    } else {
      log("Start it with: pi-central");
    }
    return 0;
  }

  const record: ServerRecord = alive.record;
  if (options.noRestart) {
    log(`The running orchestrator (pid ${record.pid}, port ${record.port}) was left running; restart it to load ${installed.installed}.`);
    return 0;
  }
  const ephemeral = record.args.some((arg, index, all) => arg === "--port" && all[index + 1] === "0");
  if (ephemeral) {
    log("The running orchestrator uses an ephemeral port (--port 0), so it was left running; restart it from the app or terminal.");
    return 0;
  }

  const open = readOpenSessions(stateRoot).sessions;
  if (open.length > 0) {
    log(`${open.length} open session${open.length === 1 ? "" : "s"} will be stopped and reopened after the restart:`);
    for (const entry of open) log(`  ${entry.sessionFile}`);
  }
  if (!options.yes) {
    const accepted = await (deps.ask ?? askConfirmation)(
      `Restart the running orchestrator (pid ${record.pid}, port ${record.port}) to load ${installed.installed}? [y/N] `,
    );
    if (!accepted) {
      if (installed.previous !== undefined) {
        const restored = switchCurrent(detection.dataRoot, installed.previous);
        if (!restored.ok) error(`pi-central update: could not restore ${installed.previous}: ${restored.reason}`);
      }
      log("Update cancelled; nothing was stopped and the previous version is selected again.");
      return 1;
    }
  }

  const kill = deps.kill ?? ((pid: number, signal: NodeJS.Signals) => process.kill(pid, signal));
  try {
    kill(record.pid, "SIGTERM");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") {
      error(`pi-central update: could not stop pid ${record.pid}: ${(err as Error).message}`);
      return 1;
    }
  }
  if (!(await waitForStop(record.pid, 12_000))) {
    error(`pi-central update: pid ${record.pid} did not stop within 12 seconds, so it was not restarted.`);
    error(`The new version is installed; stop the old process yourself and run pi-central.`);
    return 1;
  }
  removeServerRecord(stateRoot);

  const node = join(installed.versionDir, "runtime", "bin", "node");
  const bin = join(installed.versionDir, "bin", "pi-central.js");
  const spawnServer = deps.spawnServer ?? defaultSpawnServer;
  const code = await spawnServer(node, bin, record.args);
  if (code !== 0) {
    error(`pi-central update: the new version exited with code ${code}.`);
    if (installed.previous !== undefined) {
      error(`To go back: point ${join(detection.dataRoot, "current")} at versions/${installed.previous} and start pi-central.`);
    }
  }
  return code === 0 ? 0 : 1;
}

function defaultSpawnServer(node: string, bin: string, args: string[]): Promise<number> {
  return new Promise((resolveSpawn) => {
    const child = spawn(node, [bin, ...args], { stdio: "inherit", env: process.env });
    child.on("error", (err) => {
      console.error(`pi-central update: could not start the new orchestrator: ${err.message}`);
      resolveSpawn(1);
    });
    child.on("exit", (code, signal) => {
      if (signal !== null) resolveSpawn(1);
      else resolveSpawn(code ?? 1);
    });
  });
}

/** Human-readable help for the update subcommand. */
export function updateHelp(): string {
  return [
    "Usage: pi-central update [options]",
    "",
    "Options:",
    "  --check                 Ask the signed release manifest whether a newer version exists",
    "  --yes, -y               Restart a running orchestrator without prompting",
    "  --no-restart            Install the new version but leave a running orchestrator alone",
    "  --manifest-url <url>    Use a different manifest URL (also PI_CENTRAL_UPDATE_MANIFEST)",
    "",
    "Only an installer-created copy can update itself. npm, Homebrew, and linked checkouts",
    "are refused with the command that manages them instead.",
  ].join("\n");
}
