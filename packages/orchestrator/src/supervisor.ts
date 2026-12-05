/**
 * Session supervisor: the state machine and lifecycle.
 *
 * Two rules that the rest of the product depends on:
 *
 * 1. **Completion is gated on `agent_settled`, never `agent_end`** (C8). Retries,
 *    compaction, steering and follow-ups can all follow `agent_end`; treating it as "done"
 *    would let a session be marked idle while it is still working, and would tear down or
 *    re-prompt a process mid-run.
 *
 * 2. **At most one live process per `(sessionFile, cwd)`** (ADR-0004) — among the sessions
 *    THIS instance spawned. Two processes appending to one session file add a branch point
 *    to its history, and Pi takes no file lock, so a `pi` started by hand in a terminal is
 *    undetectable (C9). That case is a stated limitation, not a solved problem. A second
 *    resume for a session this instance already supervises returns the existing one rather
 *    than spawning.
 *
 * The supervisor is also the only source of truth for "running" (C3): Pi has no daemon and
 * no attach protocol, so a session is live iff this process spawned it.
 */
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type {
  Command,
  CommandOption,
  HistoricalSession,
  LiveSession,
  ModelOption,
  PiRecord,
  ToolsetStatus,
} from "@pi-central/protocol";
import { SIDECAR_PREF_KEY, parseSidecarPref } from "@pi-central/protocol";
import { appendPiArgs, composePolicy, describe, type LaunchMode, type SessionSpec } from "./policy.ts";
import { validateNamedBoxProfile } from "./named-box.ts";
import { profileFileIn, readRoutedProviders } from "./box-profile-routes.ts";
import { refreshProjection, type ProjectionRefresh } from "./box-projection-refresh.ts";
import { namedBoxLimits } from "./backend-status.ts";
import {
  pickDevPort,
  readyMcpConfigArgs,
  reapDevPort,
  removeSidecarState,
  sidecarFailureWarning,
  sidecarPromptArgs,
  spawnSidecar,
  type SidecarHandle,
} from "./sidecar-supervise.ts";
import { RpcProcess, type LaunchSpec } from "./rpc.ts";
import { retryRefusal } from "./retry.ts";
import { checkResumable } from "./resume.ts";
import { OpenSessionStore, type OpenSession } from "./open-sessions.ts";
import { readPref } from "./prefs-store.ts";
import { sessionAt } from "./registry.ts";
import { isScratch, scratchDirFor, supportsSidecar, type Config, type SandboxInstallation } from "./config.ts";
import { agentRoutingEnv } from "./env.ts";
import type { AcceptedImage } from "./prompt-images.ts";
import { KEYCHAIN_FILE, inspectProviderAuth, readStore } from "./agent-store.ts";
import { assessAgentCapabilities } from "./capabilities.ts";
import { renderPolicyFragment } from "./fragment.ts";
import { boundedTail, exitReason } from "./child-output.ts";
import { inspectToolset } from "./toolset.ts";
import { RELOAD_COMMAND, provisionReloadExtension } from "./reload-extension.ts";
import {
  listDirectory,
  readFileForDisplay,
  readFileText,
  type DirListing,
  type FileContent,
  type ImageContent,
  type Result,
} from "./files.ts";
import { revealInFileManager, type OsActionResult, type RevealOptions } from "./os-actions.ts";
import { resolveInstallationRoot } from "./installation-root.ts";
import { ownInstallationWarning } from "@pi-central/protocol";

/**
 * What an image-only prompt says, so the session file records words rather than an empty text block.
 *
 * The composer's placeholder is "Send a prompt…", which would be a lie in the transcript — this states what the reader
 * did instead of what they did not type.
 */
export const EMPTY_PROMPT_WITH_IMAGES = "See the attached image.";

/**
 * How long a manual `compact` may take before its command is considered unanswered (issue #263).
 *
 * Much longer than the state and stats timeouts because this is not a state read: Pi summarizes the conversation with
 * the model, and the response arrives at the END. A 20s deadline would abandon a compaction that is still running and
 * would have produced a perfectly good summary a few seconds later.
 */
const COMPACT_TIMEOUT_MS = 5 * 60_000;

/**
 * How long a manual `reload` may take before its command is considered unanswered (issue #274).
 *
 * Generous, and measured rather than guessed: a reload re-resolves every package, reloads settings, shuts
 * down the extension instances and rebinds new ones, and MCP servers reconnect. On this machine, with a
 * handful of extensions, the command answers in well under a second — so a minute is not a tight bound but it
 * is far enough above the normal case that a failure is reported as a failure rather than as slowness.
 */
const RELOAD_TIMEOUT_MS = 60_000;
import { interpretRecord } from "./state.ts";
import { RefreshCoalescer, applyStats, readStats } from "./stats.ts";

export interface StartRequest {
  /** Directory to work in. Omitted means "the app-owned default workspace" (US-1, US-3). */
  cwd?: string;
  name?: string;
  mode?: LaunchMode;
  enable?: string[];
  /**
   * The dev-server port this session's sidecar may reach (ADR-0018), overriding the orchestrator default.
   *
   * `null` disables the sidecar for this session even when a default is configured, so a scratch session can
   * opt out without changing global configuration.
   */
  sidecarPort?: number | null;
  /**
   * The reader's answer to "Preview its work in a browser" (ADR-0018 §15).
   *
   * THREE-VALUED, and the middle one is the point:
   *
   *   `true`      -- give this session a browser, even when the default is off
   *   `false`     -- do NOT, even when the default is on
   *   `undefined` -- the installation's default decides
   *
   * It began two-valued, and that made the checkbox decorative: the picker always sends the reader's answer, so an
   * unticked box sent `false`, which the old code read as "not an opt-in" and then let the default supply a browser
   * anyway. Measured in the first real run.
   *
   * It still cannot GRANT a browser the machine does not have: `sidecarOffered` decides whether the checkbox is shown.
   */
  sidecar?: boolean;
  /**
   * Extra environment values for this session — the trusted channel for the agent's own
   * credentials (ADR-0010). Never sourced from `process.env` by the caller.
   */
  env?: Record<string, string>;
}

export interface SupervisorEvents {
  update: (session: LiveSession) => void;
  record: (sessionId: string, record: PiRecord) => void;
  error: (sessionId: string, message: string) => void;
}

export interface StartResult {
  ok: true;
  session: LiveSession;
}
export interface StartFailure {
  ok: false;
  message: string;
}

/** What a startup restore managed to reopen, and what it could not (issue #185). */
export interface RestoreReport {
  /** A problem with the remembered set itself (unreadable, corrupt). */
  note?: string;
  /** Sessions that are running again. */
  restored: LiveSession[];
  /** Session files that no longer exist and were dropped from the set. */
  missingFile: string[];
  /**
   * Sessions that were KEPT but could not start, with the reason.
   *
   * The usual cause is a working directory that is not there at the moment — an unmounted volume,
   * a worktree that will be recreated — which is temporary and must not be treated as deletion.
   */
  unavailable: { sessionFile: string; message: string }[];
}

export class Supervisor extends EventEmitter {
  #config: Config;
  #sessions = new Map<string, LiveSession>();
  #processes = new Map<string, RpcProcess>();
  /**
   * UI sidecars, one per session that opted in (ADR-0018).
   *
   * Keyed by session so teardown can find it, and **absent** for most sessions: a sidecar exists only when a
   * port is configured, because the port is what the fragment pins. No port means no browser, and a session
   * that never sees one costs nothing.
   */
  #sidecars = new Map<string, SidecarHandle>();
  #created = 0;
  /**
   * The stats refreshes, coalesced per session (`stats.ts`).
   *
   * The cadence became `turn_end` so the meter and the cost are not minutes stale, which made two
   * refreshes overlap reachable for the first time: a compaction, a settle and a turn can all land
   * inside one round trip.
   */
  #stats = new RefreshCoalescer();
  /**
   * Compactions Pi has announced but not finished, by session id (issue #263).
   *
   * Kept separately from `LiveSession.state` on purpose. A compaction is not a run: it can start while the session is
   * idle, `agent_end` does not end it (C8), and a retry can follow it. Reading `state === "streaming"` as "a
   * compaction is running" would therefore refuse a legitimate manual compaction on an idle session, and reading
   * `state !== "streaming"` as "nothing is compacting" would allow a second one while the first is still summarizing.
   */
  #compacting = new Set<string>();
  /**
   * Manual `compact` commands sent, but not yet answered, by session id (issue #263).
   *
   * Pi's `compact` responds only after the summary has been produced, so this covers the window BEFORE
   * `compaction_start` arrives. A request timeout does not clear the announced set: Pi may still be working, and
   * sending a second compaction into that state is exactly what the guard exists to prevent.
   */
  #compactRequests = new Set<string>();
  /**
   * When each session last loaded its resources — its start, or its last reload (issue #274).
   *
   * Kept here rather than on `LiveSession` for the reason `#compacting` is: it is a fact about a MOMENT in
   * this process's life, not something Pi reported, and the toolset check needs the moment the session
   * actually read its resources. A resumed session's real start is the resume, not the file's first line, so
   * reading it from the transcript would answer a different question.
   *
   * Absent means "this process never saw it", which is reported as `unknown` freshness rather than assumed
   * fresh — exactly the case of a session restored by an earlier orchestrator and then described by this one.
   */
  #resourcesLoadedAt = new Map<string, number>();
  /**
   * Manual reloads in flight, by session id (issue #274).
   *
   * Pi refuses a reload while a run is in flight, so the guard cannot be `session.state`: the whole point of
   * the control is a session that is BUSY and stale. What must be refused is a SECOND reload while this one
   * has not answered — the same shape as `#compactRequests`, and the same consequence if it were missing: two
   * reloads racing would leave the second's `session_start` arriving after the first's rebound instances.
   */
  #reloading = new Set<string>();
  /**
   * Which sessions were open, so a restart can reopen them (issue #185).
   *
   * Loaded eagerly rather than on first use: the startup restore reads it before any session
   * exists, and a lazily-created store would be a second code path that only the first launch takes.
   */
  #open: OpenSessionStore;
  /**
   * Whether starting and stopping a session changes the remembered set (issue #185).
   *
   * Off for the one-shot CLI (`run`, `resume`), and that is a correctness requirement rather than a
   * preference: the CLI exits immediately after stopping its session, so recording it would leave an
   * entry the web app would faithfully reopen on its next launch — a session nobody has open, spawned
   * behind the surprise of whoever started the orchestrator. It would also rewrite the file the
   * running web app owns, from a second process.
   *
   * On for the long-running server, which is the thing a restart can lose.
   */
  #rememberOpenSessions: boolean;
  /** How a sidecar is spawned. The real function unless a test supplied one — see the constructor's comment. */
  #spawnSidecar: typeof spawnSidecar;

  /** The last projection refresh, so Settings can report it without asking again. */
  #projection: (ProjectionRefresh & { refreshedAt: string; routesUnknown: boolean }) | undefined;

