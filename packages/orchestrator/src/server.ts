/**
 * Pi Central's entry point (Phase 2).
 *
 * Starts the orchestrator and its transport. This process is **deliberately unsandboxed**
 * (ADR-0002): it runs at the user's UID because Seatbelt does not nest (C1), and every
 * session it spawns is confined individually.
 *
 * The one hard precondition is therefore that *this* process is not itself inside a sandbox.
 * That is checked before anything else, because the failure it prevents is not loud: every
 * session would fail to spawn with EPERM and look like a launcher bug.
 */
import { existsSync } from "node:fs";
import { defaultConfig } from "./config.ts";
import { Supervisor, type RestoreReport } from "./supervisor.ts";
import { describeProfile, readShippedProfile } from "./policy-profile.ts";
import { Transport } from "./transport.ts";
import { describeBuiltUi, explainStartupError } from "./startup-error.ts";
import { siblingUiDir, staleBuiltUi } from "./static-ui.ts";
import { assertNotSandboxed, SandboxedEnvironmentError } from "./sandbox-guard.ts";
import { hasBuiltUi, resolveUiDistDir } from "./static-ui.ts";
import { VERIFY_INSTALL_HINT, findOwnPackage, PACKAGE_NAME } from "./package-meta.ts";
import { runUpdateCli, updateHelp } from "./update-cli.ts";
import { removeServerRecord, startedAtForThisProcess, writeServerRecord } from "./server-record.ts";
import { renderRestore, renderStartup, supportsColor } from "./startup-banner.ts";

interface Options {
  port: number;
  mode: "sandboxed" | "direct";
  /** Skip the sandbox probe. Only for a host without `sandbox-exec` at all (C10). */
  allowUnsandboxedHost: boolean;
  /** The built UI to serve, or `null` to serve the socket only (issue #24). */
  uiDir: string | null;
  /** `--version`: print and exit, without binding a port or touching config. */
  showVersion: boolean;
  /** `--help`: print and exit, likewise. */
  showHelp: boolean;
  /** `--verbose`: include diagnostic paths, origins and build identity in the startup banner. */
  verbose: boolean;
  /**
   * Extra origin the WebSocket may be opened from (`--ui-origin`), e.g. the Vite dev server.
   *
   * A comma-separated list, because the flag is a list even when a launch passes one. Empty by default: the
   * dashboard served by this process is always allowed and needs no flag, so an empty list is the secure
   * setting rather than a permissive one.
   */
  uiOrigins: string[];
}

/**
 * The installed version, read from the shipped `package.json`.
 *
 * Never a constant: `--version` must report the version that was actually published, and the whole
 * point of asking is to establish which artifact is running. A restated number could be wrong, and a
 * wrong answer here poisons every bug report that follows it. `findOwnPackage` resolves the package
 * by NAME rather than taking the nearest `package.json`, so running from source does not report
 * `@pi-central/orchestrator`'s version by accident (see `package-meta.ts`).
 */
/**
 * The directory the running package was loaded from, or a plain statement that it could not be found.
 *
 * Never guessed: an unidentifiable path is reported as unknown, for the same reason the self-hosting check
 * does — "no path printed" and "the path is the safe one" must not look alike.
 */
function ownPackageRoot(): string {
  return findOwnPackage()?.root ?? "unknown (no package.json found)";
}

function versionLine(): string {
  const own = findOwnPackage();
  if (own === undefined) return `${PACKAGE_NAME} (version unknown: no package.json found)`;
  return `${own.name} ${own.version}`;
}

/** What `--help` prints. Deliberately the flags that exist, and nothing aspirational. */
function printHelp(): void {
  console.log(`${versionLine()}\n
Usage: ${PACKAGE_NAME} [options]

Options:
  --port <n>                 Port to listen on (default 8787; 0 asks for any free one)
  --direct                   Start sessions WITHOUT the sandbox (feasibility only)
  --ui-dist <dir>            Serve a built UI from this directory
  --no-ui                    Serve the socket only (use with a dev server)
  --ui-origin <origin>       Also accept the socket from this origin (the dev server, comma-separated)
  --allow-unsandboxed-host   Skip the sandbox probe, for a host with no sandbox-exec (C10)
  --verbose                  Print diagnostic paths, origins and build identity at startup
  --version, -v              Print the version and exit
  --help, -h                 Print this and exit

Commands:
  update                     Check for and install a signed update (update --help)

Pi Central uses Safehouse by default. Set PI_CENTRAL_BOX_PROFILE to the name of an
operator-owned Strands Box profile, or PI_CENTRAL_SANDBOX=box to use pi-central.
On macOS, run from a plain terminal: Seatbelt does not nest (C1).`);
}

