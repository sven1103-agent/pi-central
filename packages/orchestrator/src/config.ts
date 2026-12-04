/**
 * Configuration and the app-owned default workspace (US-3, D-5).
 *
 * The whole point of US-3: "start without a path" must not silently default to `$HOME` or
 * the orchestrator's cwd, because the sandbox grants read/write to the directory it names.
 *
 * D-5 therefore constrains the location. The default workspace must NOT be inside:
 *
 *   - `$HOME` proper        safehouse's base profile grants parts of the home tree
 *   - `/tmp`, `/var/folders` safehouse grants these GLOBALLY (any session can read them)
 *   - `~/.pi`               granted read/write to every session (C6)
 *
 * A scratch directory under any of those would make its "isolation" a fiction: a second
 * session's policy would reach it regardless of the per-session workdir grant.
 *
 * `~/.local/share/pi-central/workspaces/` satisfies D-5: it is under `$HOME` as a path but
 * is not granted by any base profile, and it is not a tmp or agent dir.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { resolveInstallationRoot } from "./installation-root.ts";
import { isAbsolute, join, resolve, sep } from "node:path";
import { looksLikeAgentTree } from "./agent-store.ts";
import type { SandboxChoice } from "@pi-central/protocol";
import { boxSearchPath, freshSandboxInstallation, hasHostExecutable, isNamedBoxProfile, readSandboxChoice } from "./sandbox-choice.ts";

export const DEFAULT_BOX_PROFILE = "pi-central";

export type SandboxInstallation =
  | { readonly kind: "safehouse"; readonly binary: string }
  | {
      readonly kind: "box";
      readonly binary: string;
      readonly profile: string;
      readonly boxHome?: string;
      readonly sidecarSafehouse?: string;
      /** The operator confirms the profile loads a Pi extension that accepts --mcp-config. */
      readonly sidecar?: boolean;
    };

export interface SandboxSelectionConfig {
  readonly source: "default" | "saved" | "environment";
  readonly saved?: SandboxChoice;
  readonly box?: Extract<SandboxInstallation, { kind: "box" }>;
  readonly required: boolean;
  readonly canKeepSafehouse: boolean;
}

export function bootSandbox(stateRoot: string, env = process.env, platform: NodeJS.Platform = process.platform): {
  sandbox: SandboxInstallation;
  selection: SandboxSelectionConfig;
} {
  const overridden = env.PI_CENTRAL_SANDBOX !== undefined || env.PI_CENTRAL_BOX_PROFILE !== undefined;
  let saved: SandboxChoice | undefined;
  if (!overridden) saved = readSandboxChoice(stateRoot);
  else {
    // An explicit override must still work if the on-disk choice needs repair.
    try { saved = readSandboxChoice(stateRoot); } catch { /* ignored for this launch */ }
  }
  const sandbox = resolveSandboxInstallation(overridden || saved === undefined ? env : {
    ...env,
    PI_CENTRAL_SANDBOX: saved.kind,
    PI_CENTRAL_BOX_PROFILE: saved.kind === "box" ? saved.profile : undefined,
    BOX_HOME: saved.kind === "box" ? saved.boxHome ?? env.BOX_HOME : env.BOX_HOME,
  });
  const source = overridden ? "environment" : saved === undefined ? "default" : "saved";
  let box: SandboxSelectionConfig["box"];
  if (!overridden && (platform === "darwin" || platform === "linux")) {
    const binary = env.PI_CENTRAL_BOX ?? "box";
    if ((isAbsolute(binary) || /^[a-z0-9_][a-z0-9_.-]*$/i.test(binary)) && hasHostExecutable(binary, boxSearchPath(env))) {
      const candidate = resolveSandboxInstallation({ ...env, PI_CENTRAL_SANDBOX: "box",
        BOX_HOME: sandbox.kind === "box" ? sandbox.boxHome ?? env.BOX_HOME : env.BOX_HOME });
      if (candidate.kind === "box") box = candidate;
    }
  }
  /*
   * Whether the reader can go BACK to Safehouse, which is not the same as whether Safehouse is running now.
   *
   * This used to test `sandbox.kind === "safehouse"`, so the moment an installation chose Box the answer
   * became false — and "Keep using Safehouse instead" disappeared from the screen of the one reader who might
   * need it: the one whose Box setup has just stopped working. That is a lock-out, and it is the exact shape
   * of the question this flag exists to answer. An escape hatch you can only reach while you do not need it
   * is not an escape hatch.
   *
   * The binary name is the resolved one where the launch is already Safehouse, and the default otherwise, so
   * a `PI_CENTRAL_SAFEHOUSE` override is honoured in both directions.
   */
  const safehouseBinary = sandbox.kind === "safehouse" ? sandbox.binary : (env["PI_CENTRAL_SAFEHOUSE"] ?? "safehouse");
  const canKeepSafehouse = platform === "darwin" && hasHostExecutable(safehouseBinary, env.PATH);
  return { sandbox, selection: {
    source,
    ...(saved === undefined ? {} : { saved }),
    ...(box === undefined ? {} : { box }),
    required: source === "default" && box !== undefined && (platform === "linux" || freshSandboxInstallation(stateRoot)),
    canKeepSafehouse,
  } };
}

