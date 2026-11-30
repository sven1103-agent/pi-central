/**
 * Phase 1 smoke command (ROADMAP).
 *
 * Proves the headless orchestrator works end to end without a UI:
 * start a session (optionally in the app-owned default workspace), prompt it, watch it
 * settle, list history, and resume one.
 *
 * It SPAWNS REAL SANDBOXED SESSIONS, so it must run from a plain terminal. Seatbelt does not
 * nest: run inside another sandbox and `sandbox-exec` fails with EPERM (C1).
 */
import { createInterface } from "node:readline/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { defaultConfig, checkWorkspaceRoot } from "./config.ts";
import { projectProviders } from "./box-agent-projection.ts";
import {
  DEFAULT_PROFILE_NAME,
  boxProfilesDir,
  generateProfile,
  profileDocument,
  profileFileFor,
} from "./box-profile-generate.ts";
import { discover } from "./registry.ts";
import { checkResumable } from "./resume.ts";
import { Supervisor } from "./supervisor.ts";
import { describeBackend, formatStatus, statusJson } from "./backend-status.ts";
import { safehouseBackend } from "./fragment-backend.ts";
import { composeProfile, describeProfile, readShippedProfile } from "./policy-profile.ts";

interface Options {
  cwd?: string;
  prompt?: string;
  mode: "sandboxed" | "direct";
  /** `profile init --name` — the profile directory to write. */
  name?: string;
  /** `profile init --dry-run` — print what would be written and write nothing. */
  dryRun?: boolean;
}

function parseArgs(argv: string[]): Options & { command: string; target?: string } {
  const [command = "help", ...rest] = argv;
  const options: Options & { command: string; target?: string } = { command, mode: "sandboxed" };
  const positionals: string[] = [];
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--cwd") {
      const value = rest[++i];
      if (value !== undefined) options.cwd = value;
    } else if (arg === "--prompt") {
      const value = rest[++i];
      if (value !== undefined) options.prompt = value;
    } else if (arg === "--direct") options.mode = "direct";
    else if (arg === "--name") {
      const value = rest[++i];
      if (value !== undefined) options.name = value;
    } else if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--json") (options as Options & { json?: boolean }).json = true;
    else if (arg !== undefined && !arg.startsWith("--")) positionals.push(arg);
  }
  if (positionals[0] !== undefined) options.target = positionals[0];
  return options;
}


/**
 * Report what isolation this machine got, and what it does not cover (issue #312).
 *
 * Reads only; starts nothing and spawns nothing, so it is safe on a machine Pi Central itself cannot run on
 * (C1) and cheap enough to be the first thing a reader types. The backend is chosen by what exists on the
 * machine rather than by a flag, because a flag would let the readout describe a backend that is not the one
 * a session would get.
 *
 * The platform is the ONE place this decides anything: an unsupported platform is refused by name with the
 * reason, never by a failed spawn.
 */