  constructor(
    config: Config,
    options: {
      rememberOpenSessions?: boolean;
      /**
       * How a session's sidecar is spawned, replaceable so a test can observe the DECISION (issue #316).
       *
       * Not a mock of the product's behaviour: the real `spawnSidecar` is the default and every production caller
       * gets it. What it exists for is a fact a test cannot otherwise reach — `composeSidecarPolicy` refuses a
       * profile under `/var/folders` because every session can read there (`assertPrivateLocation`), and that is
       * where a test's temp root lives, so a real sidecar can never start in one (C1 on top of that).
       *
       * The same seam, for the same reason, as `keychainProbe`: the thing under test is a decision, and the
       * mechanism behind it needs a machine the test does not have.
       */
      spawnSidecar?: typeof spawnSidecar;
    } = {},
  ) {
    super();
    this.#config = config;
    this.#open = new OpenSessionStore(config.stateRoot);
    // Opt-in, so every existing caller (tests, the CLI, the verification harness) keeps its current
    // behaviour and only the server that owns the rail writes the list. See the field's comment.
    this.#rememberOpenSessions = options.rememberOpenSessions === true;
    // Resolved from THIS module's URL rather than configured: a configured path would be right for
    // exactly one checkout — the author's — and silently wrong everywhere else (issue #25).
    this.#installationRoot = resolveInstallationRoot();
    // Injectable for the same reason every other OS seam here is: a test cannot raise a real macOS
    // password dialog, so the only way to assert the prompt COUNT is to count the probe calls.
    this.#spawnSidecar = options.spawnSidecar ?? spawnSidecar;
  }