export function supportsSidecar(sandbox: SandboxInstallation): boolean {
  return sandbox.kind === "safehouse" || sandbox.sidecar === true;
}

export function resolveSandboxInstallation(env: NodeJS.ProcessEnv = process.env): SandboxInstallation {
  const profile = env["PI_CENTRAL_BOX_PROFILE"];
  const kind = env["PI_CENTRAL_SANDBOX"] ?? (profile === undefined ? "safehouse" : "box");
  const safehouse = env["PI_CENTRAL_SAFEHOUSE"] ?? "safehouse";
  if (kind === "safehouse" && profile === undefined) return { kind, binary: safehouse };
  if (kind === "box") {
    const name = profile ?? DEFAULT_BOX_PROFILE;
    assertBoxProfileName(name);
    const binary = env["PI_CENTRAL_BOX"] ?? "box";
    if (!isAbsolute(binary) && !/^[a-z0-9_][a-z0-9_.-]*$/i.test(binary)) {
      throw new Error("PI_CENTRAL_BOX must be an executable name or an absolute path, not a project-relative path.");
    }
    return {
      kind, binary, profile: name, sidecarSafehouse: safehouse,
      ...(env.BOX_HOME === undefined ? {} : { boxHome: resolve(env.BOX_HOME) }),
      ...(env["PI_CENTRAL_BOX_SIDECAR"] === "1" ? { sidecar: true } : {}),
    };
  }
  if (kind === "safehouse") {
    throw new Error("Unset PI_CENTRAL_BOX_PROFILE to select Safehouse.");
  }
  throw new Error("PI_CENTRAL_SANDBOX must be either safehouse or box.");
}

export function assertBoxProfileName(name: string): void {
  // Box also accepts paths here; do not let an installation name become a project-relative policy.
  if (!isNamedBoxProfile(name)) {
    throw new Error("PI_CENTRAL_BOX_PROFILE must be a bare Box profile name, not a path. " +
      "For a Pi Central JSON policy profile, use PI_CENTRAL_POLICY_PROFILE instead.");
  }
}