function checkConfig(options: Options & { json?: boolean }): number {
  const platform = process.platform;

  if (platform !== "darwin") {
    const reason =
      platform === "linux"
        ? "Linux has no backend wired into the launcher yet. The rendered profile validates against Box, " +
          "but nothing launches through the interface (#310). Reporting it as ready would be the defect " +
          "this command exists to avoid."
        : platform + " has no sandbox backend at this revision. Pi Central refuses rather than spawning a " +
          "session that would look confined and would not be.";
    const refused = { backend: "none", platform, refused: true, reason };
    if (options.json) console.log(JSON.stringify(refused, null, 2));
    else {
      console.error("check-config: this platform cannot run a confined session" + String.fromCharCode(10));
      console.error("  platform  " + platform);
      console.error("  reason    " + reason);
    }
    return 1;
  }

  let profileName: string;
  let overlay: string;
  try {
    const solo = readShippedProfile();
    const composed = composeProfile(solo, []);
    if (!composed.ok) {
      console.error("check-config: the shipped profile could not be composed");
      return 1;
    }
    profileName = describeProfile(composed.profile);
    overlay = "none applied";
  } catch (error) {
    profileName = "unknown: " + (error as Error).message;
    overlay = "unknown: the shipped profile could not be read";
  }

  const status = describeBackend(safehouseBackend, {
    profile: profileName,
    overlay,
    platform,
    // Not probed here: `security` puts up a dialog, and one dialog per invocation of a read-only status
    // command is the defect #269 removed from session starts.
    keychain: "unknown: not probed here, because the probe raises a dialog",
  });

  if (options.json) console.log(JSON.stringify(statusJson(status), null, 2));
  else console.log(formatStatus(status));
  // Exit 0 even when facts are unknown: the answer is "here is what I know", and a non-zero exit would read
  // as "the machine is broken".
  return 0;
}
/**
 * `pi-central profile` — the one place Pi Central writes a Box profile.
 *
 * ADR-0021 gives Pi Central exactly one licence to write one: the file does not exist yet. This command
 * is the operator taking that licence deliberately, which is why nothing in the product calls the
 * generator at startup.
 *
 * Two output modes, because the two audiences differ. `--dry-run` prints the file so a person can read the
 * paths and routes before anything is written. Neither mode claims the profile WORKS — that is `box
 * profile show` and then `box run`, and both are the operator's call.
 */
function profileCommand(options: Options & { target?: string }): number {
  const action = options.target ?? "init";
  if (action !== "init") {
    console.error("unknown profile action: " + action + "\n");
    console.error("  pi-central profile init [--name N] [--dry-run]   write the first Box profile");
    return 2;
  }

  const name = options.name ?? DEFAULT_PROFILE_NAME;
  const home = homedir();
  const agentDir = process.env["PI_CODING_AGENT_DIR"] ?? join(home, ".pi", "agent");

  // Say what was READ before saying what was written. A generator whose input the operator cannot see is
  // indistinguishable from one that guessed.
  console.log("pi environment  " + agentDir);
  try {
    const projection = projectProviders({ agentDir });
    if (projection.providers.length === 0) {
      console.log("                no provider found");
    } else {
      for (const provider of projection.providers) {
        console.log(
          "                " +
            provider.name +
            "  (" +
            provider.arrival +
            ", " +
            provider.modelCount +
            " models, " +
            (provider.host ?? "no host") +
            ")",
        );
      }
    }
  } catch (error) {
    console.log("                could not be read: " + (error as Error).message);
  }

  console.log("profile         " + profileFileFor(name));

  if (options.dryRun === true) {
    // The generator refuses an existing profile, and a dry run must stay useful ON one — so the preview is
    // built directly and nothing is written, which is also what makes this safe to run repeatedly.
    try {
      const projection = projectProviders({ agentDir });
      if (projection.providers.length === 0) {
        console.error(
          "\nnothing would be written: no provider was found, and a profile with none starts pi printing " +
            "'No models available'",
        );
        return 1;
      }
      const sourceDir = join(home, ".config", "pi-central", "box", name);
      console.log("providers dir   " + sourceDir);
      console.log("\n--- would write " + profileFileFor(name) + " ---\n");
      console.log(profileDocument({ name, home, projection, secretScheme: "env", sourceDir }));
      console.log("--- would write " + join(boxProfilesDir(home), name, "policy.dw") + " (no rules) ---");
      return 0;
    } catch (error) {
      console.error("\n" + (error as Error).message);
      return 1;
    }
  }

  try {
    const generated = generateProfile({ name, agentDir });
    console.log("written         " + generated.profileFile);
    console.log("                " + generated.policyFile + " (no rules, on purpose)");
    console.log("                " + generated.sourceDir + "/{models,auth}.json");
    for (const note of generated.notes) console.log("\n  note  " + note);
    console.log("\nThis file is yours now. Pi Central will not rewrite it; it reports drift rather than repairing it.");
    console.log("\nVerify it with box, which is the only judge that matters:");
    console.log("  box profile show " + name);
    console.log("  box run " + name + " -- --list-models");
    return 0;
  } catch (error) {
    console.error("\n" + (error as Error).message);
    return 1;
  }
}

