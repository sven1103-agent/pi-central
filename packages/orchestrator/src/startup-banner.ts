/**
 * The terminal banner printed when Pi Central starts.
 *
 * ## What belongs here by default
 *
 * Only what the reader acts on: the URL to open, how to stop the process, the sandbox backend, and anything that
 * went wrong (a stale UI build, a missing build, sessions that did not come back). Everything that answers
 * "which path / which build / which origins" is a diagnostic and lives behind `--verbose`, because it is only
 * wanted when something is already wrong.
 *
 * ## Two contracts the renderer must not break
 *
 * 1. **The machine line (`PI_CENTRAL_URL=…`) is printed by `server.ts` itself, first, plain and alone.** Launchers
 *    and dev scripts parse it from a pipe; it must never be coloured or prefixed with the logo. This module
 *    deliberately does not render it, so a styling change cannot break the contract.
 * 2. **Colour is a TTY affordance, not content.** Pipes (the desktop shell, tests, log files) get the same text
 *    without ANSI escapes. `NO_COLOR` and `TERM=dumb` disable it even on a TTY.
 *
 * The renderer is split in two because the URL announcement MUST happen before sessions are restored (issue
 * #352 — the desktop launcher kills the process if no URL arrives within ten seconds, and a large restore can
 * take longer). So `renderStartup` runs before restore and `renderRestore` runs after.
 */
import { basename } from "node:path";
import type { RestoreReport } from "./supervisor.ts";

/** The brand green from the UI's `--brand` token, so the terminal and the dashboard agree. */
const BRAND = "\x1b[38;2;63;163;131m";
const ACCENT_TEXT = "\x1b[1;38;2;165;214;255m";
const DIM = "\x1b[38;2;139;148;158m";
const TEXT = "\x1b[38;2;230;237;243m";
const WARN = "\x1b[38;2;227;179;65m";
const OK = "\x1b[38;2;126;231;135m";
const BOLD = "\x1b[1m";
const UNDERLINE = "\x1b[4m";
const RESET = "\x1b[0m";

/**
 * The full product wordmark in block art, split so `PI` can carry the brand green and `CENTRAL` the text
 * colour — the same division as the logo mark and the wordmark in the dashboard. It is the product's name,
 * Pi Central, not the agent it runs.
 */
const LOGO_PI = [
  "██████╗  ██╗",
  "██╔══██╗ ██║",
  "██████╔╝ ██║",
  "██╔═══╝  ██║",
  "██║      ██║",
  "╚═╝      ╚═╝",
];
const LOGO_CENTRAL = [
  " ██████╗ ███████╗ ███╗   ██╗ ████████╗ ██████╗   █████╗  ██╗     ",
  "██╔════╝ ██╔════╝ ████╗  ██║ ╚══██╔══╝ ██╔══██╗ ██╔══██╗ ██║     ",
  "██║      █████╗   ██╔██╗ ██║    ██║    ██████╔╝ ███████║ ██║     ",
  "██║      ██╔══╝   ██║╚██╗██║    ██║    ██╔══██╗ ██╔══██║ ██║     ",
  "╚██████╗ ███████╗ ██║ ╚████║    ██║    ██║  ██║ ██║  ██║ ███████╗",
  " ╚═════╝ ╚══════╝ ╚═╝  ╚═══╝    ╚═╝    ╚═╝  ╚═╝ ╚═╝  ╚═╝ ╚══════╝",
];

export interface BannerStream {
  isTTY?: boolean;
}

/**
 * Whether ANSI styling should be emitted.
 *
 * `FORCE_COLOR` wins over TTY detection (so a pager or CI can ask for it), `NO_COLOR` wins over everything,
 * and `TERM=dumb` is treated as "this terminal cannot render escapes" rather than sending them anyway.
 */
export function supportsColor(stream: BannerStream, env: NodeJS.ProcessEnv): boolean {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  if (env.FORCE_COLOR === "0") return false;
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "") return true;
  if (env.TERM === "dumb") return false;
  return stream.isTTY === true;
}