export interface Config {
  /** Root under which one directory per scratch session is created. */
  workspaceRoot: string;
  /** Where Pi Central keeps its own state (Q7). Never inside ~/.pi. */
  stateRoot: string;
  /** Pi's session store; overridable for tests. */
  sessionsRoot: string;
  /** One backend for every sandboxed session; direct mode is still explicit. */
  readonly sandbox: SandboxInstallation;
  /** A saved choice affects only the next server launch, never the sandbox above. */
  readonly sandboxSelection?: SandboxSelectionConfig;
  /** Pi binary. */
  pi: string;
  /**
   * The agent identity's credential root (ADR-0010).
   *
   * Holds `gh/` (GH_CONFIG_DIR), `gitconfig` (GIT_CONFIG_GLOBAL), and `ssh/`. Either owned by
   * Pi Central (`managed`) or by an external tree the user maintains (`external`), in which
   * case Pi Central reads and verifies but never writes.
   */
  agentRoot: string;
  /**
   * Where rendered policy fragments are written (ADR-0010 §2).
   *
   * Under the state root, so it is outside `~/.pi` (Q7) and outside every session's workdir.
   */
  fragmentDir: string;
  /**
   * Whether Pi Central owns `agentRoot`. When false, credentials are only ever read, and
   * re-import is an explicit action (ADR-0010 §5).
   */
  agentRootManaged: boolean;
  /**
   * The user's home directory.
   *
   * Carried in the config rather than re-derived per use, and sent to the UI so it can render
   * `~/git/x` instead of `/Users/x/git/x`. Every path in the rail and the header is abbreviated
   * with it, which is what makes a list of 20 rows scannable.
   */
  home: string;
  /**
   * Where this Pi Central installation lives, if it could be identified (issue #25).
   *
   * Travels in the snapshot so the UI can warn about it LIVE, as the user types a directory into
   * the sheet — before any session exists to carry the warning. Without it the browser would have to
   * guess, and a guess about "am I pointing at my own checkout?" is exactly the kind of claim the UI
   * is not allowed to invent (C8's family).
   *
   * `undefined` when the walk could not identify it, which is reported as unknown rather than as
   * safe.
   */
  installationRoot: string | undefined;
  /**
   * The agent directory holding Pi's provider configuration (`auth.json`).
   *
   * Usually the same as `agentRoot`, but not necessarily: a session inherits the default
   * `~/.pi/agent` unless `PI_CODING_AGENT_DIR` is set, and Pi's provider `!command`
   * indirections live there. Kept separate so the policy is derived from where the provider
   * configuration **actually** is, rather than from an assumption (C13).
   */
  providerAgentDir: string;
  /**
   * The dev-server port a session's UI sidecar is allowed to reach, or `undefined` for no sidecar
   * (ADR-0015).
   *
   * A **port, not an address**: SBPL cannot express `127.0.0.1:*` at all (measured — "host must be `*` or
   * `localhost`"), so `localhost:<port>` is the only narrow egress rule and one port is all a fragment can
   * pin.
   *
   * There is deliberately **no auto-grant**. An earlier draft granted on "the workdir sniffs as a frontend
   * project", which is C15c's shape: a decision keyed on an input that appears nowhere in the policy. Instead
   * the port is configuration, and absent configuration means the session gets no browser. The product answer
   * is a gate at session creation (offered when the project looks like a dev server), which is a UI slice and
   * not a policy one.
   */
  sidecarPort: number | undefined;
  /**
   * Give every sandboxed session a sidecar, on a dev port Pi Central assigns it (ADR-0018 §14).
   *
   * Optional so existing configurations keep meaning "no sidecar". An explicit `sidecarPort` still wins, which is
   * what a harness or a manual run wants; a single global port is only right for a single session.
   */
  sidecar?: boolean;
  /**
   * Offer the UI sidecar in the session picker, whatever the default is.
   *
   * Separate from `sidecar` because they answer different questions. `sidecar` is the app's default for sessions
   * started from the header; this decides whether a reader CHOOSING a directory is shown the choice at all. A
   * capability nobody can find is not a product, and a capability offered with no way to supply the browser is not
   * either — so the gate is this flag AND a resolved browser.
   */
  sidecarOffered?: boolean;
  /**
   * The browser the sidecar drives, resolved by configuration like `safehouse` and `pi`.
   *
   * Not distributed: a renderer is a host tool, and shipping one would add ~344 MB to a package whose only
   * runtime dependency is `ws`.
   */
  browser: string;
}

/**
 * Choose the agent credential root.
 *
 * Precedence, and why:
 *
 *   1. `PI_CENTRAL_AGENT_ROOT` — explicit always wins, and implies `external` ownership.
 *   2. An existing tree at `~/.agent` — **adopted**, so a machine already set up by
 *      `pi-sandbox-hardening` is imported rather than duplicated. This is the path that makes
 *      an interactive setup and Pi Central share one credential tree instead of drifting
 *      (ADR-0010 §5: one writer per file).
 *   3. A Pi-Central-owned tree under the state root — the fresh-install default.
 *
 * `~/.agent` is checked for a *marker* rather than mere existence: a stray empty directory
 * must not silently become the credential root.
 */
export function resolveAgentRoot(
  stateRoot: string,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): { agentRoot: string; managed: boolean } {
  const explicit = env["PI_CENTRAL_AGENT_ROOT"];
  if (explicit !== undefined && explicit !== "") return { agentRoot: explicit, managed: false };

  const conventional = join(home, ".agent");
  if (looksLikeAgentTree(conventional)) return { agentRoot: conventional, managed: false };

  return { agentRoot: join(stateRoot, "agents", "default"), managed: true };
}

export function resolveSessionsRoot(
  sandbox: SandboxInstallation,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  if (env.PI_SESSIONS_DIR !== undefined) return env.PI_SESSIONS_DIR;
  if (sandbox.kind === "safehouse") return join(home, ".pi", "agent", "sessions");
  // Box puts the agent's named storage directory `agent` inside the storage group `agent`.
  // The @box/pi pack uses that resolved directory as PI_CODING_AGENT_DIR.
  const boxHome = sandbox.boxHome ?? env.BOX_HOME ?? join(home, ".strands", "box");
  return resolve(boxHome, "storage", sandbox.profile, "default", "agent", "agent", "sessions");
}