async function main(): Promise<number> {
  const options = parseArgs(process.argv.slice(2));
  const config = defaultConfig();

  switch (options.command) {
    case "help":
      printHelp(config.workspaceRoot);
      return 0;
    case "history":
      return await history(config);
    case "run":
      return await run(config, options);
    case "resume":
      return await resume(config, options);
    case "check-config":
      return checkConfig(options);
    case "profile":
      return profileCommand(options);
    default:
      console.error(`unknown command: ${options.command}\n`);
      printHelp(config.workspaceRoot);
      return 2;
  }
}

function printHelp(workspaceRoot: string): void {
  console.log(`pi-central orchestrator (Phase 1 smoke)

Usage:
  pi-central history                    list discovered sessions
  pi-central run [--cwd DIR] [--prompt S]  start a session and prompt it
  pi-central run --prompt S             start in the app-owned default workspace
  pi-central resume <id|path> [--prompt S]  resume a session in its own recorded directory
  pi-central profile init [--name N] [--dry-run]
                                        write the first Strands Box profile, from this
                                        machine's pi environment (once — ADR-0021)
  pi-central run --direct               skip the sandbox (feasibility only)

The default workspace is ${workspaceRoot}

Run this from a plain terminal: Seatbelt does not nest, so a sandboxed session cannot be
started from inside another sandbox (C1).`);
}

async function history(config: ReturnType<typeof defaultConfig>): Promise<number> {
  const { sessions, skipped } = await discover(config);
  console.log(`${sessions.length} session(s) discovered; ${skipped.length} skipped\n`);
  for (const s of sessions.slice(0, 20)) {
    const flags = [!s.cwdExists ? "MISSING-CWD" : "", s.scratch ? "scratch" : ""].filter(Boolean).join(",");
    console.log(`  ${s.id.slice(0, 8)}  ${s.cwd}${flags ? `  [${flags}]` : ""}`);
    if (s.firstMessage) console.log(`            ${s.firstMessage.slice(0, 80)}`);
  }
  if (skipped.length > 0) {
    console.log("\nskipped:");
    for (const s of skipped.slice(0, 5)) console.log(`  ${s.path}: ${s.reason}`);
  }
  return 0;
}

/**
 * Resume a discovered session in its own recorded directory (US-5).
 *
 * The directory is validated BEFORE spawning, because RPC-mode Pi exits 1 on a missing cwd
 * rather than prompting (C2, `dist/main.js:558`). Pi Central never retargets the session
 * (ADR-0008): an unusable directory is refused, and the remedy is a new session.
 */
async function resume(config: ReturnType<typeof defaultConfig>, options: Options & { target?: string }): Promise<number> {
  if (!options.target) {
    console.error("usage: pi-central resume <id|path> [--prompt S]");
    return 2;
  }

  const { sessions } = await discover(config);
  const match =
    sessions.find((s) => s.path === options.target) ??
    sessions.find((s) => s.id === options.target) ??
    sessions.find((s) => s.id.startsWith(options.target as string));

  if (!match) {
    console.error(`no session matches ${options.target}`);
    return 1;
  }

  // Pre-flight, before any spawn. This is the whole point of resume.ts.
  const readiness = checkResumable(match);
  if (!readiness.ok) {
    console.error(`\nCannot resume this session.\n\n${readiness.message}`);
    return 1;
  }

  const supervisor = new Supervisor(config);
  supervisor.on("error", (id: string, message: string) => console.error(`\n[session ${id} error] ${message}`));

  const result = await supervisor.resume(match, { mode: options.mode });
  if (!result.ok) {
    console.error(`could not resume: ${result.message}`);
    return 1;
  }

  const session = result.session;
  console.log(`\nresumed ${match.id.slice(0, 8)} in ${session.cwd}`);
  console.log(`  isolation: ${session.isolation}`);
  console.log(`  history: ${match.messageCount} message(s) on disk`);

  const ready = await waitFor(() => session.state !== "starting", 30_000);
  if (!ready || session.state === "failed") {
    console.error(`\nsession failed to resume:\n${session.error ?? "(no detail)"}`);
    await supervisor.stopAll();
    return 1;
  }

  if (options.prompt) {
    await supervisor.prompt(session.id, options.prompt);
    await waitFor(
      () => session.state === "idle" || session.state === "awaiting-approval" || session.state === "failed",
      180_000,
    );
  }

  await supervisor.stopAll();
  return match.cwdExists ? 0 : 1;
}