export interface StartupFacts {
  /** The WebSocket URL; the HTTP URL is derived, but passed separately because the port may be ephemeral. */
  wsUrl: string;
  httpUrl: string;
  sessionsRoot: string;
  workspaceRoot: string;
  origins: string[];
  agentRoot: string;
  agentRootManaged: boolean;
  /** Human phrase for the active backend, without the `sandbox: ` prefix. */
  sandbox: string;
  isolation: "sandboxed" | "direct";
  ownPackageRoot: string;
  installationRoot?: string;
  verifyHint: string;
  /** `null` means `--no-ui`; a string is the directory the UI would be served from. */
  uiDir: string | null;
  uiBuilt: boolean;
  /** `describeBuiltUi` output; only used when the UI is built. */
  builtUi: string;
  /** A stale-build warning, if one was found. */
  staleUi?: string;
  /** True when listening on a non-default port (used for the dev-server hint). */
  nonDefaultPort: boolean;
}

export interface BannerOptions {
  verbose: boolean;
  color: boolean;
}

function paint(color: boolean, code: string, text: string): string {
  return color ? `${code}${text}${RESET}` : text;
}

/** OSC 8 hyperlink, only when styling is on: raw escape sequences in a log file are noise. */
function link(color: boolean, href: string, label: string, code: string): string {
  const painted = paint(color, code, label);
  return color ? `\x1b]8;;${href}\x1b\\${painted}\x1b]8;;\x1b\\` : label;
}

/** The announcement and menu shown before sessions are restored. */
export function renderStartup(facts: StartupFacts, options: BannerOptions): string {
  const { color, verbose } = options;
  const lines: string[] = [];

  const piWidth = Math.max(...LOGO_PI.map((line) => line.length));
  for (let i = 0; i < LOGO_PI.length; i += 1) {
    const pi = (LOGO_PI[i] ?? "").padEnd(piWidth);
    const central = LOGO_CENTRAL[i] ?? "";
    lines.push(` ${paint(color, BRAND, pi)} ${paint(color, BOLD + TEXT, central)}`);
  }
  lines.push("");

  const url = link(color, facts.httpUrl, facts.httpUrl, ACCENT_TEXT + UNDERLINE);
  lines.push(`  ${paint(color, BRAND + BOLD, "➜")}  ${paint(color, BOLD + TEXT, "Open the app:")}  ${url}`);
  lines.push(`     ${paint(color, DIM, "Press Ctrl-C to stop all sessions and exit.")}`);
  lines.push("");

  lines.push(`  ${paint(color, DIM, "sandbox:")} ${paint(color, TEXT, facts.sandbox)}`);
  // Direct mode is not a diagnostic; it means sessions are not confined and must say so every start.
  if (facts.isolation === "direct") {
    lines.push(`  ${paint(color, WARN, "isolation: direct — sessions are NOT sandboxed")}`);
  }
  lines.push("");

  if (facts.uiDir === null) {
    lines.push(`  ${paint(color, DIM, "UI: not served (--no-ui). Use a dev server, or drop the flag to serve a build.")}`);
    lines.push(...devServerHint(facts, color));
  } else if (facts.uiBuilt) {
    if (facts.staleUi !== undefined) {
      lines.push(`  ${paint(color, WARN, `WARNING: ${facts.staleUi}`)}`);
    }
  } else {
    lines.push(`  ${paint(color, WARN, `No built UI at ${facts.uiDir}`)}`);
    lines.push(`  ${paint(color, TEXT, "Build it with:")}  ${paint(color, ACCENT_TEXT, "npm run ui:build")}`);
    lines.push(`  ${paint(color, DIM, "Or serve the socket only with:  --no-ui  (and run npm run ui:dev)")}`);
    lines.push(...devServerHint(facts, color));
  }

  if (verbose) {
    lines.push(paint(color, DIM, "  Diagnostics"));
    const detail = (label: string, value: string): void => {
      lines.push(`  ${paint(color, DIM, `${label}:`)} ${paint(color, TEXT, value)}`);
    };
    detail("sessions root", facts.sessionsRoot);
    detail("default workspace", facts.workspaceRoot);
    detail(
      "socket accepts these origins",
      `${facts.origins.join(", ")} (plus clients that send none)`,
    );
    detail("agent root", `${facts.agentRoot}${facts.agentRootManaged ? " (managed)" : " (external)"}`);
    detail("isolation", facts.isolation);
    detail("running from", facts.ownPackageRoot);
    detail("verify this install", `${facts.verifyHint}   (see README, "Verify what you installed")`);
    if (facts.installationRoot === undefined) {
      lines.push(
        `  ${paint(color, DIM, "Self-hosting check:")} ${paint(
          color,
          TEXT,
          "could not identify this installation's own directory, so sessions are\n" +
            "  not warned when they point at it. Point a session at a checkout of Pi Central and you may\n" +
            "  still hit the problems in docs/DOGFOODING.md.",
        )}`,
      );
    } else {
      detail("Self-hosting check", `this installation is ${facts.installationRoot}`);
    }
    if (facts.uiDir !== null && facts.uiBuilt) {
      detail("UI directory", facts.uiDir);
      detail("UI build", facts.builtUi);
    }
    lines.push("");
  }

  return lines.join("\n");
}