/** Derive the whole launch configuration before the first session is allowed to start. */
export function configForInitialBox(config: Config, choice: Extract<SandboxChoice, { kind: "box" }>): Config {
  const selection = config.sandboxSelection;
  if (selection?.required !== true || selection.box === undefined) throw new Error("This server has already completed setup.");
  const sandbox = { ...selection.box, profile: choice.profile, ...(choice.boxHome === undefined ? {} : { boxHome: choice.boxHome }) };
  return {
    ...config, sandbox, sessionsRoot: resolveSessionsRoot(sandbox, process.env, config.home),
    sidecarOffered: supportsSidecar(sandbox) && existsSync(config.browser),
    sandboxSelection: {
      source: "saved", saved: choice, required: false, canKeepSafehouse: false,
      box: { ...sandbox, profile: DEFAULT_BOX_PROFILE },
    },
  };
}

export function defaultConfig(): Config {
  const home = homedir();
  const stateRoot = process.env.PI_CENTRAL_STATE ?? join(home, ".config", "pi-central");
  const { agentRoot, managed } = resolveAgentRoot(stateRoot);
  const { sandbox, selection } = bootSandbox(stateRoot);
  return {
    workspaceRoot:
      process.env.PI_CENTRAL_WORKSPACE ?? join(home, ".local", "share", "pi-central", "workspaces"),
    stateRoot,
    sessionsRoot: resolveSessionsRoot(sandbox, process.env, home),
    sandbox,
    sandboxSelection: selection,
    pi: process.env.PI_CENTRAL_PI ?? "pi",
    agentRoot,
    fragmentDir: join(stateRoot, "policy"),
    agentRootManaged: managed,
    home,
    // Where a session actually reads provider configuration. Defaults to Pi's own agent dir,
    // because Pi Central does not currently pass `PI_CODING_AGENT_DIR`; if that changes, this
    // must follow, or the policy would grant keychain access for the wrong location.
    providerAgentDir: process.env.PI_CODING_AGENT_DIR ?? join(home, ".pi", "agent"),
    // Derived from the ORCHESTRATOR's module URL, never from configuration (issue #25): see
    // `installation-root.ts`. `defaultConfig` is the orchestrator's entry point, so resolving here
    // means the answer is the running installation and not whatever a config file claims.
    installationRoot: resolveInstallationRoot(),
    sidecarPort: parsePort(process.env["PI_CENTRAL_SIDECAR_PORT"]),
    // The installation's DEFAULT for new sessions. Off unless the environment asks, because a per-session browser is a
    // process and a port the reader did not ask for. This is only the default: the reader's per-session answer overrides
    // it either way, and the in-app switch can turn it on from a dock launch that inherits no shell environment.
    sidecar: process.env["PI_CENTRAL_SIDECAR"] === "1",
    // CAPABILITY, not a second switch. It was `PI_CENTRAL_SIDECAR === "1"`, which made the env var the only way to offer
    // the feature at all -- so a dock or .app launch, which inherits no shell environment, could never offer it. Measured
    // consequence: the advertised way to run this product was the one way it could not be turned on.
    //
    // The gate is now what the doc comment always claimed: a browser exists to drive. The reader's DEFAULT for new
    // sessions is `sidecar`, which they can set in the app.
    sidecarOffered: supportsSidecar(sandbox) && existsSync(
      process.env["PI_CENTRAL_BROWSER"] ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ),
    browser:
      process.env["PI_CENTRAL_BROWSER"] ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  };
}

/**
 * Read a port from configuration, or `undefined` for no sidecar.
 *
 * A malformed value is `undefined` rather than a throw: the orchestrator must start for a user who typo'd a
 * variable, and "no browser" is a stated state the Inspector can show. A throw here would make a typo a
 * launch failure.
 */
function parsePort(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const port = Number(value);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : undefined;
}

