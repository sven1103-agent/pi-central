import { spawn, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import type { BoxProfileValidation } from "@pi-central/protocol";
import { exitReason } from "./child-output.ts";
import { assertBoxProfileName, type SandboxInstallation } from "./config.ts";
import { boxSearchPath } from "./sandbox-choice.ts";

type BoxInstallation = Extract<SandboxInstallation, { kind: "box" }>;

/** Box itself resolves env:// and plugins on the host; its profile decides what the workload gets. */
export function boxHostEnv(source: NodeJS.ProcessEnv = process.env, boxHome?: string): Record<string, string> {
  const env: Record<string, string> = Object.fromEntries(
    Object.entries(source).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  const path = boxSearchPath(source);
  if (path !== undefined) env.PATH = path;
  const home = boxHome ?? env.BOX_HOME;
  if (home !== undefined) env.BOX_HOME = resolve(home);
  // Do not hand a workload an endpoint variable this process happens to inherit: what the box exposes is the
  // profile's decision, not this environment's.
  delete env.PI_CENTRAL_SIDECAR_TOKEN;
  delete env.PI_CENTRAL_DEV_PORT;
  return env;
}

/**
 * Validate the profile, asynchronously.
 *
 * `spawnSync` here blocked the whole orchestrator: twelve restored boxed sessions each ran
 * `box profile show` (about 0.85 s apiece), so the event loop was frozen for ~10 s after the URL was
 * announced — a client that connected in that window got no snapshot, and the launcher's own ten-second
 * deadline was met only because the announcement had been moved before the restore.
 *
 * A plain `spawn` of a fixed binary, like every other child in this package: the invariant test forbids an
 * `exec`-family call, and nothing here needs a shell. The checks are unchanged; only the waiting is.
 */
export async function validateNamedBoxProfile(
  box: BoxInstallation,
  cwd: string,
): Promise<BoxProfileValidation> {
  assertBoxProfileName(box.profile);
  return await new Promise<BoxProfileValidation>((resolve) => {
    let stderr = "";
    let settled = false;
    const finish = (verdict: BoxProfileValidation): void => {
      if (settled) return;
      settled = true;
      resolve(verdict);
    };
    const child = spawn(box.binary, ["profile", "show", box.profile], {
      cwd,
      env: boxHostEnv(process.env, box.boxHome),
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      if (stderr.length < 16_384) stderr += chunk;
    });
    // The report can print profile-supplied environment values. Read and drop it.
    child.stdout?.resume();
    const kill = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ status: "refused", message: exitReason(null, "SIGKILL", "box profile show") });
    }, 5_000);
    child.on("error", (error: Error) => {
      clearTimeout(kill);
      finish({
        status: "refused",
        message: `Could not validate Box profile ${box.profile} in ${cwd}: ${error.message}`,
      });
    });
    child.on("exit", (code, signal) => {
      clearTimeout(kill);
      const message = stderr.trimEnd();
      if (code !== 0) {
        finish({
          status: "refused",
          message: message === "" ? exitReason(code, signal, "box profile show") : message,
        });
        return;
      }
      finish({ status: "accepted", message: "Box accepted this profile for the working directory." });
    });
  });
}
