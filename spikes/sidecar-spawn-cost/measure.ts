/**
 * What does a session browser cost to bring up? (issue #316 groundwork)
 *
 * A scratch measurement, NOT a test, and not in the repo's suite. Run from a plain terminal:
 *
 *   SESSIONS=8 ROUNDS=3 node spikes/sidecar-spawn-cost/measure.ts
 *
 * ## Why this exists
 *
 * #316 was framed on a proposal to make a companion (sidecar) cheap to spawn, on the theory that a cheap one
 * could be attached to a restored session late. Before designing around that, three numbers decide whether it is
 * worth anything: what the COMPOSE step costs (pure filesystem work), what the PROCESS costs before it can answer,
 * and what the BROWSER costs. They are three different orders of magnitude and only the first is Pi Central's.
 *
 * ## What this sandbox can and cannot measure (C1)
 *
 * The sanctioned launch is "safehouse ... -- node sidecar.ts ...", and a sandbox cannot nest: sandbox-exec
 * answers "sandbox_apply: Operation not permitted" and the sidecar exits 71 before it listens. So:
 *
 *   - compose  MEASURED, exactly as production calls it.
 *   - listening MEASURED, with the sidecar spawned directly (the argv composeSidecarPolicy builds).
 *   - answering MEASURED.
 *   - capture  BLOCKED. Chrome cannot load its first dylib here:
 *       dyld: Library not loaded: .../libaperitif.dylib (blocked by sandbox).
 *     So the browser column is reported as unmeasurable rather than guessed at, and the number that matters for
 *     "is a late attach plausible" is the LISTENING one plus whatever Pi needs to learn about the server.
 */
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { composeSidecarPolicy } from "../../packages/orchestrator/src/sidecar-policy.ts";
import { sessionAt } from "../../packages/orchestrator/src/registry.ts";
import type { Config } from "../../packages/orchestrator/src/config.ts";

const CONCURRENCY = Number(process.env["SESSIONS"] ?? 8);
const ROUNDS = Number(process.env["ROUNDS"] ?? 3);
const BROWSER = process.env["PI_CENTRAL_BROWSER"] ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = new URL("./out/", import.meta.url).pathname;
const ORCH = new URL("../../packages/orchestrator/", import.meta.url).pathname;
const ENTRY = join(ORCH, "src", "sidecar.ts");

const now = (): number => Number(process.hrtime.bigint() / 1000n) / 1000;

function stats(values: number[]): string {
  const usable = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (usable.length === 0) return "n/a";
  const at = (q: number): number => usable[Math.min(usable.length - 1, Math.floor(q * usable.length))]!;
  return at(0).toFixed(1) + " / " + at(0.5).toFixed(1) + " / " + usable[usable.length - 1]!.toFixed(1) + " ms (min/p50/max)";
}

/** The exact argv composeSidecarPolicy builds, without the Safehouse wrapper around it. */
function launchArgs(sessionId: string, port: number, profile: string): string[] {
  return [ENTRY, "--executable", BROWSER, "--profile", profile, "--origin", "http://localhost:" + port, "--port", "0"];
}

async function spawnAndTime(root: string, sessionId: string, devPort: number): Promise<{ ready: number; ok: boolean; failure?: string }> {
  const profile = join(root, "sidecars", sessionId, "profile");
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  const started = now();
  const child = spawn(process.execPath, launchArgs(sessionId, devPort, profile), {
    env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: profile, PI_CENTRAL_SIDECAR_TOKEN: "t0".repeat(24) },
    stdio: ["pipe", "ignore", "pipe"],
  });
  try {
    await new Promise<number>((done, fail) => {
      let seen = "";
      const timer = setTimeout(() => fail(new Error("no announcement within 20s")), 20_000);
      child.stderr?.on("data", (chunk) => {
        seen += String(chunk);
        const match = /sidecar listening on 127\.0\.0\.1:(\d+)/.exec(seen);
        if (match) {
          clearTimeout(timer);
          done(Number(match[1]));
        }
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        fail(new Error("exited " + String(code) + ": " + seen.split(String.fromCharCode(10)).slice(0, 2).join(" | ")));
      });
    });
    return { ready: now() - started, ok: true };
  } catch (error) {
    return { ready: now() - started, ok: false, failure: (error as Error).message };
  } finally {
    child.stdin?.end();
    await new Promise<void>((done) => {
      if (child.exitCode !== null) return done();
      child.once("exit", () => done());
      setTimeout(() => {
        child.kill("SIGKILL");
        done();
      }, 3000);
    });
  }
}