/**
 * The default port.
 *
 * Fixed rather than ephemeral, because the UI's dev-server proxy has to know where to connect
 * and a random port would mean every `npm run server` needed a matching `PI_CENTRAL_WS`
 * override. A tool that requires two coordinated environment variables before it shows
 * anything is a tool that appears broken on first run. `--port` still overrides, and `--port 0`
 * still asks for an ephemeral port for the tests and for running several orchestrators side by
 * side.
 */
const DEFAULT_PORT = 8787;

/** The port the failed start was about, for the rejection handler. `undefined` before args are parsed. */
let startupPort: number | undefined;

function parseArgs(argv: string[]): Options {
  const options: Options = {
    port: DEFAULT_PORT,
    mode: "sandboxed",
    allowUnsandboxedHost: false,
    uiDir: resolveUiDistDir(),
    showVersion: false,
    showHelp: false,
    verbose: false,
    uiOrigins: [],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--version" || arg === "-v") {
      options.showVersion = true;
    } else if (arg === "--help" || arg === "-h") {
      options.showHelp = true;
    } else if (arg === "--verbose") {
      options.verbose = true;
    } else if (arg === "--port") {
      const value = Number(argv[++i]);
      // Accepts 0 explicitly: "give me any free port" is a real request, not a mistake.
      if (Number.isInteger(value) && value >= 0 && value <= 65535) options.port = value;
      else {
        console.error(`--port expects a number between 0 and 65535, got ${String(argv[i])}`);
        process.exit(2);
      }
    } else if (arg === "--direct") {
      options.mode = "direct";
    } else if (arg === "--allow-unsandboxed-host") {
      // Escape hatch for developing the UI on a non-macOS host, where Safehouse cannot run at
      // all (C10). Named explicitly so it can never be enabled by accident.
      options.allowUnsandboxedHost = true;
    } else if (arg === "--ui-dist") {
      const value = argv[++i];
      if (value === undefined || value === "") {
        console.error("--ui-dist expects a directory containing a built UI");
        process.exit(2);
      }
      options.uiDir = value;
    } else if (arg === "--no-ui") {
      // Serve the socket only. Useful when a Vite dev server owns the UI, and when running a
      // second orchestrator beside one that already serves it.
      options.uiDir = null;
    } else if (arg === "--ui-origin") {
      const value = argv[++i];
      if (value === undefined || value === "") {
        console.error("--ui-origin expects an origin such as http://127.0.0.1:5173");
        process.exit(2);
      }
      // Validated HERE rather than at the socket, so a typo fails at startup with the flag named instead of
      // arriving later as a refused handshake that reads like a dead orchestrator.
      options.uiOrigins.push(...value.split(",").map((entry) => entry.trim()).filter((entry) => entry !== ""));
    }
  }
  return options;
}

