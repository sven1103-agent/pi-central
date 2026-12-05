import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import type { BoxProfileValidation } from "@pi-central/protocol";
import { exitReason } from "./child-output.ts";
import { assertBoxProfileName, type SandboxInstallation } from "./config.ts";
import { boxSearchPath } from "./sandbox-choice.ts";

type BoxInstallation = Extract<SandboxInstallation, { kind: "box" }>;

export interface BoxSidecarRouting {
  token: string;
  devPort: number;
}

/** Box itself resolves env:// and plugins on the host; its profile decides what the workload gets. */
export function boxHostEnv(sidecar?: BoxSidecarRouting, source: NodeJS.ProcessEnv = process.env, boxHome?: string): Record<string, string> {
  const env: Record<string, string> = Object.fromEntries(
    Object.entries(source).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  const path = boxSearchPath(source);
  if (path !== undefined) env.PATH = path;
  const home = boxHome ?? env.BOX_HOME;
  if (home !== undefined) env.BOX_HOME = resolve(home);
  // Do not pick up another session's browser endpoint from the parent environment.
  delete env.PI_CENTRAL_SIDECAR_TOKEN;
  delete env.PI_CENTRAL_DEV_PORT;
  if (sidecar !== undefined) {
    env.PI_CENTRAL_SIDECAR_TOKEN = sidecar.token;
    env.PI_CENTRAL_DEV_PORT = String(sidecar.devPort);
  }
  return env;
}

export function validateNamedBoxProfile(box: BoxInstallation, cwd: string): BoxProfileValidation {
  assertBoxProfileName(box.profile);
  // Keep preflight before any session or sidecar is registered, without yielding to a competing
  // resume of the same transcript. Box resolves a profile here; it does not start a workload.
  const result = spawnSync(box.binary, ["profile", "show", box.profile], {
    cwd,
    env: boxHostEnv(undefined, process.env, box.boxHome),
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 5_000,
    killSignal: "SIGKILL",
    maxBuffer: 256 * 1024,
  });
  if (result.error) {
    return { status: "refused", message: `Could not validate Box profile ${box.profile} in ${cwd}: ${result.error.message}` };
  }
  if (result.status !== 0) {
    const stderr = result.stderr.trimEnd();
    const message = stderr.length > 16_384 ? `${stderr.slice(0, 16_384)}\n…` : stderr;
    return { status: "refused", message: message || exitReason(result.status, result.signal, "box profile show") };
  }
  // The resolved report can print profile-supplied environment values. Never put it on the wire.
  return { status: "accepted", message: "Box accepted this profile for the working directory." };
}