  /** Install the verified first-run choice before any session is created. Never rebind a live supervisor. */
  activateInitialBox(config: Config): boolean {
    if (this.#config.sandboxSelection?.required !== true || config.sandbox.kind !== "box" ||
        config.stateRoot !== this.#config.stateRoot || this.#created !== 0 || this.#sessions.size !== 0 ||
        this.#processes.size !== 0) return false;
    this.#config = config;
    return true;
  }

  /**
   * Reopen the sessions that were open when this process last ran (issue #185).
   *
   * Called once at startup by the entry point, deliberately NOT from the constructor: restoring
   * spawns Pi, and a constructor that spawned processes would make every test that builds a
   * supervisor launch sandboxes (C1 — they cannot, in CI).
   *
   * Each entry goes through the SAME path a reader's click does — `sessionAt` for the file, then
   * `resume` for the spawn — so restore inherits every rule already established there: the file
   * must still be a valid Pi session, the recorded cwd must still exist (C2), and the cwd is never
   * retargeted (ADR-0008). A second implementation of "is this resumable" is exactly the drift
   * `registry.ts` refuses elsewhere.
   *
   * Three outcomes, and the difference between them is the point:
   *
   *   - **the file is gone** → dropped from the set. A deleted session cannot come back, and keeping
   *     it would mean reporting the same absence on every launch forever.
   *   - **the cwd is gone** → reported and KEPT. This is the case that must not be forgotten: a
   *     worktree on an unmounted volume, a directory restored later in the day. Dropping it would
   *     turn a temporary absence into permanent loss of the reader's rail.
   *   - **it resumed** → nothing to say.
   *
   * Returns a summary rather than logging, so the entry point owns the wording and a test can assert
   * the decisions without capturing stderr.
   */
  async restoreOpenSessions(): Promise<RestoreReport> {
    const loaded = this.#open.load();
    const sidecarAnswer = this.#readerSidecarAnswer();
    const report: RestoreReport = {
      ...(loaded.note === undefined ? {} : { note: loaded.note }),
      restored: [],
      missingFile: [],
      unavailable: [],
    };

    /*
     * The reader's browser answer, ONCE for the whole fleet, read from the installation's preference store (issue #316).
     *
     * ## The gap this closes
     *
     * Restore used to pass no answer, so a reopened session got a browser only when the installation DEFAULT was on
     * (`PI_CENTRAL_SIDECAR=1`). A reader who turned the switch on in Settings — where it lived in `localStorage`, i.e. in
     * one browser origin — came back to a fleet with no browsers and nothing saying so.
     *
     * ## Why this is not the "remembered server-side default" the three-valued field refuses
     *
     * It is not a SECOND answer. The switch writes to this same key through `setPrefs` (`SIDECAR_PREF_KEY`,
     * `@pi-central/protocol`), and reading it here is reading what is on screen rather than a copy of it. What made a
     * stored default dangerous was having two sources that could disagree; there is now one, and neither end spells it
     * itself.
     *
     * ## Why not "send it on connect"
     *
     * The transport is not listening yet at this point — deliberately, so the first snapshot already contains the
     * restored fleet (`server.ts` restores before `listen`). A connect-time answer could not arrive in time without
     * moving that order and deferring the snapshot, which is a larger change for a worse failure mode: a window that
     * opens to a half-restored rail.
     *
     * ## Three values, all three preserved
     *
     * `undefined` (no opinion, or no readable store) leaves the installation default in charge — the behaviour before
     * this change, so nothing regresses for a reader who never touched the switch. `true` and `false` are the reader
     * overruling it, and `false` is the one that must never be lost: it is why the field is three-valued.
     */
    for (const entry of loaded.sessions) {
      const session = await sessionAt(this.#config, entry.sessionFile);
      if (session === undefined) {
        // Profiles have separate histories. An existing file outside this one is not a deleted file.
        let missing = false;
        try { statSync(entry.sessionFile); } catch (error) {
          missing = (error as NodeJS.ErrnoException).code === "ENOENT";
        }
        if (missing) {
          this.#open.forget(entry.sessionFile);
          report.missingFile.push(entry.sessionFile);
        } else {
          report.unavailable.push({ sessionFile: entry.sessionFile, message: "Not readable in this installation’s configured session history." });
        }
        continue;
      }
      const result = await this.resume(session, {
        mode: entry.mode,
        // Only when the reader has an opinion. Passing `undefined` would be the same statement, but an absent key says
        // it without relying on `resume`'s spread to keep "no opinion" distinct from "no".
        ...(sidecarAnswer === undefined ? {} : { sidecar: sidecarAnswer }),
      });
      if (!result.ok) {
        // The entry survives: `checkResumable`'s refusals include a directory that is not there at
        // the moment — a volume that will remount — and only an explicit stop may forget a session.
        report.unavailable.push({ sessionFile: entry.sessionFile, message: result.message });
        continue;
      }
      report.restored.push(result.session);
    }
    return report;
  }

  /**
   * What this reader said about session browsers, read from the installation's store (issue #316).
   *
   * Three values again, and the middle one is the point: `undefined` means "no opinion" — or a store that could not be
   * read — and leaves the installation's default (`PI_CENTRAL_SIDECAR`) deciding, exactly as before this existed.
   *
   * Read HERE rather than passed in, because the answer belongs to the reader and the installation, not to the call:
   * `restoreOpenSessions` has no argument-to-thread and the entry point should not know a preference key. It is also
   * read ONCE for the whole restore — one file read for a fleet, rather than one per session, and it guarantees every
   * restored session gets the same answer even if the file changes mid-restore.
   *
   * A store that cannot be read is "no opinion" rather than a failure. The alternative is to refuse to reopen the
   * reader's sessions because a preferences file was unreadable, which would trade a total loss for a cosmetic one.
   */
  #readerSidecarAnswer(): boolean | undefined {
    if (this.#config.sidecarOffered !== true) {
      /*
       * No browser to offer means no question to answer. Not passing `false` here is deliberate: `false` is the reader
       * saying no, and a machine that cannot run a browser is not a reader's decision. `#spawn` already refuses a
       * sidecar where the capability is absent, so the value would be inert either way — but recording the difference
       * keeps the field meaning what its comment says.
       */
      return undefined;
    }
    return readPref(this.#config.stateRoot, SIDECAR_PREF_KEY, parseSidecarPref);
  }

  /** The remembered open sessions, for diagnosis and tests. */
  openSessions(): OpenSession[] {
    return this.#open.list();
  }

  /**
   * The sidecar handle a session currently holds, if any.
   *
   * Exported for the one question a test must ask and the UI cannot: "is this session's browser still considered live?"
   * A session can report `sidecarOrigin` from the moment it started, so that field alone cannot tell a browser that is
   * running from one that died before it listened.
   */
  sidecarFor(id: string): SidecarHandle | undefined {
    return this.#sidecars.get(id);
  }

  list(): LiveSession[] {
    return [...this.#sessions.values()];
  }

  get(id: string): LiveSession | undefined {
    return this.#sessions.get(id);
  }

  /**
   * The underlying RPC process, for verification and diagnostics.
   *
   * Exposed so a test can issue a probe through the *model-facing* `bash` tool inside a
   * session (verify-three.ts). Normal product code goes through the typed lifecycle methods
   * above; this is the escape hatch that keeps the harness honest about what it exercises.
   */
  rpcProcess(id: string): RpcProcess | undefined {
    return this.#processes.get(id);
  }

  /**
   * Bring the profile's projection up to date with the host's Pi settings.
   *
   * Reported, never thrown: a refresh that fails leaves a profile that still resolves and a projection
   * that is merely older, and refusing to start a session over that would be the burden this exists to
   * remove. The last report is kept so Settings can say when it ran and what it found.
   */
  #refreshProjection(sandbox: Extract<SandboxInstallation, { kind: "box" }>): ProjectionRefresh | undefined {
    if (!sandbox.boxHome && !existsSync(join(this.#config.stateRoot, "box", sandbox.profile))) {
      // No projection was ever generated for this profile — a hand-written one, most likely. Nothing of
      // Pi Central's to refresh, and writing into a profile it does not own would be worse than silence.
      this.#projection = undefined;
      return undefined;
    }
    const routes = readRoutedProviders(profileFileIn(sandbox.boxHome, this.#config.home, sandbox.profile));
    const report = refreshProjection({
      stateRoot: this.#config.stateRoot,
      name: sandbox.profile,
      agentDir: this.#config.providerAgentDir,
      env: process.env,
      routedProviders: routes.routed,
    });
    this.#projection = { ...report, refreshedAt: new Date().toISOString(), routesUnknown: routes.unreadable };
    return report;
  }

  /** The last projection refresh, for Settings. Absent until a Box session has been prepared. */
  projectionFacts(): (ProjectionRefresh & { refreshedAt: string; routesUnknown: boolean }) | undefined {
    return this.#projection;
  }

  /**
   * Start a new session. When `cwd` is omitted this creates and uses the app-owned default
   * workspace for the new session's id (US-1 with US-3), rather than defaulting to `$HOME`
   * or the orchestrator's own directory.
   */
  async start(request: StartRequest = {}): Promise<StartResult | StartFailure> {
    const mode = request.mode ?? "sandboxed";

    // The id is allocated before the cwd, because a scratch workdir is derived from it.
    const id = `s${++this.#created}`;

    let cwd: string;
    if (request.cwd) {
      cwd = request.cwd;
    } else {
      try {
        cwd = scratchDirFor(this.#config, id);
        // Create it eagerly: composePolicy validates the directory exists, and a scratch
        // session should find an empty workspace waiting rather than a missing path.
        mkdirSync(cwd, { recursive: true });
      } catch (error) {
        return { ok: false, message: (error as Error).message };
      }
    }

    return this.#spawn({
      id,
      cwd,
      mode,
      name: request.name,
      enable: request.enable,
      env: request.env,
      ...(request.sidecarPort === undefined ? {} : { sidecarPort: request.sidecarPort }),
      ...(request.sidecar === undefined ? {} : { sidecar: request.sidecar }),
    });
  }

  /**
   * Resume a historical session in its own recorded directory (US-5).
   *
   * The cwd is validated here, before spawning, because RPC-mode Pi exits `1` on a missing
   * directory rather than prompting (C2). The session's directory is never changed
   * (ADR-0008); an unusable directory is refused, not retargeted.
   */
  async resume(
    session: HistoricalSession,
    options: { mode?: LaunchMode; env?: Record<string, string>; sidecar?: boolean } = {},
  ): Promise<StartResult | StartFailure> {
    const readiness = checkResumable(session);
    if (!readiness.ok) return { ok: false, message: readiness.message };

    const live = this.#findLiveByPath(session.path);
    if (live) return { ok: true, session: live }; // one process per session file (ADR-0004)

    /*
     * NO TRANSCRIPT YET means "start fresh", not "this session does not exist".
     *
     * Pi reports `sessionFile` from `get_state` — the path it WILL write — but creates the file lazily, on the first
     * message. So a session stopped before it was ever prompted has a handle, a cwd and a path, and nothing on disk.
     * Resuming it used to fail with `no such session: <path>`, which reads as a data-loss message for a session the
     * reader had deliberately just stopped: reported as *"when i want to resume a session i have just stoppend, i get an
     * error"*.
     *
     * Nothing is lost by starting fresh — there was never a transcript to resume — and the alternative is a rail entry
     * that can only be deleted. `--session` is withheld in that case, because handing Pi a path that does not exist is
     * exactly what its exit-1-on-missing-session path is for.
     */
    const hasTranscript = existsSync(session.path);

    const id = `s${++this.#created}`;
    const mode = options.mode ?? "sandboxed";
    const spawned = await this.#spawn({
      id,
      cwd: readiness.cwd,
      mode,
      // No name: the session already carries its own, and re-applying one would append a
      // redundant session_info entry to a file we did not create.
      ...(options.env ? { env: options.env } : {}),
      ...(options.sidecar === undefined ? {} : { sidecar: options.sidecar }),
      ...(hasTranscript ? { sessionPath: session.path } : {}),
    });
    // Recorded HERE as well as from `#refreshState`, because reopening a session on the next launch
    // is the whole point of #185, and a resumed session that failed to start must still be
    // remembered — otherwise one bad spawn at startup would quietly shrink the rail on the launch
    // after it. `resume` is the only path that knows the file synchronously.
    // A session with no transcript is remembered under the file Pi reports after it starts, not under `session.path` —
    // otherwise the next launch would try to reopen a path that was never written.
    if (spawned.ok && hasTranscript && this.#rememberOpenSessions) this.#open.remember(session.path, mode);
    return spawned;
  }

  /**
   * The live session using one session file, if any.
   *
   * Public because deleting a transcript has to refuse while a process holds it open (issue #150), and that decision
   * belongs with the component that knows what is running (C3) rather than with the transport.
   */
  listedByFile(sessionPath: string): LiveSession | undefined {
    return this.#findLiveByPath(sessionPath);
  }

  /**
   * The session entry for one file, in ANY state — including `stopped` and `failed`.
   *
   * ## Why this is separate from `listedByFile`
   *
   * `listedByFile` answers "is a PROCESS holding this transcript open", because that is what refusing a delete needs,
   * and it therefore excludes `stopped` and `failed`. Reusing it to answer "do I know this session" was wrong in a way
   * that made a fix dead code: resuming a session the reader had just stopped asked `listedByFile`, got `undefined`,
   * and refused with `no such session` — the exact report — because a stopped session is by definition not running.
   *
   * The two questions are different and now have different names.
   */
  /**
   * Drop a session entry whose transcript has been deleted (issue #150).
   *
   * The FILE is already gone by the time this runs; what remains is a supervisor entry for a file that no longer exists.
   * Left in place it would be re-broadcast in the next snapshot, and the client's "every live session belongs in the
   * roster" effect would restore the row the reader had just deleted.
   *
   * Refused for a session that is still RUNNING. The delete path already refuses that case; this is the second guard,
   * because forgetting a live entry would leave a process writing to a file nothing is tracking, which is the branch
   * point ADR-0004 exists to prevent.
   */
  forgetFile(sessionPath: string): void {
    const entry = this.entryByFile(sessionPath);
    if (entry === undefined) return;
    if (entry.state !== "stopped" && entry.state !== "failed") return;
    this.#sessions.delete(entry.id);
    this.#processes.delete(entry.id);
    this.#open.forget(sessionPath);
  }

  entryByFile(sessionPath: string): LiveSession | undefined {
    for (const session of this.#sessions.values()) {
      if (session.sessionFile === sessionPath) return session;
    }
    return undefined;
  }

  #findLiveByPath(sessionPath: string): LiveSession | undefined {
    for (const session of this.#sessions.values()) {
      if (session.sessionFile === sessionPath && session.state !== "stopped" && session.state !== "failed") {
        return session;
      }
    }
    return undefined;
  }

  /**
   * Re-spawn a session that failed, in the directory it already had (issue #11).
   *
   * ## Why this is not "stop, then start"
   *
   * The reader is asking for THIS session to try again. A client-side stop+start would put a second row in
   * the rail beside the failed one, and the roster (keyed by session file) would then have two live entries
   * pointing at one conversation. Reusing the id keeps the row where the reader put it.
   *
   * ## Refusals, all before anything is spawned
   *
   * - **Not failed** → refused. A silent restart is how a crash loop hides itself, and a running session is
   *   not broken.
   * - **Directory gone or unreadable** → refused with the reason, for the same purpose `resume` refuses: RPC
   *   Pi exits 1 on a missing directory rather than prompting (C2), so re-spawning would produce a second
   *   failure that says less than the first.
   *
   * ## What is preserved
   *
   * `previousError` holds the last failure. Clearing `error` is what makes the retry a retry — the composer
   * becomes usable again — but erasing the evidence would leave a reader unable to compare attempts.
   */
  async retry(id: string): Promise<StartResult | StartFailure> {
    const existing = this.#sessions.get(id);
    if (existing === undefined) return { ok: false, message: `no such session: ${id}` };
    const refusal = retryRefusal(existing);
    if (refusal !== undefined) return { ok: false, message: refusal };

    // Dispose the old process before spawning a replacement under the same id, so the map cannot end up
    // holding a dead RpcProcess while a new one runs.
    const previous = this.#processes.get(id);
    this.#processes.delete(id);
    // `stop()` on a process that already exited is the cheap case; awaiting it means the replacement cannot
    // race the old one for the same session file.
    await previous?.stop().catch(() => undefined);

    return await this.#spawn({
      id,
      cwd: existing.cwd,
      mode: existing.mode,
      /*
       * No `--name` when the session already has a file.
       *
       * `resume` makes the same choice for the same reason: the session carries its own name, and re-applying
       * one appends a redundant `session_info` record to a file we did not create. A retry of a session that
       * already wrote records is exactly that case. When there is no file yet the name is still needed, so it
       * is passed only then.
       */
      ...(existing.sessionFile === undefined ? { name: existing.name } : {}),
      sessionPath: existing.sessionFile,
      previousError: existing.error ?? existing.previousError,
      // `enable` and `env` are not part of `LiveSession`, so a retry cannot reproduce logins granted per
      // spawn. Stated here rather than silently lost: a retried session may come back with fewer
      // capabilities than the original, which is visible in the composer when a credential is missing.
    });
  }

  /**
   * Spawn a session, which now has to WAIT for its sidecar to bind.
   *
   * `async` because the browser's MCP config names a port the kernel assigns: the file cannot be written until the
   * child announces it, and the argv cannot carry `--mcp-config` until the file exists. Everything else about this
   * function was already effectively asynchronous (it spawns a process and wires event handlers); the return type
   * is what changed.
   */
  async #spawn(input: {
    id: string;
    cwd: string;
    mode: LaunchMode;
    name?: string | undefined;
    enable?: string[] | undefined;
    env?: Record<string, string> | undefined;
    sessionPath?: string | undefined;
    previousError?: string | undefined;
    /** Per-session override (ADR-0015): a number pins the port, `null` opts out entirely. */
    sidecarPort?: number | null;
    /** Per-session opt-IN, so a client can turn the browser on without a global default. */
    sidecar?: boolean;
  }): Promise<StartResult | StartFailure> {
    // Control messages can carry a value outside the TypeScript union. Never let it skip Box preflight.
    if (input.mode !== "sandboxed" && input.mode !== "direct") {
      return { ok: false, message: "Unknown session launch mode. Use sandboxed or direct." };
    }
    const sandbox = this.#config.sandbox;
    let box: LiveSession["box"];
    if (input.mode === "sandboxed" && sandbox.kind === "box") {
      try {
        /*
         * Refresh the projection BEFORE preflight, so a session launches against what the host's Pi settings
         * say NOW. Box copies these two files into the box at launch, so refreshing after the spawn would
         * serve the launch that just started and not this one.
         *
         * The profile is not touched: `refreshProjection` writes only under the state root.
         */
        this.#refreshProjection(sandbox);
        const validation = validateNamedBoxProfile(sandbox, input.cwd);
        if (validation.status === "refused") return { ok: false, message: validation.message };
        box = { profile: sandbox.profile, validation, limits: namedBoxLimits() };
      } catch (error) {
        return { ok: false, message: (error as Error).message };
      }
    }

    // Start the sidecar before composition: the launch needs its bearer token (C15).
    const requestedPort = input.sidecarPort ?? this.#config.sidecarPort;
    const wantsSidecar = input.mode === "sandboxed" && input.sidecarPort !== null && input.sidecar !== false &&
      (requestedPort !== undefined || this.#config.sidecar === true || input.sidecar === true);
    const browserUnsupported = wantsSidecar && !supportsSidecar(sandbox);
    const sidecarPort = wantsSidecar && !browserUnsupported ? requestedPort ?? this.#assignDevPort(input.id) : undefined;
    // WHY there is no sidecar, when the reader asked for one. A spawn failure emitted only a log line, so the session
    // started with no browser and no reason anywhere a reader or an agent would look -- and a measured session spent a
    // whole turn diffing mcp-adapter.json, mcp-cache.json and its own environment to conclude "the sidecar isn't
    // registered", which was true and useless. The message goes on the session's warnings, where the other
    // "this will not work and here is why" facts already live (issues #25, #28).
    const started = sidecarPort === undefined ? undefined : this.#startSidecar(input.id, sidecarPort);
    const sidecarHandle = started?.handle;
    /*
     * Two ways to have no browser after asking for one: the spawn threw, or it started and died before we looked. Both
     * are a FAULT, and both used to be silent to the reader and to the agent.
     *
     * The thrown CAUSE is carried into the warning rather than replaced by "the process could not be spawned". Measured
     * (issue #299): the assembler refuses a sidecar whose interpreter cannot be resolved, and that sentence — naming the
     * interpreter and the PATH searched — is the only thing that tells the reader a Node upgrade is the reason. Swallowing
     * it here would have produced a fixed diagnosis in a log line and a generic one on screen.
     */
    const sidecarFailure = browserUnsupported
      ? "No session browser: the Box profile must load a Pi extension that accepts --mcp-config before the browser can be enabled."
      : started !== undefined && started.handle === undefined
        ? sidecarFailureWarning(started.cause ?? "the process could not be spawned")
        : undefined;

    const env = box !== undefined ? undefined : {
      ...agentRoutingEnv(this.#config.agentRoot),
      ...(input.env ?? {}),
      // The trusted channel (ADR-0010 §3). Absent when there is no sidecar, so nothing references a token that
      // does not exist.
      ...(sidecarHandle === undefined
        ? {}
        : {
            PI_CENTRAL_SIDECAR_TOKEN: sidecarHandle.token,
            PI_CENTRAL_DEV_PORT: String(sidecarHandle.devPort),
          }),
    };

    // Provider-key resolution and the credential route, reported from the configuration that is
    // ACTUALLY in force rather than from an assumption (C13, issue #309).
    //
    // There is no keychain grant to derive any more. What replaces it is a WARNING, and it has to be
    // a warning rather than silence: \`pi\` PREFERS a configured command-key over a route's environment
    // variable, so a session whose configuration resolves a key with \`!security\` starts, reports idle,
    // and cannot think — with nothing said in advance. The grant used to make that work; the warning is
    // what replaces the grant, and it names the repair.
    const providerWarnings = box === undefined ? commandKeyWarnings(inspectProviderAuth(this.#config.providerAgentDir)) : [];

    // Only Safehouse receives a rendered fragment. The named Box profile already carries its policy.
    //
    // The agent root is passed unconditionally (not just when managed): the session is
    // configured with GH_CONFIG_DIR/GIT_CONFIG_GLOBAL inside it, so it must be able to read
    // its own credentials whether Pi Central created the tree or adopted an external one.
    const fragment =
      input.mode === "sandboxed" && sandbox.kind === "safehouse"
        ? renderPolicyFragment({
            agentRoot: this.#config.agentRoot,
            // Only when this session HAS a sidecar: the grant is for the directory holding its mcp.json, and Pi is the
            // process that must read it. Measured failure this prevents: the file existed, the sidecar was answering,
            // and Pi reported "0 servers configured" because the open was denied.
            ...(sidecarHandle === undefined
              ? {}
              : { sidecarConfigDir: join(this.#config.stateRoot, "sidecars", input.id) }),
          })
        : undefined;

    /*
     * Pi Central's own reload command, provisioned into the agent directory and loaded with `--extension` (issue
     * #274, ADR-0015). Written on EVERY spawn so an upgraded Pi Central cannot leave an older copy behind, and
     * deliberately best-effort: an agent tree the reader owns is not Pi Central's to write into (ADR-0010 §5), so
     * a failure here costs the reload control and nothing else — the session still starts.
     */
    // Box owns its agent directory and grants. Do not provision an extension into the host Pi directory for it.
    const reloadExtension = box === undefined ? provisionReloadExtension(this.#config.providerAgentDir) : undefined;

    const spec: SessionSpec = {
      id: input.id,
      cwd: input.cwd,
      mode: input.mode,
      sandbox,
      pi: this.#config.pi,
      ...(reloadExtension === undefined ? {} : { extension: reloadExtension }),
      ...(env === undefined ? {} : { env }),
      ...(box === undefined || sidecarHandle === undefined ? {} : { boxSidecar: sidecarHandle }),
      ...(fragment !== undefined
        ? { policyFragment: fragment, fragmentDir: this.#config.fragmentDir }
        : {}),
      ...(input.enable ? { enable: input.enable } : {}),
      ...(input.name ? { name: input.name } : {}),
    };

    let policy;
    try {
      policy = composePolicy(spec);
    } catch (error) {
      await this.#stopSidecar(input.id);
      return { ok: false, message: (error as Error).message };
    }

    // Can the session USE the credentials it is configured with? (issue #28)
    //
    // Checked here rather than earlier because the honest answer depends on the RENDERED fragment:
    // the C15 defect was a fragment that did not grant what GH_CONFIG_DIR pointed at, and the
    // fragment is the artifact that actually gets applied. Assessment never reads a credential --
    // `readStore` is metadata-only -- and never blocks the session: a session with no identity is
    // still useful for non-credential work.
    const agentWarnings = box !== undefined ? [] : assessAgentCapabilities({
      store: readStore(this.#config.agentRoot, {
        ownership: this.#config.agentRootManaged ? "managed" : "external",
      }),
      sandboxed: input.mode === "sandboxed",
      ...(fragment !== undefined ? { fragment } : {}),
    }).warnings;

    /*
     * A sidecar that died between the spawn and here is NOT a sidecar.
     *
     * The spawn is synchronous and the death is not, so the handle exists either way. Handing it on was the defect: Pi
     * got `--mcp-config` naming a server that would never answer, and the session was told it had a browser. The window
     * is narrow, but a missing browser or bundle dies immediately, which is exactly the case that matters.
     *
     * Read BEFORE the session object, because that object carries `sidecarOrigin` and the warnings.
     */
    const maybeSidecar = this.#sidecars.get(input.id);
    const liveSidecar = maybeSidecar !== undefined && maybeSidecar.failure === undefined ? maybeSidecar : undefined;
    if (maybeSidecar !== undefined && liveSidecar === undefined) {
      this.#sidecars.delete(input.id);
    }

    /*
     * A session that has just spawned is, by construction, current: Pi discovered its resources a moment ago.
     * Recorded HERE because this is the only place that knows the moment — and the toolset check is unusable
     * without it, since "newer than what?" has no answer otherwise (issue #274).
     */
    this.#resourcesLoadedAt.set(input.id, Date.now());

    const session: LiveSession = {
      id: input.id,
      name: input.name?.trim() || handleName(input.id),
      cwd: input.cwd,
      state: "starting",
      mode: input.mode,
      isolation: policy.isolation,
      ...(box === undefined ? {} : { box }),
      /*
       * NOT set from the handle, which exists before the process has proven anything. It is patched in when the sidecar
       * announces its port and removed if it dies first, so "this session has a browser" is a fact about a LISTENING
       * SERVER rather than about a spawn that was attempted.
       *
       * The consequence for the rail: the badge appears a second after the row does, which is the correct order.
       */
      command: describe(policy),
      scratch: isScratch(this.#config, input.cwd),
      messageCount: 0,
      pending: 0,
      contextPercent: null,
      tokensTotal: null,
      cost: null,
      dialogs: [],
      // Policy warnings, credential warnings, and the self-hosting hazard (issues #28, #25).
      // A session that starts and cannot think, or cannot use its own identity, is one failure this
      // surfaces (C13, C15); a session pointed at the checkout Pi Central is running from is
      // another, and it is warned about rather than refused — the user may have a good reason, and
      // the consequences are what they need in order to judge (issue #25).
      warnings: [
        ...policy.warnings,
        ...providerWarnings,
        ...agentWarnings,
        ...(box !== undefined && sidecarHandle !== undefined
          ? ["The Box profile must allow the browser's configuration and connection, and forward its routing variables."]
          : []),
        ...(sidecarFailure === undefined ? [] : [sidecarFailure]),
        ...(ownInstallationWarning(input.cwd, this.#installationRoot) !== undefined
          ? [ownInstallationWarning(input.cwd, this.#installationRoot)!]
          : []),
      ],
      startedAt: Date.now(),
      ...(input.sessionPath ? { sessionFile: input.sessionPath } : {}),
      ...(input.previousError ? { previousError: input.previousError } : {}),
    };
    this.#sessions.set(session.id, session);

    const launch = await this.#buildLaunch(policy.launch, input.sessionPath, liveSidecar, input.cwd);
    // The Inspector must show the same argv, including any options learned from the sidecar.
    session.command = describe({ ...policy, launch });
    const rpc = new RpcProcess(launch);
    this.#processes.set(session.id, rpc);

    rpc.on("record", (record: PiRecord) => this.#onRecord(session.id, record));
    rpc.on("failed", (error: Error) => {
      session.state = "failed";
      session.error = error.message;
      this.#clearCompacting(session.id);
      this.#clearReloading(session.id);
      this.#patch(session.id);
      this.emit("error", session.id, error.message);
    });
    rpc.on("exit", ({ code, signal, stderr }: { code: number | null; signal: string | null; stderr: string }) => {
      if (session.state === "stopped") return;
      session.state = "failed";
      session.error = describeExitFailure(code, signal, stderr, box === undefined ? "pi" : "Strands Box");
      session.dialogs = [];
      this.#clearCompacting(session.id);
      this.#clearReloading(session.id);
      this.#patch(session.id);
      // A session whose Pi died gets no browser either. Without this the sidecar outlives the only thing that
      // could have used it, and a failed session would leak a process until shutdown.
      void this.#stopSidecar(session.id);
      this.emit("error", session.id, session.error);
    });

    rpc.start();
    this.#patch(session.id);
    void this.#refreshState(session.id);
    return { ok: true, session };
  }

  /**
   * Persist a session once its FILE is known (issue #185).
   *
   * Called from the two places that learn it: `#refreshState` (the first `get_state` of a new
   * session, where Pi reports the file it just created) and `retry` of a session that already had
   * one. Recording the Pi Central handle here instead would be the "keyed by handle" mistake
   * `roster.ts` documents: `sN` is per-process, and after a restart it addresses a different
   * conversation.
   *
   * A resumed session is already known — `resume` records it synchronously — so the store's own
   * "nothing changed, no write" check keeps this from writing on every state refresh.
   */
  #rememberSession(session: LiveSession): void {
    if (!this.#rememberOpenSessions) return;
    this.#open.remember(session.sessionFile, session.mode);
  }

  /**
   * A resumed session reopens its file (`--session <path>`); a new session is left to Pi's
   * default naming in its workspace.
   *
   * `--session` is appended after the `--` separator, so it is a *pi* argument, not a
   * safehouse one. The only value interpolated is a path validated to exist by
   * `checkResumable`; the argument shape is fixed.
   */
  /**
   * `cwd` is passed so the instruction can say when a project cannot be served at all (Pi Central's own checkout,
   * where C1 stops its orchestrator). Advisory only: it changes what the agent is told.
   */
  async #buildLaunch(
    launch: LaunchSpec,
    sessionPath: string | undefined,
    sidecar: SidecarHandle | undefined,
    cwd: string,
  ): Promise<LaunchSpec> {
    const extra: string[] = [];
    // BEFORE any subcommand: `pi mcp list --mcp-config X` reports "Unknown option" (Phase 0D measured it,
    // and a probe nearly concluded the flag did not exist because of the ordering).
    //
    // AWAITED, because the config file names the port the sidecar was actually given and does not exist until it
    // announces one. `readyMcpConfigArgs` swallows a dead sidecar, so a browser that failed is simply absent from
    // the argv rather than a path Pi cannot read.
    extra.push(...(await readyMcpConfigArgs(sidecar)));
    // `offered` so a session WITHOUT a browser is told it has none only where the installation could have given it
    // one: on a machine with none configured, a paragraph about a feature the reader never had is noise.
    extra.push(...sidecarPromptArgs(sidecar, cwd, this.#config.sidecarOffered === true));
    if (sessionPath) extra.push("--session", sessionPath);
    return appendPiArgs(launch, extra);
  }

  async #refreshState(id: string): Promise<void> {
    const session = this.#sessions.get(id);
    const rpc = this.#processes.get(id);
    if (!session || !rpc) return;
    try {
      const state = (await rpc.send({ type: "get_state" }, 20_000)) as Record<string, unknown>;
      const model = state.model as { id?: string; provider?: string } | undefined;
      session.model = model?.id;
      session.provider = model?.provider;
      session.thinkingLevel = state.thinkingLevel as string | undefined;
      if (typeof state.sessionFile === "string") session.sessionFile = state.sessionFile;
      // A new session's file only exists after this first `get_state`, which is why the set is
      // written HERE rather than at spawn (issue #185). A no-op once known.
      this.#rememberSession(session);
      // Pi's OWN session id, which is a uuid. Distinct from `session.id`, which is Pi Central's
      // short handle. Both are needed: the handle addresses the process, the uuid identifies the
      // transcript, and showing one under the other's label is a lie about which is which.
      if (typeof state.sessionId === "string" && state.sessionId) session.sessionId = state.sessionId;
      if (typeof state.sessionName === "string" && state.sessionName) session.name = state.sessionName;
      session.messageCount = Number(state.messageCount ?? session.messageCount);
      session.pending = Number(state.pendingMessageCount ?? session.pending);
      // Only leave `starting` if the process is genuinely up and idle or streaming.
      if (session.state === "starting") session.state = state.isStreaming ? "streaming" : "idle";
      session.error = undefined;
      this.#patch(id);
      void this.#refreshStats(id);
      // Load the existing conversation BEFORE anything new arrives.
      void this.#loadTranscript(id);
    } catch (error) {
      session.state = "failed";
      session.error = `${(error as Error).message}${rpc.stderrTail ? `\n${rpc.stderrTail}` : ""}`;
      this.#patch(id);
    }
  }

  /**
   * Fetch a session's conversation from Pi.
   *
   * **Authoritative and current, and nothing is cached.** That is the whole design, and it is a
   * correction: an earlier version fetched once at session start, cached the result, and replayed
   * the cache to every client that connected later. For a session started fresh that cache held
   * the empty conversation from its first instant, so a reconnect REPLACED a correct transcript
   * with an empty one — and a one-shot guard meant it could never recover. The UI then showed
   * "Loading this session's history…" indefinitely, because Pi reported messages that the client
   * would never receive.
   *
   * A cache of a conversation is stale the moment it is taken. Re-fetching costs one sub-
   * millisecond round trip per session per connection, which is a price worth paying for being
   * right.
   *
   * Returns a result rather than throwing, because callers must distinguish "the conversation is
   * empty" from "the conversation could not be read" — the first is fine and the second must not
   * be presented as an eternal spinner.
   */
  async fetchTranscript(
    id: string,
  ): Promise<{ ok: true; messages: unknown[] } | { ok: false; message: string }> {
    const rpc = this.#processes.get(id);
    if (!rpc) return { ok: false, message: "this session is not running" };
    try {
      const data = (await rpc.send({ type: "get_messages" }, 30_000)) as { messages?: unknown[] };
      return {
        ok: true,
        messages: (data?.messages ?? []).filter(
          (message) => typeof message === "object" && message !== null,
        ),
      };
    } catch (error) {
      return { ok: false, message: (error as Error).message };
    }
  }

  /**
   * Load a session's conversation once, when it starts or resumes.
   *
   * **This is the fix for a resumed session showing an empty transcript.** Pi loads a resumed
   * session's history into the model's context but does NOT re-emit it as events, so a UI built
   * only from `record` events shows "No messages yet" for a session with hundreds of messages —
   * which is precisely the case US-5 exists to serve.
   *
   * Re-emitted as `message_end` records rather than through a new event type, so history and a
   * live stream take the SAME code path in the UI reducer. There is one renderer for one
   * conversation; two is how the past and the present end up looking different.
   *
   * The once-only guard covers this automatic path to avoid duplicating the conversation on every
   * state refresh. Clients that connect later call `fetchTranscript` directly instead, so they
   * always get the CURRENT conversation rather than this session's opening state.
   */
  async #loadTranscript(id: string): Promise<void> {
    const session = this.#sessions.get(id);
    if (!session || session.transcriptLoaded) return;

    const result = await this.fetchTranscript(id);
    if (!result.ok) {
      // Deliberately NOT marking the load as done: a transient failure (Pi not ready yet) should
      // be retryable rather than permanently disabling this session's history.
      session.warnings = [
        ...session.warnings,
        `Could not load this session's earlier messages: ${result.message}`,
      ];
      this.emit("transcriptError", id, result.message);
      this.#patch(id);
      return;
    }

    session.transcriptLoaded = true;
    this.emit("transcript", id, result.messages);
  }

  async #refreshStats(id: string): Promise<void> {
    await this.#stats.run(id, async () => {
      // Re-read both each round rather than capturing them: a stop can delete the entry while a refresh is in
      // flight, and asking a reaped process is how a cosmetic read turns into a log of timeouts.
      const session = this.#sessions.get(id);
      const rpc = this.#processes.get(id);
      if (!session || !rpc || !rpc.running) return;
      try {
        applyStats(session, readStats(await rpc.send({ type: "get_session_stats" }, 20_000)));
        this.#patch(id);
      } catch {
        // Stats are still cosmetic in the sense that they must never FAIL a session — but they are no longer
        // cosmetic in when they are read: see the cadence note in `state.ts`.
      }
    });
  }

  #onRecord(id: string, record: PiRecord): void {
    const session = this.#sessions.get(id);
    if (!session) return;

    /*
     * A compaction is tracked from Pi's OWN announcement, so an AUTOMATIC one (overflow or threshold) is guarded
     * exactly like a manual one: a second manual command while either is running would be a second summarization of
     * the same context. The record is also the only place that can clear the mark on a compaction this process did
     * not start, and `compaction_end` arrives for a failure too (`aborted` / `errorMessage`).
     */
    if (record.type === "compaction_start") this.#compacting.add(id);
    if (record.type === "compaction_end") this.#compacting.delete(id);
    session.compacting = this.#isCompacting(id);

    // The decision is pure (state.ts) so it is testable without a spawned process; the
    // supervisor only applies it.
    const effect = interpretRecord(session, record);
    if (effect.dialog) session.dialogs.push(effect.dialog);
    if (effect.patch) Object.assign(session, effect.patch);
    if (effect.refreshStats) void this.#refreshStats(id);

    this.emit("record", id, record);
    // The queued TEXTS come from the record, not from `LiveSession.pending` (which is only a
    // count). Pi sends the whole queue on every `queue_update`, so this is a full replacement
    // rather than a reconstruction — see the `queue` event's comment.
    if (record.type === "queue_update") {
      this.emit(
        "queue",
        id,
        asTextArray(record.steering),
        asTextArray(record.followUp),
      );
    }
    this.#patch(id);
  }

  answerDialog(
    id: string,
    dialogId: string,
    answer: { value: string } | { confirmed: boolean } | { cancelled: true },
  ): void {
    const session = this.#sessions.get(id);
    const rpc = this.#processes.get(id);
    if (!session || !rpc) return;

    const payload: Record<string, unknown> = { type: "extension_ui_response", id: dialogId };
    if ("cancelled" in answer) payload.cancelled = true;
    else if ("confirmed" in answer) payload.confirmed = answer.confirmed;
    else payload.value = answer.value;

    rpc.write(payload);
    session.dialogs = session.dialogs.filter((dialog) => dialog.id !== dialogId);
    if (session.dialogs.length === 0 && session.state === "awaiting-approval") session.state = "idle";
    this.#patch(id);
  }

  /**
   * Send a prompt. The command shape is closed; the message and its images are the only free values.
   *
   * `behavior` decides what a message means mid-run, and it is the caller's choice rather than
   * this method's: Pi REJECTS a streaming `prompt` with no `streamingBehavior` (`"Agent is
   * already processing. Specify streamingBehavior ('steer' or 'followUp')"`), so defaulting it
   * silently would decide for the user something the composer is there to ask (issue #3). When
   * idle there is nothing to steer into, so the flag is dropped rather than sent.
   *
   * `images` arrive ALREADY VALIDATED (`prompt-images.ts`) and are mapped to Pi's shape here — the one
   * place a control becomes Pi's stdin, which is the right place for the spelling to change. Pi wants
   * `{ type: "image", data, mimeType }`; the wire carries `{ mediaType, data }` because `type` is the
   * discriminant of every record on that wire and reusing it inside a payload makes a log ambiguous.
   */
  async prompt(
    id: string,
    message: string,
    behavior?: "steer" | "followUp",
    images: readonly AcceptedImage[] = [],
  ): Promise<void> {
    const rpc = this.#processes.get(id);
    const session = this.#sessions.get(id);
    if (!rpc || !session) throw new Error(`no such session: ${id}`);

    /*
     * Omitted rather than sent empty, because Pi distinguishes the two: `images: []` is a field asserting "this message
     * has no images", while an absent field is a message that was never about images. Only the second is true for the
     * overwhelming majority of prompts, and a provider request should not carry a claim it need not make.
     */
    /*
     * An image-only prompt gets a stated message rather than an empty one.
     *
     * Pi accepts `message: ""` with images and builds `[{type:"text", text:""}, ...images]`, which every provider then
     * receives as an empty text block beside the picture. Measured against the real flow: the model answers, but the
     * session file records a turn whose text is nothing, and a reader scrolling back sees an image with no words around
     * it. One sentence saying what the message is costs nothing and makes the transcript legible later.
     *
     * The composer's placeholder says the same thing, so this is not inventing an instruction — it is recording the one
     * the reader was typing under. It is applied HERE rather than in the browser so a transcript written by any client
     * (or by `pi-central run --prompt`) stays readable.
     */
    const text = message.trim().length === 0 && images.length > 0 ? EMPTY_PROMPT_WITH_IMAGES : message;
    const withImages = images.length > 0
      ? { images: images.map((image) => ({ type: "image" as const, data: image.data, mimeType: image.mediaType })) }
      : {};

    if (session.state === "streaming") {
      await rpc.send(
        { type: "prompt", message: text, streamingBehavior: behavior ?? "followUp", ...withImages },
        60_000,
      );
    } else {
      await rpc.send({ type: "prompt", message: text, ...withImages }, 60_000);
    }
  }

  /**
   * Empty Pi's queue, and optionally stop the run, in that order.
   *
   * **The order is the whole point.** Pi's `clear_queue` returns the queued texts, so clearing
   * first is what makes them recoverable: abort-then-clear would let the run settle and, in the
   * window before the queue was emptied, Pi could begin delivering a queued message as a real
   * turn. Clearing first removes the queue before anything else can act on it, and the returned
   * texts are broadcast so the composer restores exactly what was removed instead of guessing.
   *
   * `abort` is sent directly rather than via `this.abort` so the pair cannot be reordered by a
   * later refactor.
   *
   * Returns the cleared texts, so a caller that wants them does not have to wait for the event.
   */
  async clearQueue(id: string, andStop: boolean): Promise<{ steering: string[]; followUp: string[] }> {
    const rpc = this.#processes.get(id);
    if (!rpc) throw new Error(`no such session: ${id}`);
    const result = await clearQueueVia((command, timeout) => rpc.send(command, timeout), andStop);
    // A SEPARATE event from `queue`, and deliberately so. Pi emits an emptied `queue_update`
    // during `clearQueue` (agent-session.js: `_emitQueueUpdate()`), which already tells the
    // client the queue is now empty. Reporting these texts as the queue would therefore
    // overwrite that empty list with the very messages that were just removed — the queue would
    // appear to still hold them. These texts belong to the composer, not to the queue.
    //
    // Emitted even when both lists are empty, so "nothing was queued" is reported rather than
    // left ambiguous with "the clear failed".
    this.emit("queueCleared", id, result.steering, result.followUp);
    return result;
  }

  async abort(id: string): Promise<void> {
    const rpc = this.#processes.get(id);
    if (rpc) await rpc.send({ type: "abort" }, 30_000);
  }

  async rename(id: string, name: string): Promise<void> {
    const rpc = this.#processes.get(id);
    const session = this.#sessions.get(id);
    if (!rpc || !session) throw new Error(`no such session: ${id}`);
    await rpc.send({ type: "set_session_name", name }, 20_000);
    session.name = name;
    this.#patch(id);
  }

  /**
   * Ask Pi which models this session can use.
   *
   * Returns a result rather than throwing, for the same reason `fetchTranscript` does: the caller
   * needs "there are none" and "the question failed" to be different events. A list rendered as
   * empty when the command errored would say the session has no models, which is a different and
   * false claim (C14's family).
   */
  async listModels(
    id: string,
  ): Promise<{ ok: true; models: ModelOption[] } | { ok: false; message: string }> {
    const rpc = this.#processes.get(id);
    if (!rpc) return { ok: false, message: "this session is not running" };
    try {
      const data = (await rpc.send({ type: "get_available_models" }, 30_000)) as {
        models?: Record<string, unknown>[];
      };
      // Narrowed here rather than passed through: the picker renders these, and `model.name` may
      // be absent, so the shape is normalized once instead of at every render site.
      const models: ModelOption[] = (data?.models ?? [])
        .filter((model) => typeof model === "object" && model !== null)
        .map((model) => ({
          provider: String(model["provider"] ?? ""),
          id: String(model["id"] ?? ""),
          ...(typeof model["name"] === "string" ? { name: model["name"] } : {}),
          ...(typeof model["reasoning"] === "boolean" ? { reasoning: model["reasoning"] } : {}),
          /*
           * `input` decides whether the composer may offer a paste.
           *
           * Filtered to the two values the wire declares rather than passed through: Pi's catalogue may grow a
           * modality this version does not know, and an unrecognised member would widen the UI's type for a capability
           * nothing here can use. Absent when Pi did not report it — which is "unknown", NOT "text only", and the
           * difference decides whether the affordance is hidden or merely unflagged.
           */
          ...(Array.isArray(model["input"])
            ? {
                input: (model["input"] as unknown[]).filter(
                  (value): value is "text" | "image" => value === "text" || value === "image",
                ),
              }
            : {}),
        }))
        // A model without a provider or an id cannot be selected by `set_model`, which requires
        // both, so offering it would be a control that cannot work.
        .filter((model) => model.provider !== "" && model.id !== "");
      return { ok: true, models };
    } catch (error) {
      return { ok: false, message: (error as Error).message };
    }
  }

  /**
   * Ask Pi which commands this session can be asked to run (issue #326).
   *
   * ## Why a result rather than a throw
   *
   * The same reason `listModels` returns one: the caller must distinguish "this session has no commands" from "the question
   * could not be answered". A list rendered as empty when the round trip failed would tell the reader their agent has
   * nothing to offer, which is a different and false claim (C14's family).
   *
   * ## Why the answer is narrowed here rather than passed through
   *
   * Pi's `sourceInfo` is rich — `path`, `source`, `scope`, `origin`, `baseDir`, and package fields that vary by install —
   * and every consumer of it in this app asks the same three questions: which kind of command, which side of the trust
   * boundary, and which package it came from. Normalising once here keeps the UI from re-deriving that mapping at every
   * render site, and keeps an unrecognised future `scope` from widening the UI's type.
   *
   * An entry with no usable NAME is dropped: `prompt` would send `/` plus nothing, so a row for it would be a control that
   * cannot run. Everything else is kept even when Pi describes it badly — a command that works and reads vaguely is still
   * a command.
   */
  async listCommands(
    id: string,
  ): Promise<{ ok: true; commands: CommandOption[] } | { ok: false; message: string }> {
    const rpc = this.#processes.get(id);
    if (!rpc) return { ok: false, message: "this session is not running" };
    try {
      const data = (await rpc.send({ type: "get_commands" }, 30_000)) as { commands?: unknown[] };
      const commands: CommandOption[] = (Array.isArray(data?.commands) ? data.commands : [])
        .filter((entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null)
        .map((entry): CommandOption => {
          const info =
            typeof entry["sourceInfo"] === "object" && entry["sourceInfo"] !== null
              ? (entry["sourceInfo"] as Record<string, unknown>)
              : {};
          const source = entry["source"];
          return {
            name: String(entry["name"] ?? ""),
            ...(typeof entry["description"] === "string" && entry["description"].length > 0
              ? { description: entry["description"] }
              : {}),
            /*
             * An unrecognised `source` becomes `extension` rather than being dropped.
             *
             * The three values are Pi's own enumeration, so the fallback is unreachable against a Pi this build was
             * compiled against. If it does happen, the row is still a command that runs, and `extension` is the value
             * that makes the UI apply its STRICTEST rule — extension commands are the ones Pi refuses to queue during a
             * run. Guessing the permissive direction would offer a command that errors.
             */
            source:
              source === "prompt" || source === "skill" || source === "extension" ? source : "extension",
            ...(typeof info["scope"] === "string" &&
            (info["scope"] === "user" || info["scope"] === "project" || info["scope"] === "temporary")
              ? { scope: info["scope"] }
              : {}),
            ...(typeof info["source"] === "string" ? { origin: info["source"] } : {}),
            ...(typeof info["path"] === "string" ? { path: info["path"] } : {}),
          };
        })
        .filter((command) => command.name !== "");
      return { ok: true, commands };
    } catch (error) {
      return { ok: false, message: (error as Error).message };
    }
  }

  /**
   * Change a session's model, then re-read the state Pi reports.
   *
   * **The session's fields are not set optimistically.** Pi validates the choice (an unconfigured
   * provider fails with `No API key for <provider>/<model>`), persists it to the transcript, and
   * re-applies the thinking level for the new model. Setting `session.model` from the request
   * would therefore display a change that may not have happened, and would miss the thinking-level
   * adjustment — the two ways this can disagree with Pi.
   *
   * A refusal is thrown, not swallowed: the caller broadcasts it, so it appears as an error naming
   * the reason rather than as a control that silently did nothing.
   */
  async setModel(id: string, provider: string, modelId: string): Promise<void> {
    const rpc = this.#processes.get(id);
    const session = this.#sessions.get(id);
    if (!rpc || !session) throw new Error(`no such session: ${id}`);
    await rpc.send({ type: "set_model", provider, modelId }, 30_000);
    // Re-read rather than assume. `refreshState` also pulls the thinking level the switch applied.
    await this.#refreshState(id);
  }

  /** Which thinking levels the CURRENT model supports. Per-model, so it must be re-read on a switch. */
  async listThinkingLevels(
    id: string,
  ): Promise<{ ok: true; levels: string[] } | { ok: false; message: string }> {
    const rpc = this.#processes.get(id);
    if (!rpc) return { ok: false, message: "this session is not running" };
    try {
      const data = (await rpc.send({ type: "get_available_thinking_levels" }, 30_000)) as {
        levels?: unknown[];
      };
      return { ok: true, levels: (data?.levels ?? []).map((level) => String(level)) };
    } catch (error) {
      return { ok: false, message: (error as Error).message };
    }
  }

  /**
   * Change the thinking level, then re-read the state Pi reports.
   *
   * The same reasoning as `setModel`: Pi may reject a level the model does not support, so the
   * value shown must be the one Pi confirms rather than the one that was asked for.
   */
  async setThinkingLevel(id: string, level: string): Promise<void> {
    const rpc = this.#processes.get(id);
    const session = this.#sessions.get(id);
    if (!rpc || !session) throw new Error(`no such session: ${id}`);
    await rpc.send({ type: "set_thinking_level", level }, 20_000);
    await this.#refreshState(id);
  }

  /**
   * Compact this session's context on request (issue #263).
   *
   * ## Why the guard is the compaction, not the run
   *
   * A second press while a compaction is outstanding is REFUSED here, and the guard is the two sets below rather
   * than `session.state`: compaction can begin on an idle session and `agent_end` does not finish it (C8), so the run
   * state answers a different question. `#compactRequests` covers the window before Pi announces `compaction_start`;
   * `#compacting` covers the window after, including an AUTOMATIC compaction the reader did not ask for.
   *
   * ## Why the send is awaited
   *
   * Pi answers `compact` only after the summary has been generated, with `success: false` and a reason when there is
   * nothing to compact or the provider refuses. Awaiting that answer is what lets a refusal become an `error` event
   * naming the reason, exactly as `setModel` does, instead of a button that appears to work. The timeout is therefore
   * generous: a summary is a model call, not a state read.
   *
   * ## What it deliberately does not do
   *
   * It does not refresh stats, set `idle`, or touch `session.state`. `compaction_end` is the one stats refresh point
   * (`state.ts`), and a compaction is not completion. `contextPercent` becomes `null` when Pi says it is unknown
   * after the compaction, which the meter renders as `—`, never `0%`.
   */
  async compact(id: string): Promise<void> {
    const rpc = this.#processes.get(id);
    const session = this.#sessions.get(id);
    if (!session) throw new Error(`no such session: ${id}`);
    if (!rpc || !rpc.running) {
      throw new Error("this session is not running, so there is nothing to compact");
    }
    if (this.#isCompacting(id)) {
      throw new Error("a compaction is already running for this session");
    }

    this.#compactRequests.add(id);
    session.compacting = true;
    this.#patch(id);
    try {
      await rpc.send({ type: "compact" }, COMPACT_TIMEOUT_MS);
    } finally {
      this.#compactRequests.delete(id);
      // Pi emits `compaction_end` before its response, so this is normally already false. If an event was missed or
      // the command timed out, the ANNOUNCED set still wins: a compaction Pi has not finished stays guarded.
      session.compacting = this.#isCompacting(id);
      this.#patch(id);
    }
  }

  /**
   * Make this session re-read its resources (issue #274).
   *
   * ## Why the mechanism is a command, and not `ctx.reload()` from here
   *
   * This process is not inside Pi. `ctx.reload()` belongs to an extension running in the session's own
   * process, and Pi's RPC surface has no `reload` command — `/reload` is a built-in TUI command, excluded from
   * `get_commands` because it "would not execute if sent via `prompt`" (Pi's `rpc-commands.md`). What IS
   * reachable is an extension-registered command, which `get_commands` returns and `prompt` runs with a `/`
   * prefix. So Pi Central provisions one extension (`reload-extension.ts`, ADR-0015) and sends its name.
   *
   * ## Why the send is awaited, and what its answer means
   *
   * Pi answers `prompt` as soon as the command is accepted, with `disposition: "handled"` for an extension
   * command: no run starts, so `agent_settled` never follows and waiting for one would hang. The reload itself
   * has not finished at that point, so the moment is recorded when the answer arrives — which is slightly late
   * rather than slightly early, and therefore conservative: a file written DURING the reload reads as changed
   * rather than as included, and the safe direction for a staleness claim is to over-report.
   *
   * ## A failure must not read as success
   *
   * `ctx.reload()` can throw, and Pi reports a throwing command handler as an `extension_error` record while the
   * `prompt` response still says `success: true, disposition: "handled"` — measured, not assumed. Reporting that
   * as a successful reload is exactly the "session that has lost its extensions and says nothing" the issue
   * forbids, so the extension errors seen during the call are collected and rethrown here.
   *
   * ## `interrupt`
   *
   * Pi refuses to reload mid-run ("Wait for the current response to finish before reloading"). A reader who
   * asked for the reload anyway has confirmed that the RUN is affected — that is what the confirmation in the
   * UI names — so this aborts first, then reloads. Nothing is aborted unless the caller said so: the default is
   * to refuse with Pi's own sentence, which the UI shows.
   */
  async reload(id: string, options: { interrupt?: boolean } = {}): Promise<void> {
    const rpc = this.#processes.get(id);
    const session = this.#sessions.get(id);
    if (!session) throw new Error(`no such session: ${id}`);
    if (!rpc || !rpc.running) {
      throw new Error("this session is not running, so it has no resources to reload");
    }
    if (this.#reloading.has(id)) throw new Error("a reload is already running for this session");

    this.#reloading.add(id);
    session.reloading = true;
    this.#patch(id);
    const errors: string[] = [];
    /*
     * ONE argument, because this listens to the PROCESS rather than to the supervisor.
     *
     * `RpcProcess` emits `record` with the record alone, while `Supervisor` emits `(id, record)` — a difference
     * that is invisible in the type system (both are `EventEmitter`s) and produced exactly the silent failure this
     * listener exists to prevent: with the supervisor's shape, `sessionId` was the record and `record` was
     * `undefined`, so the handler threw on its first line and a broken reload was reported as a working one.
     */
    const onRecord = (record: PiRecord): void => {
      if (record.type === "extension_error" && String(record.event ?? "") === "command") {
        errors.push(String(record.error ?? "the reload command failed"));
      }
    };
    rpc.on("record", onRecord);
    try {
      if (options.interrupt === true && session.state === "streaming") {
        // Before the reload, never after: Pi refuses a reload while streaming, so the order is not a preference.
        await rpc.send({ type: "abort" }, 30_000);
      }
      const data = (await rpc.send({ type: "prompt", message: `/${RELOAD_COMMAND}` }, RELOAD_TIMEOUT_MS)) as
        | { disposition?: string }
        | undefined;
      /*
       * `started` or `queued` means Pi did NOT run the command — it took the text as a prompt for the model,
       * which happens whenever the extension is not loaded (an agent directory the reader owns and Pi Central
       * could not write into, say). Treating that as a reload would send `/pi-central:reload` to the model as a
       * task and report success. `handled` is the ONLY disposition that means the command ran.
       */
      if (data?.disposition !== "handled") {
        throw new Error(
          `Pi accepted the reload as a prompt rather than running it (disposition: ${String(data?.disposition)}). ` +
            "Pi Central's reload command is not loaded in this session, so nothing was reloaded.",
        );
      }
      if (errors.length > 0) throw new Error(`the reload failed: ${errors.join("; ")}`);
      this.#resourcesLoadedAt.set(id, Date.now());
      // Re-read the state rather than assume: a reload rebinds the extension instances, so the model, the
      // thinking level and the streaming flag are read FRESH from Pi afterwards — the rule `setModel` follows,
      // and for a stronger reason here.
      await this.#refreshState(id);
    } finally {
      rpc.off("record", onRecord);
      this.#reloading.delete(id);
      session.reloading = false;
      this.#patch(id);
    }
  }

  /**
   * What can honestly be said about this session's toolset (issue #274).
   *
   * Synchronous and plain `fs`, at the orchestrator's UID: it reads directory metadata inside the session's
   * OWN cwd and Pi's agent directory, which is the orchestrator's business — the same reasoning as `listFiles`
   * (ADR-0007). No sandbox is involved, and nothing inside a session is asked.
   *
   * A session with no live process is still answered: "is this session stale" is a question about the session,
   * not about its process, and the answer is what tells a reader whether resuming would pick anything new up.
   * `resourcesLoadedAt` is `undefined` in that case, so the freshness is `unknown` rather than a fabricated
   * `unchanged`.
   */
  toolset(id: string): ToolsetStatus {
    const session = this.#sessions.get(id);
    if (!session) throw new Error(`no such session: ${id}`);
    return inspectToolset({
      agentDir: this.#config.providerAgentDir,
      cwd: session.cwd,
      resourcesLoadedAt: this.#resourcesLoadedAt.get(id),
    });
  }

  /** Is a reload outstanding for this session? (issue #274) */
  #isReloading(id: string): boolean {
    return this.#reloading.has(id);
  }

  /** Drop a reload mark for a session that is going away, and say so on its next update. */
  #clearReloading(id: string): void {
    this.#reloading.delete(id);
    const session = this.#sessions.get(id);
    if (session) session.reloading = false;
  }

  /** Is a compaction outstanding for this session? Requests count before Pi announces the start (issue #263). */
  #isCompacting(id: string): boolean {
    return this.#compacting.has(id) || this.#compactRequests.has(id);
  }

  /** Drop both compaction marks for a session that is going away, and say so on its next update. */
  #clearCompacting(id: string): void {
    this.#compacting.delete(id);
    this.#compactRequests.delete(id);
    const session = this.#sessions.get(id);
    if (session) session.compacting = false;
  }

  async stop(id: string): Promise<void> {
    const session = this.#sessions.get(id);
    const rpc = this.#processes.get(id);
    if (!session || !rpc) return;
    session.state = "stopped";
    session.dialogs = [];
    // An EXPLICIT stop is the only thing that forgets a session (issue #185). Shutdown does not —
    // see `stopAll` — because "I am updating Pi Central" and "I am done with this conversation"
    // are different statements, and only the second should empty the rail.
    if (this.#rememberOpenSessions) this.#open.forget(session.sessionFile);
    // A stopped session has no compaction to guard: leaving the mark would refuse the next one after a resume.
    this.#clearCompacting(id);
    // Same for a reload in flight (issue #274): the process is about to answer nothing, and a latch would refuse
    // every reload after the resume.
    this.#clearReloading(id);
    this.#patch(id);
    await this.#stopSidecar(id);
    await rpc.stop();
    this.#processes.delete(id);
  }

  /**
   * Take a session's sidecar down, and forget it.
   *
   * Called from every path that ends a session, because a sidecar outliving its session holds a browser and a
   * port — the failure mode the pipe lifetime exists to prevent. The pipe is the backstop; this is the
   * deliberate half, and both are kept: the pipe covers `kill -9` of this process, which no code here runs for.
   *
   * A stop failure is logged and swallowed. A sidecar already gone is the normal case during shutdown, and
   * refusing to finish a session teardown because its browser had died first would be a worse outcome than a
   * stale log line.
   */
  /**
   * Spawn a session's sidecar, or return `undefined` when it cannot be started.
   *
   * Called BEFORE the session's policy is composed, because the sidecar's bearer token has to reach Pi through
   * the session environment and `composePolicy` derives `--env-pass` from that environment (C15). Composing
   * first would produce a session that could never present the token, and the failure would look like an
   * unreachable server rather than a missing variable.
   *
   * **Eager, deliberately.** A sidecar is a process the ORCHESTRATOR owns (ADR-0018 §1 — it cannot be a child of
   * the session, because Seatbelt does not nest). Starting it at spawn means the tool is simply there when the
   * agent looks; the alternative is a `/reload` dance after writing the config, which teaches the agent that the
   * feature is unreliable. The BROWSER inside stays lazy: `info` answers without launching one.
   *
   * A failure is logged and swallowed. A browser is a capability, not a precondition: the session is still
   * useful without one, and a launch error in the transcript is noise nobody asked for.
   */
  /** Ports assigned to live sessions, which may not be listening yet and so cannot be found by looking. */
  readonly #devPorts = new Map<string, number>();

  #assignDevPort(sessionId: string): number | undefined {
    const port = pickDevPort(sessionId, new Set(this.#devPorts.values()));
    if (port === undefined) {
      this.emit("log", sessionId, "no UI sidecar for this session: every dev port in the assigned range is in use");
      return undefined;
    }
    this.#devPorts.set(sessionId, port);
    return port;
  }

  /**
   * Spawn a session's sidecar, keeping the REASON when it cannot be spawned.
   *
   * The cause is returned rather than only logged, because it is the difference between "the process could not be
   * spawned" and the sentence that names a missing interpreter (issue #299). A refusal here happens before anything is
   * written, so it costs nothing to be specific.
   */
  #startSidecar(sessionId: string, port: number): { handle?: SidecarHandle; cause?: string } {
    try {
      const handle = this.#spawnSidecar({
        sessionId,
        port,
        stateRoot: this.#config.stateRoot,
        safehouse: this.#config.sandbox.kind === "safehouse"
          ? this.#config.sandbox.binary
          : this.#config.sandbox.sidecarSafehouse ?? "safehouse",
        // NODE, not `pi`. The first version passed `config.pi` and started the sidecar with Pi itself, which is
        // not an interpreter for a .ts file: the process died before printing anything and Pi reported only
        // "Connection closed".
        sidecar: resolveSidecarEntry(import.meta.dirname),
        // ...and its interpreter, handed to the assembler rather than used here. `process.execPath` is
        // captured at this process's start and never re-resolved, so a node upgrade that deletes the directory it
        // lived in left every new browser launching a path that was gone (issue #299). `composeSidecarPolicy` now
        // checks it at launch and falls back to a bare `node` through the sidecar's PATH.
        interpreter: process.execPath,
        sidecarArgs: [resolveSidecarEntry(import.meta.dirname)],
        // Read-only access to the sidecar's own code. Without it a source-launched sidecar cannot start at all:
        // the sandbox will not let the interpreter open a script outside its workdir.
        sidecarCodeDir: join(import.meta.dirname, ".."),
        browser: this.#config.browser,
        onLog: (line: string) => this.emit("log", sessionId, line),
      });
      /*
       * The handle is only registered once the sidecar has PROVED it can listen.
       *
       * `spawnSidecar` returns synchronously and the process may already be dying -- a bad browser path, a bind failure,
       * a missing bundle. Registering it regardless meant a session was launched with `--mcp-config` and a bearer token
       * for a server that would never answer, and the failure surfaced much later as a tool error inside the agent, or as
       * silence. Measured: the reader asked a session to screenshot its dev server and the session spent the turn
       * discovering that "the sidecar isn't registered".
       *
       * Async would be cleaner and it would make `#spawn` async, which ripples into the transport and every test. The
       * refusal is instead recorded on the handle and read synchronously below, which is the same answer one tick earlier
       * than an await would give it.
       */
      this.#sidecars.set(sessionId, handle);
      // A `.then` on a promise that can reject is an unhandled rejection when it does: the catch below is the handler,
      // and this must not become a second one that nobody attached to.
      void handle.ready.then(
        () => {
          const session = this.#sessions.get(sessionId);
          if (session === undefined) return;
          session.sidecarOrigin = handle.origin;
          this.#patch(sessionId);
        },
        () => {
          /* handled below */
        },
      );
      void handle.ready.catch((error: unknown) => {
        handle.failure = (error as Error).message;
        // Drop it, so the map does not keep claiming a browser that is not there. Identity-checked because a stop racing
        // this would already have removed it, and re-adding is not possible but deleting someone else's handle is.
        if (this.#sidecars.get(sessionId) === handle) this.#sidecars.delete(sessionId);
        // The state goes too: a directory with a fragment, a token and a profile for a process that never ran is noise
        // left on disk, and `removeSidecarState` is already the one place that knows how to clear it.
        removeSidecarState(this.#config.stateRoot, sessionId);
        this.emit("log", sessionId, `no UI sidecar for this session: ${(error as Error).message}`);
        // And the READER is told, if the session is already up and nothing has said it yet: the warning written at spawn
        // time could not know this, and two warnings for one absence would read as two faults.
        const session = this.#sessions.get(sessionId);
        if (session !== undefined && !session.warnings.some((w) => w.startsWith("No session browser"))) {
          session.warnings = [...session.warnings, sidecarFailureWarning((error as Error).message)];
          this.#patch(sessionId);
        }
      });
      return { handle };
    } catch (error) {
      this.emit("log", sessionId, `no UI sidecar for this session: ${(error as Error).message}`);
      return { cause: (error as Error).message };
    }
  }

  async #stopSidecar(id: string): Promise<void> {
    const assigned = this.#devPorts.get(id);
    this.#devPorts.delete(id);
    /*
     * The BROWSER first, then the port.
     *
     * `reapDevPort` signals whoever holds the port, and until the sidecar is gone that includes the sidecar's own
     * control socket and its renderer's egress target. Reaping first therefore reaped nothing of the reader's and left
     * the stray server -- measured as a test that passed alone and failed inside the file, because whether the sidecar
     * still held the port depended on how fast it had started.
     */
    const sidecar = this.#sidecars.get(id);
    if (sidecar !== undefined) {
      this.#sidecars.delete(id);
      try {
        await sidecar.stop();
      } catch (error) {
        this.emit("log", id, `sidecar teardown: ${(error as Error).message}`);
      }
    }
    if (assigned !== undefined) {
      const reaped = reapDevPort(assigned);
      if (reaped.length > 0) this.emit("log", id, `stopped ${reaped.length} dev server(s) left on port ${assigned}`);
    }
    // The STATE goes too, not only the process. Measured: a dev install had five session directories under
    // <state>/sidecars/ that nothing would ever read again, each holding a fragment pinning a port and a config naming
    // a token from a previous launch. Only for an assigned port: a hand-configured one is the reader's own.
    if (assigned !== undefined) removeSidecarState(this.#config.stateRoot, id);
  }

  /**
   * Stop every session, WITHOUT forgetting them (issue #185).
   *
   * This is the shutdown path (Ctrl-C, SIGTERM), and the distinction is the whole feature: the next
   * launch reopens what was open. `forget` exists for the one caller that really means "empty the
   * rail" — an explicit stop.
   */
  async stopAll(options: { forget?: boolean } = {}): Promise<void> {
    const ids = [...this.#processes.keys()];
    if (options.forget === true) {
      await Promise.all(ids.map((id) => this.stop(id)));
      return;
    }
    // Stop the processes directly rather than through `stop`, whose contract includes forgetting.
    await Promise.all(
      ids.map(async (id) => {
        const session = this.#sessions.get(id);
        const rpc = this.#processes.get(id);
        if (!session || !rpc) return;
        session.state = "stopped";
        session.dialogs = [];
        this.#clearCompacting(id);
        this.#clearReloading(id);
        this.#patch(id);
        await this.#stopSidecar(id);
        await rpc.stop();
        this.#processes.delete(id);
      }),
    );
  }

  /**
   * List a session's working directory (issue #8, ADR-0007).
   *
   * Synchronous and plain `fs`, at the orchestrator's UID — no sandbox, no RPC round trip. The
   * confinement is the session's own `cwd`, which is why this goes through the supervisor: it is the
   * component that knows what that cwd is, so there is exactly one answer to "what is this session
   * confined to".
   *
   * An unknown session is REFUSED rather than resolved against some other root. Falling back would
   * mean a stale session id browsed a directory that had nothing to do with it.
   */
  listFiles(
    id: string,
    path: string,
    options: { includeHidden?: boolean } = {},
  ): Result<DirListing> {
    const session = this.#sessions.get(id);
    if (!session) {
      return {
        ok: false,
        error: { reason: "not-found", message: `no session ${id}, so there is no working directory to list` },
      };
    }
    return listDirectory(session.cwd, path, options);
  }

  /** Read one text file from a session's working directory, confined the same way. */
  readFile(id: string, path: string): Result<FileContent | ImageContent> {
    const session = this.#sessions.get(id);
    if (!session) {
      return {
        ok: false,
        error: { reason: "not-found", message: `no session ${id}, so there is no working directory to read from` },
      };
    }
    return readFileForDisplay(session.cwd, path);
  }

  /**
   * Select one path from a session's working directory in the platform file manager (ADR-0014).
   *
   * The session lookup is here for the same reason `readFile`'s is: `cwd` has exactly one source, and the
   * action must be confined by the SAME root a read uses. An unknown session is refused rather than resolved
   * against some other root, or a stale id would reveal a directory with no relation to what it named.
   *
   * `onLaunchError` carries the failures that can only be known after the spawn — the binary is missing, or it
   * exited non-zero. They arrive asynchronously, so they cannot be a return value.
   */
  reveal(id: string, path: string, options: RevealOptions = {}): OsActionResult {
    const session = this.#sessions.get(id);
    if (!session) {
      return {
        ok: false,
        error: { reason: "not-found", message: `no session ${id}, so there is no working directory to reveal from` },
      };
    }
    return revealInFileManager(session.cwd, path, options);
  }

  /**
   * Where this Pi Central installation lives, resolved once.
   *
   * Overridable so a test can supply a path rather than depending on where the test file happens to
   * be — the same seam `#config` provides for everything else. `undefined` means the walk could not
   * identify it, in which case no session is warned: an unidentifiable path is not evidence of
   * safety, but a warning on every session would be noise, so the honest report is the absence of a
   * claim. The startup banner says so instead, once.
   */
  #installationRoot: string | undefined;

  setInstallationRoot(path: string | undefined): void {
    this.#installationRoot = path;
  }

  #patch(id: string): void {
    const session = this.#sessions.get(id);
    if (session) this.emit("update", session);
  }
}

/**
 * Explain a session's death in a way a reader can act on.
 *
 * The MOST LIKELY first-run failure is also the least self-explanatory. Seatbelt does not nest
 * (C1), so running the orchestrator inside another sandbox makes `sandbox-exec` fail with EPERM
 * and every session dies the moment it starts. The raw output — `pi exited (code=71)` plus
 * `sandbox_apply: Operation not permitted` — reads like a launcher bug and sends the reader
 * looking in the wrong place, so the diagnosis is attach­ed here, where the evidence is.
 *
 * Exported so the test exercises this function rather than a paraphrase of it, which is the
 * same reason `interpretRecord` is pure.
 */
export function describeExitFailure(
  code: number | null,
  signal: string | null,
  stderr: string,
  processName = "pi",
): string {
  /*
   * ## Two defects fixed here, both reported from a window
   *
   * **1. `code=137, signal=-` does not say what happened.** A shell reports a child killed by a signal as
   * `128 + n` with no signal name, because the wrapper exited rather than the signal propagating. So the most
   * likely deliberate action — someone killing the session's process — produced a message that named a number
   * and nothing else. The signal is decoded from the code, because that is what the reader needs.
   *
   * **2. The cause was buried under startup chatter.** The stderr tail used to be the WHOLE tail, so a session
   * that started fine and ran for a while reported its failure after every extension's banner line — the
   * LiteLLM and nvim-tmux notices, in the case that was reported. `Killed: 9` arrived on the last line of a
   * screenful. The summary now names the reason, and the tail is bounded to its last lines with a count of
   * what was left out, so the evidence survives without the wall.
   */
  const reason = exitReason(code, signal, processName);
  const tail = boundedTail(stderr);
  const base = `${reason}${tail ? `\n${tail}` : ""}`;
  if (processName === "Strands Box" || !/sandbox_apply|Operation not permitted/i.test(stderr)) return base;
  return (
    `${base}\n\n` +
    "This looks like Seatbelt refusing to nest (C1). The orchestrator must run from a plain " +
    "terminal, not inside another sandbox, editor task, or agent harness -- because `safehouse` " +
    "applies its policy with `sandbox-exec`, and that cannot run inside an existing sandbox."
  );
}

export { boundedTail, exitReason };

/**
 * A session with no name of its own is named by its HANDLE, not by its directory.
 *
 * ## Why not the directory name
 *
 * It was the directory name, and it looked like a title somebody chose. Reported from use: *"the new session gets
 * the name of the directory as it seems. I think we should stick to the Undefined session, because otherwise it
 * looks intentional."*
 *
 * That is the same principle #77 settled for generated names — *"a generated name looks chosen"*, which removes the
 * nudge to ever name the session. A directory-derived name is worse than a random one, because it is also
 * **duplicated**: three tasks in one project gave three rows called `pi-central`. With many sessions per directory
 * now the intended workflow (#149), that is three identical labels in the rail, which is the #78 defect arriving
 * from a new direction.
 *
 * The handle is honest — `s12` says "unnamed, and here is which one" — and it is what `nameLabel` in the UI already
 * treats as a placeholder, so the rail shows it as-is rather than mistaking it for a chosen name.
 *
 * The session is NOT nameless, though: Pi titles it from the first message (the `session_info` record
 * `registry.ts` reads back), and `refreshState` adopts that name as soon as it exists. So this label is genuinely
 * provisional, which is exactly what it should look like.
 *
 * Considered and rejected: `"<old session name (n)>"` when starting from an existing session. It reads as a name
 * the user chose, and it inherits a name they may not have chosen either.
 */
export function handleName(id: string): string {
  return id;
}

/**
 * A record's list field as strings.
 *
 * Records are untrusted, so the elements are coerced rather than asserted: a `queue_update` whose
 * `steering` held objects would otherwise reach the composer as `[object Object]` or, worse, be
 * rendered as markup. Nothing is filtered out, because dropping a queued message would make the
 * count and the list disagree in a way the user cannot see.
 */
function asTextArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}

/** The `send` surface `clearQueueVia` needs, so the ordering can be tested without a live Pi. */
export type RpcSend = (command: Command, timeoutMs: number) => Promise<unknown>;

/**
 * Empty Pi's queue, and optionally abort, in the order that makes the texts recoverable.
 *
 * **The order is the whole point, and it is why this is a separate exported function rather than
 * three lines inside `Supervisor#clearQueue`.** Two things go wrong if the abort is sent first:
 *
 *   - Pi's `clear_queue` returns what it removed, so aborting first lets the run settle in the
 *     window before the clear, and Pi may begin delivering one of the queued messages as a real
 *     turn — the user asked for the opposite.
 *   - Any later refactor that reorders the pair would be invisible. Extracted, the order is an
 *     assertion in a test (C13's lesson: a thing that must happen in one order should be
 *     testable in that order).
 *
 * The returned texts are normalised from untrusted record data, so a caller can render them
 * without a second narrowing step.
 */
export async function clearQueueVia(
  send: RpcSend,
  andStop: boolean,
): Promise<{ steering: string[]; followUp: string[] }> {
  const cleared = (await send({ type: "clear_queue" }, 20_000)) as {
    steering?: unknown;
    followUp?: unknown;
  };
  const result = {
    steering: asTextArray(cleared?.steering),
    followUp: asTextArray(cleared?.followUp),
  };
  // Only now, once nothing is left to be delivered.
  if (andStop) await send({ type: "abort" }, 30_000);
  return result;
}


/**
 * The sidecar's entry point, as this installation actually has it.
 *
 * Two modes that cannot share a path. From SOURCE the supervisor sits in `packages/orchestrator/src` and the entry
 * is the `.ts` file beside it. In the PUBLISHED package everything is bundled into `bin/`, and the sidecar is a
 * second bundle there -- the `.ts` sources are not shipped, and Node refuses to strip types under `node_modules`
 * anyway. Before this existed, an installed copy launched a path that did not exist, and the failure was swallowed
 * as "no browser for this session".
 *
 * Resolved by looking, not by a mode flag: a flag is one more thing to set, and a wrong setting would fail as a
 * missing capability rather than as an error. Exported so a test can hold both branches without building a package.
 */
export function resolveSidecarEntry(dir: string): string {
  const source = join(dir, "sidecar.ts");
  return existsSync(source) ? source : join(dir, "pi-central-sidecar.js");
}

/**
 * A warning for every provider key that is resolved by a command reaching the keychain (issue #309).
 *
 * This replaces a GRANT. When the keychain existed, a \`!security\` command-key needed \`SecurityServer\` and
 * a search list, and the fragment granted them; the session worked. Now there is no keychain, so the same
 * configuration produces a session that starts, reports idle, and cannot think — and because \`pi\` prefers a
 * configured command over a route's environment variable, nothing about the setup LOOKS wrong.
 *
 * Silence would be the C13 failure reproduced in the opposite direction: a capability that used to be
 * granted and is now absent, with the reader told nothing. So it is a warning, it names the providers, and
 * it names the repair — move the key to a route or an environment variable.
 */
function commandKeyWarnings(auth: {
  readonly needsKeychain: boolean;
  readonly commandProviders: readonly string[];
  readonly path: string;
}): string[] {
  if (!auth.needsKeychain) return [];
  return [
    `provider keychain access removed: ${auth.commandProviders.join(", ")} in ${auth.path} ` +
      `resolves a key by running a command that reads the keychain. A session is no longer granted a ` +
      `keychain (issue #309), so this session will start, report idle, and then be unable to reach a ` +
      `model. Move the key to a route or an environment variable.`,
  ];
}