async function main(): Promise<number> {
  const rawArgv = process.argv.slice(2);
  if (rawArgv[0] === "update") {
    if (rawArgv.includes("--help") || rawArgv.includes("-h")) {
      console.log(updateHelp());
      return 0;
    }
    return await runUpdateCli(rawArgv.slice(1));
  }
  const options = parseArgs(rawArgv);
  // Remembered so the rejection handler can name the port. `options` is scoped to `main`, and the
  // failure it explains happens *inside* main — but the handler is outside it.
  startupPort = options.port;

  /*
   * A closed stdout is not a fatal error (issue #216).
   *
   * The desktop shell reads this process's banner from a pipe, and `⌘Q` → "Keep sessions running" ends the shell while
   * this process keeps working. When the parent exits, its read end of that pipe goes with it and the next
   * `console.log` fails with `EPIPE` — and with **no `stdout` error listener** Node treats that as an unhandled
   * stream error and **kills the process**.
   *
   * Measured, because it is not the behaviour a reader expects: a child whose parent read one line and exited died
   * within one write interval, while the same child with an `error` listener kept running. The consequence for this
   * product is exact — the orchestrator would stop the first time it logged anything after the app quit, taking every
   * session with it, which is the one outcome the detach design exists to prevent.
   *
   * The stream is left in a non-fatal state rather than being redirected: `log` is deliberately conservative, and the
   * honest reading of "nobody is listening any more" is that the message is dropped, not that the process should die.
   * `stderr` gets the same treatment for the same reason — `console.error` during a session failure is exactly as
   * likely as `console.log`, and there is no shell to see it either.
   */
  const tolerateClosedStream = (stream: NodeJS.WriteStream): void => {
    stream.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EPIPE") return;
      // Anything else is reported to stderr, which has its own listener and therefore cannot re-enter this one. A
      // failure on stderr itself has nowhere left to go, so it is dropped rather than thrown: an unhandled `error`
      // event terminates the process, which is the outcome this whole guard exists to avoid.
      if (stream === process.stderr) return;
      process.stderr.write(`Pi Central: stdout failed: ${error.message}\n`);
    });
  };
  tolerateClosedStream(process.stdout);
  tolerateClosedStream(process.stderr);

  // Answered before the sandbox probe and before any config is read. `--version` must work in a
  // sandbox, on a host with no Safehouse, and with no home directory — it is the question someone
  // asks when something is already wrong, so it must not be able to fail for the same reason.
  if (options.showVersion) {
    console.log(versionLine());
    return 0;
  }
  if (options.showHelp) {
    printHelp();
    return 0;
  }

  const config = defaultConfig();
  // Box on Linux has no Seatbelt probe. Box still validates and enforces its own boundary at launch.
  const selecting = config.sandboxSelection?.required === true;
  const usesSeatbeltProbe = process.platform !== "linux" || (config.sandbox.kind !== "box" && !selecting);
  if (usesSeatbeltProbe && !options.allowUnsandboxedHost) {
    try {
      assertNotSandboxed();
    } catch (error) {
      if (error instanceof SandboxedEnvironmentError) {
        console.error(error.message);
        return 2;
      }
      throw error;
    }
  }

  // `rememberOpenSessions` is this process's job alone (issue #185): it is the one that outlives
  // a restart, and the one whose Ctrl-C means "updating", not "done".
  const supervisor = new Supervisor(config, { rememberOpenSessions: true });



  const transport = new Transport(supervisor, config, {
    port: options.port,
    uiDir: options.uiDir,
    /**
     * The allowance for the case that would otherwise tempt a loosening.
     *
     * With `--no-ui` the document the reader looks at is served by Vite on 5173 and proxied here, so its origin
     * is a different one and the check would refuse it. Naming Vite's two spellings is the fix; weakening the
     * check, or allowing all of loopback, is the mistake this shape exists to avoid. A production launch
     * (built UI, same origin) needs no allowance at all.
     */
    uiOrigins: [
      ...options.uiOrigins,
      ...(options.uiDir === null ? ["http://127.0.0.1:5173", "http://localhost:5173"] : []),
    ],
    /*
     * No `keychainCheck`. The keychain was deleted (issue #309, C13): a session is denied the keychain files
     * and granted no mach-lookup, so there is no lock state for a launch to establish or for Settings to
     * report. A session that cannot reach the keychain does not need to know whether it is locked.
     */
  });
  transport.attach();

  const address = await transport.listen();
  const record = writeServerRecord(config.stateRoot, {
    pid: process.pid,
    port: address.port,
    startedAt: startedAtForThisProcess(),
    args: rawArgv,
  });
  if (!record.ok) console.error(`Pi Central: ${record.message}`);

  /*
   * Install the shutdown handlers BEFORE anything slow, and before the URL goes out.
   *
   * They used to sit at the very end of `main`, after the restore. A signal arriving during the restore —
   * which is now after the announcement and can take ten seconds for a dozen boxed sessions — had no
   * handler, so the default disposition killed the process with signal `SIGTERM` and exit code `null`.
   * Measured by the detach test: the orchestrator "did not shut down cleanly" and its sessions were
   * orphaned. Both `transport` and `supervisor` exist by now, which is everything `shutdown` needs.
   */
  // An orderly shutdown must close children too, or sandboxed grandchildren outlive us.
  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return; // a second Ctrl-C must not re-enter this
    shuttingDown = true;
    console.log(`\n${signal} received; stopping sessions...`);
    // The transport closes first so clients are told, rather than seeing a dead socket with
    // sessions still running behind it.
    await transport.close().catch(() => undefined);
    // `forget: false` is the whole feature (issue #185): stopping for an update is not the same
    // statement as being done with a conversation, so the set survives and the next launch reopens it.
    await supervisor.stopAll({ forget: false }).catch(() => undefined);
    removeServerRecord(config.stateRoot);
    console.log("stopped.");
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  /*
   * Machine-readable line first, so a launcher or dev script can parse the port without scraping the
   * human output below.
   *
   * The URL goes out BEFORE the sessions are restored (issue #185 ordering, corrected).
   *
   * The desktop launcher gives this process ten seconds to print a URL and kills it otherwise, and
   * reopening a fleet of boxed sessions can take longer than that — measured at 10.05 s for twelve.
   * So the announcement came after the deadline and the app showed "the orchestrator did not start"
   * while the orchestrator was restoring normally. The listener is already bound and answering at this
   * point, which is what the URL means; the restore follows and is still awaited before the shutdown
   * handler and before any client is served a snapshot.
   */
  const color = supportsColor(process.stdout, process.env);
  const httpUrl = address.url.replace(/^ws/, "http");
  const uiBuilt = options.uiDir !== null && hasBuiltUi(options.uiDir);
  /*
   * The identity of the bundle being served, so "am I looking at the code I just built?" is answerable
   * here rather than by curling the HTML and grepping an asset hash (issue #114). It is printed under
   * --verbose; Settings shows the same values next to the page's own build.
   *
   * The stale-build warning stays in the default output: a new control missing from a window that is
   * otherwise fine reads as a code bug, not as a stale build. Measured -- the picker's browser toggle
   * was absent from the running app while present in the source and in the freshly built workspace copy.
   */
  const sibling = options.uiDir === null ? undefined : siblingUiDir(options.uiDir);
  const staleUi =
    options.uiDir === null || !uiBuilt || sibling === undefined
      ? undefined
      : staleBuiltUi(options.uiDir, sibling);
  const sandbox = selecting
    ? "choose an installation sandbox in the dashboard before starting a session"
    : config.sandbox.kind === "box"
      ? `Strands Box — ${config.sandbox.profile} (validated per session directory)`
      : `Safehouse — ${describeProfile(readShippedProfile())}`;

  // Contract with the desktop launcher and dev scripts: first line, plain, alone. Do not move this into
  // the banner renderer, where colour or the logo could precede it.
  console.log(`PI_CENTRAL_URL=${address.url}`);
  console.log("");
  console.log(
    renderStartup(
      {
        wsUrl: address.url,
        httpUrl,
        sessionsRoot: config.sessionsRoot,
        workspaceRoot: config.workspaceRoot,
        origins: transport.allowedOrigins,
        agentRoot: config.agentRoot,
        agentRootManaged: config.agentRootManaged,
        sandbox,
        isolation: options.mode,
        ownPackageRoot: ownPackageRoot(),
        ...(config.installationRoot === undefined ? {} : { installationRoot: config.installationRoot }),
        verifyHint: VERIFY_INSTALL_HINT,
        uiDir: options.uiDir,
        uiBuilt,
        builtUi: options.uiDir === null || !uiBuilt ? "" : describeBuiltUi(options.uiDir),
        ...(staleUi === undefined ? {} : { staleUi }),
        nonDefaultPort: options.port !== DEFAULT_PORT,
      },
      { verbose: options.verbose, color },
    ),
  );

  /*
   * Reopen the sessions that were open when this process last ran (issue #185).
   *
   * AFTER the URL announcement (see above) and before any client is served a snapshot, so the sessions
   * are in the first snapshot a client receives and the rail comes back with its rows LIVE rather than
   * as stopped tombstones the reader has to resume by hand.
   *
   * Awaited rather than fired-and-forgotten. Spawning is fast (a `pi` process per session), and a
   * half-restored fleet behind a listening socket would show rows appearing for several seconds —
   * the same "half-state" the connect snapshot exists to avoid.
   */
  const restored: RestoreReport = selecting
    ? { restored: [], missingFile: [], outsideHistory: [], unavailable: [] }
    : await supervisor.restoreOpenSessions();

  /*
   * What the restore did, said once (issue #185). The renderer keeps the default to one line per outcome
   * and puts the full paths behind --verbose; a clean restore that reopened nothing prints nothing.
   */
  const restoreText = renderRestore(restored, { verbose: options.verbose, color });
  if (restoreText !== "") process.stdout.write(restoreText);


  return 0;
}

main().then(
  (code) => {
    // `main` returning 0 means "listening and serving"; the process stays alive on the socket.
    if (code !== 0) process.exit(code);
  },
  (error: unknown) => {
    // A port collision has a *situation* behind it, not just a syscall name (issue #114). The generic
    // message already carried `EADDRINUSE`; what it never said was "you probably have a second server
    // running, and that is why the code you just rebuilt is not being served".
    const explained = explainStartupError(error, "127.0.0.1", startupPort ?? 0);
    console.error(explained ?? `Pi Central failed to start: ${(error as Error).message}`);
    process.exit(1);
  },
);