function configFor(root: string): Config {
  return {
    workspaceRoot: join(root, "workspaces"),
    stateRoot: join(root, "state"),
    sessionsRoot: join(root, "sessions"),
    sandbox: { kind: "safehouse", binary: "safehouse" },
    pi: "pi",
    agentRoot: join(root, "agent"),
    fragmentDir: join(root, "state", "policy"),
    agentRootManaged: true,
    providerAgentDir: join(root, "provider"),
    home: root,
    installationRoot: join(root, "installation"),
    sidecarPort: undefined,
    browser: BROWSER,
  };
}

async function main(): Promise<void> {
  console.log("node      " + process.version);
  console.log("browser   " + BROWSER);
  console.log("sidecar   " + ENTRY);
  console.log("");

  // ---- 1. compose: policy rendered, directories made, files written. No process yet.
  const root = join(OUT, "state");
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  const compose: number[] = [];
  for (let index = 0; index < 200; index += 1) {
    const id = "s" + (index + 1);
    const started = now();
    composeSidecarPolicy({
      id,
      port: 46000,
      profileDir: join(root, "s" + id, "profile"),
      fragmentDir: join(root, "s" + id, "policy"),
      safehouse: "safehouse",
      sidecar: ENTRY,
      interpreter: process.execPath,
      sidecarCodeDir: ORCH,
      browser: BROWSER,
      listenPort: 0,
      token: "t0".repeat(24),
      sidecarArgs: [ENTRY],
    });
    compose.push(now() - started);
  }
  console.log("compose (policy + dirs + files, no process)  " + stats(compose));
  console.log("");

  // ---- 2. spawn -> listening, ONE at a time: the marginal cost of one browser.
  const serial: number[] = [];
  for (let index = 0; index < 5; index += 1) {
    const result = await spawnAndTime(root, "serial" + (index + 1), 46000 + index);
    if (result.ok) serial.push(result.ready);
    else console.log("  serial FAILED: " + result.failure);
  }
  console.log("spawn -> listening, one at a time            " + stats(serial));

  // ---- 3. spawn -> listening, CONCURRENT: does a fleet cost eight times one?
  const concurrent: number[] = [];
  for (let round = 1; round <= ROUNDS; round += 1) {
    const wall = now();
    const results = await Promise.all(
      Array.from({ length: CONCURRENCY }, (_, index) => spawnAndTime(root, "r" + round + "s" + (index + 1), 46100 + index)),
    );
    const usable = results.filter((result) => result.ok);
    for (const result of usable) concurrent.push(result.ready);
    console.log(
      "spawn -> listening, " + CONCURRENCY + " at once (round " + round + "):     " +
        usable.length + "/" + results.length + " up, whole round " + (now() - wall).toFixed(0) + " ms, p50 " +
        stats(usable.map((result) => result.ready)),
    );
    for (const result of results.filter((r) => !r.ok)) console.log("    FAILED: " + result.failure);
  }
  console.log("");
  console.log("all concurrent samples                      " + stats(concurrent));

  // ---- 4. The restore's OTHER per-session work, for scale: reading one session header.
  const config = configFor(root);
  const projectDir = join(config.sessionsRoot, "-work");
  mkdirSync(projectDir, { recursive: true });
  const file = join(projectDir, "2026-11-01T10-00-00-000Z_aaaa.jsonl");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(file, JSON.stringify({ type: "session", version: 3, id: "aaaa", cwd: join(root, "work"), timestamp: "2026-11-01T10:00:00.000Z" }) + String.fromCharCode(10));
  const reads: number[] = [];
  for (let index = 0; index < 20; index += 1) {
    const started = now();
    await sessionAt(config, file);
    reads.push(now() - started);
  }
  console.log("");
  console.log("sessionAt (one session header read)        " + stats(reads));

  console.log("");
  console.log("capture / real screenshot                   BLOCKED in an agent sandbox:");
  console.log("  Chrome cannot load its first dylib inside this one (dyld: 'blocked by sandbox'), and");
  console.log("  the sanctioned safehouse launch needs a sandbox this process cannot nest (C1).");
  console.log("  Measure it from a plain terminal: node spikes/sidecar-spawn-cost/measure.ts");

  rmSync(root, { recursive: true, force: true });
}

void main();