/**
 * Paths the default workspace must not live under (D-5).
 *
 * Two kinds, and conflating them is a bug:
 *
 *   - `exact`   — banned only when the root IS this path. `$HOME` is the case: defaulting
 *                 to `$HOME` itself is the mistake US-3 exists to prevent, but
 *                 `$HOME/.local/share/pi-central` is perfectly fine and is exactly the
 *                 recommended location.
 *   - `subpath` — banned when the root is this path or inside it, because the path is
 *                 recursively readable/writable.
 *
 * Note what is NOT a blanket subpath ban: `$HOME/.local/share`. Safehouse grants it only
 * as a *literal* (directory listing, for traversal) and says so itself:
 *
 *   ;; Intentionally avoid broad RW grants like ~/.cache, ~/Library/Caches,
 *   ;; ~/.local/share, ~/.local/state.
 *
 * The recursive grants that DO exist under `.local/share` are for specific tools (bun, go,
 * uv, gh, …) and are listed individually, because a workspace inside one of those would be
 * reachable by every other session.
 */
const LOCAL_SHARE_TOOLS = [
  "bun", "go", "uv", "gh", "glab-cli", "composer", "pypoetry", "pdm", "hatch",
  "mise", "asdf", "pkgx", "fnm", "pnpm", "aider", "amp", "claude", "cline",
  "cursor-agent", "goose", "kilo", "opencode", "opentui", "containers",
];
const LOCAL_STATE_TOOLS = ["bun", "gh", "uv", "mise", "asdf", "amp", "cline", "kilo", "opencode"];

export function forbiddenWorkspaceRoots(home = homedir()): { exact: string[]; subpath: string[] } {
  return {
    exact: [home],
    subpath: [
      "/tmp",
      "/var/folders",
      "/private/tmp",
      "/private/var/folders",
      join(home, ".pi"), // C6: readable/writable from every session
      join(home, ".cache"),
      join(home, "Library", "Caches"),
      ...LOCAL_SHARE_TOOLS.map((name) => join(home, ".local", "share", name)),
      ...LOCAL_STATE_TOOLS.map((name) => join(home, ".local", "state", name)),
    ],
  };
}

/** True when `child` is `parent` or inside it, compared on resolved paths (not prefixes). */
function contains(parent: string, child: string): boolean {
  const p = resolve(parent);
  const c = resolve(child);
  if (c === p) return true;
  return c.startsWith(p.endsWith(sep) ? p : p + sep);
}

export interface WorkspaceViolation {
  root: string;
  reason: string;
}

/**
 * Validate the workspace root against D-5. Returns violations rather than throwing, so the
 * caller decides whether to refuse or warn.
 *
 * `/tmp` and `/var/folders` are checked as *roots*, but on macOS those are symlinks to
 * `/private/...`, so both spellings are checked.
 */
export function checkWorkspaceRoot(root: string, home = homedir()): WorkspaceViolation[] {
  const resolved = resolve(root);
  const { exact, subpath } = forbiddenWorkspaceRoots(home);
  const violations: WorkspaceViolation[] = [];

  // `$HOME` itself: equality only. `$HOME/.local/share/pi-central` is the recommended
  // location, so a containment test here would reject the very path we suggest.
  for (const path of exact) {
    if (resolve(path) === resolved) {
      violations.push({
        root: path,
        reason: "the default must not be $HOME itself, or a scratch session would hold a policy over the home tree (D-5)",
      });
    }
  }

  for (const path of subpath) {
    if (!contains(path, resolved)) continue;
    const reason =
      path === join(home, ".pi")
        ? "inside ~/.pi, which every sandboxed session can read and write (C6)"
        : contains("/tmp", resolved) || contains("/var/folders", resolved)
          ? `${path} is granted globally by the base safehouse profile (D-5)`
          : `${path} is a recursive read/write grant in the base safehouse profile (D-5)`;
    violations.push({ root: path, reason });
  }
  return violations;
}

/**
 * Pi Central's own folder, which is where a Box profile is checked when the reader named no folder.
 *
 * Exported so the server can report it: the completion screen says where the check ran instead of asking
 * the reader to supply a place for it.
 */
export function boxCheckDirFor(config: Config): string {
  return join(config.stateRoot, "box-profile-check");
}

/** The directory a scratch session gets. One per session, so two never share a policy. */
export function scratchDirFor(config: Config, sessionId: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(sessionId)) {
    throw new Error(`refusing to build a workspace path from an unsafe id: ${JSON.stringify(sessionId)}`);
  }
  return join(config.workspaceRoot, sessionId);
}

/** A session is "scratch" when its cwd is inside the app-owned workspace root. */
export function isScratch(config: Config, cwd: string): boolean {
  return contains(config.workspaceRoot, cwd);
}