async function run(config: ReturnType<typeof defaultConfig>, options: Options): Promise<number> {
  // Refuse a workspace that violates D-5 before spawning anything.
  const violations = checkWorkspaceRoot(config.workspaceRoot);
  if (!options.cwd && violations.length > 0) {
    console.error(`The configured workspace root violates D-5:\n${config.workspaceRoot}`);
    for (const v of violations) console.error(`  - ${v.reason}`);
    console.error("\nSet PI_CENTRAL_WORKSPACE to a safe path.");
    return 1;
  }

  const supervisor = new Supervisor(config);
  supervisor.on("error", (id: string, message: string) => {
    console.error(`\n[session ${id} error] ${message}`);
  });
  supervisor.on("update", (session) => {
    process.stdout.write(`\r  state=${session.state} msgs=${session.messageCount} pending=${session.pending}   `);
  });

  const result = await supervisor.start({ ...(options.cwd ? { cwd: options.cwd } : {}), mode: options.mode });
  if (!result.ok) {
    console.error(`could not start: ${result.message}`);
    return 1;
  }
  const session = result.session;
  // Read state fresh from the supervisor each time. The session object is mutated as records
  // arrive, so a cached `session.state` comparison can be narrowed away by TypeScript across
  // an await even though the value genuinely changes underneath.
  const stateNow = () => supervisor.get(session.id)?.state;
  console.log(`\nstarted ${session.id} in ${session.cwd}`);
  console.log(`  isolation: ${session.isolation}`);
  if (session.warnings.length > 0) for (const w of session.warnings) console.log(`  warning: ${w}`);

  // Wait for the session to leave `starting`, so a spawn failure is reported before we prompt.
  const ready = await waitFor(() => stateNow() !== "starting", 30_000);
  if (!ready) {
    console.error(`\nsession did not become ready. state=${stateNow()}${session.error ? `\n${session.error}` : ""}`);
    await supervisor.stopAll();
    return 1;
  }
  if (stateNow() === "failed") {
    console.error(`\nsession failed to start:\n${session.error ?? "(no detail)"}`);
    await supervisor.stopAll();
    return 1;
  }

  const prompt = options.prompt ?? (await ask("prompt> "));
  if (!prompt.trim()) {
    console.log("no prompt; stopping");
    await supervisor.stopAll();
    return 0;
  }

  console.log("sending prompt...");
  await supervisor.prompt(session.id, prompt);

  // Completion is agent_settled, never agent_end (C8) -- wait for the settled state.
  const settled = await waitFor(
    () => ["idle", "awaiting-approval", "failed"].includes(stateNow() ?? ""),
    180_000,
  );
  console.log(`\n\nsettled=${settled} state=${stateNow()}`);
  if (session.error) console.log(`error: ${session.error}`);

  await supervisor.stopAll();
  console.log("stopped. sessions on disk are now resumable with `pi-central history`.");
  return settled && stateNow() !== "failed" ? 0 : 1;
}

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return predicate();
}

// Exposed so `resume` can share the validation with any future caller.
export { checkResumable };

process.exitCode = await main();