function devServerHint(facts: StartupFacts, color: boolean): string[] {
  if (facts.nonDefaultPort) {
    return [
      `  ${paint(color, TEXT, "Non-default port. Start the dev UI with:")}`,
      `    ${paint(color, ACCENT_TEXT, `PI_CENTRAL_WS=${facts.wsUrl} npm run ui:dev`)}`,
      "",
    ];
  }
  return [`  ${paint(color, TEXT, "Start the dev UI in another terminal:")}  ${paint(color, ACCENT_TEXT, "npm run ui:dev")}`, ""];
}

/**
 * What the restore did, printed after the restore finishes.
 *
 * Kept out of `renderStartup` because of the announcement ordering above. Returns an empty string when there is
 * nothing to report — a clean restore that reopened nothing is not news.
 */
export function renderRestore(report: RestoreReport, options: BannerOptions): string {
  const { color, verbose } = options;
  const lines: string[] = [];

  if (report.note !== undefined) {
    lines.push(`  ${paint(color, WARN, `sessions to restore: ${report.note}`)}`);
  }
  if (report.restored.length > 0) {
    const count = report.restored.length;
    lines.push(
      `  ${paint(color, OK, `reopened ${count} session${count === 1 ? "" : "s"} from the last run`)}`,
    );
  }
  if (report.missingFile.length > 0) {
    const count = report.missingFile.length;
    lines.push(
      `  ${paint(color, DIM, `forgot ${count} session${count === 1 ? "" : "s"} whose file no longer exists`)}`,
    );
    if (verbose) for (const file of report.missingFile) lines.push(`    ${paint(color, DIM, file)}`);
  }
  if (report.outsideHistory.length > 0) {
    const count = report.outsideHistory.length;
    lines.push(
      `  ${paint(
        color,
        DIM,
        `forgot ${count} session${count === 1 ? "" : "s"} from another installation's session history`,
      )}`,
    );
    if (verbose) for (const file of report.outsideHistory) lines.push(`    ${paint(color, DIM, file)}`);
  }
  for (const unavailable of report.unavailable) {
    const [first = ""] = unavailable.message.split("\n");
    const named = verbose ? unavailable.sessionFile : basename(unavailable.sessionFile);
    lines.push(`  ${paint(color, WARN, `could not reopen ${named}: ${first}`)}`);
    if (verbose) lines.push(`    ${paint(color, DIM, "kept in the list; it will be tried again on the next start")}`);
  }

  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}
