/**
 * What isolation this machine actually got, and what it does not cover (issue #312).
 *
 * The rule this module exists for is principle 8's: a displayed value that is wrong is a defect, not a
 * cosmetic issue. Here that has a sharp form — the UI must never state a stronger guarantee than the
 * backend provides. So the status is not written by hand at each call site; it is DERIVED from the
 * backend's own declared capabilities, and the things it cannot know are labelled unknown rather than
 * assumed healthy.
 *
 * Two properties are load-bearing and both are tests:
 *
 *   - **A limit is always stated.** A backend that cannot deny a unix socket says so in the readout, in
 *     the same breath as what it does confine. An isolation line that lists only strengths is the
 *     comfortable output and the wrong one.
 *   - **Unknown is not fine.** A capability nobody measured renders as unknown, never as an absence of
 *     problems. The precedent is C13: a keychain nobody had asked about reported as healthy, and every
 *     session started, reported idle, and then could not think.
 *
 * The shape is stable across platforms on purpose: the same keys in the same order, whether the answer
 * comes from Seatbelt or from a mount view. A reader comparing two machines compares values, not layouts.
 */
import type { BoxProfileValidation } from "@pi-central/protocol";
import { BOX_CAPABILITIES } from "./box-capabilities.ts";
import type { BackendCapabilities, SandboxBackend } from "./sandbox-backend.ts";

/** How sure we are of a stated fact. "unknown" is deliberate and distinct from "no". */
export type Confidence = "stated" | "unknown";

/** One thing a reader needs to know, with the honesty about where it came from. */
export interface StatusFact {
  /** A stable key, so the machine-readable form and the prose agree. */
  readonly key: string;
  /** What is true, in a phrase a reader can act on. */
  readonly value: string;
  readonly confidence: Confidence;
}

/** The backend and its limits, as one object. */
export interface BackendStatus {
  /** The backend's own name. Never a nicer name than the backend gives itself. */
  readonly backend: string;
  /** What mechanism confines a session here. */
  readonly mechanism: string;
  /** What the boundary decides, and how. */
  readonly facts: readonly StatusFact[];
  /**
   * Everything this boundary does NOT do, in the backend's own terms.
   *
   * Never empty: a boundary with no stated limit is either perfect or unexamined, and this project has
   * measured enough of them to know which is more likely.
   */
  readonly limits: readonly string[];
  /** True only when every fact is stated. A caller may render it, but must not read it as "safe". */
  readonly complete: boolean;
}

/**
 * The mechanism sentence, derived from the capability enums rather than written out — so a backend cannot
 * have a mechanism sentence that disagrees with the surface it declares.
 */
function mechanismOf(capabilities: BackendCapabilities): string {
  const surface =
    capabilities.policyCovers.read === "view"
      ? "a filesystem view"
      : capabilities.policyCovers.read === "rule"
        ? "a policy of rules"
        : "nothing";
  const binds =
    capabilities.bindsProcesses === "agent-and-its-file-tools"
      ? "the agent's own file tools"
      : "only shells the session starts";
  return "confines " + binds + " through " + surface;
}

function socketLimits(capabilities: BackendCapabilities): string[] {
  return capabilities.socketForbid === "refused"
    ? ["A unix socket cannot be denied by a Box policy rule. This includes an ssh-agent socket if the profile exposes it."]
    : [];
}

export function namedBoxLimits(): string[] {
  return [
    ...socketLimits(BOX_CAPABILITIES),
    "Pi Central does not render or narrow the operator's profile. Box validation resolves it; it does not test a running session.",
  ];
}

export function describeNamedBox(profile: string, validation: BoxProfileValidation, platform: string): BackendStatus {
  return {
    backend: "Strands Box",
    mechanism: "operator-owned named profile, enforced by Box",
    facts: [
      { key: "profile", value: profile, confidence: "stated" },
      { key: "validation", value: `${validation.status}: ${validation.message}`, confidence: "stated" },
      { key: "platform", value: platform, confidence: "stated" },
    ],
    limits: namedBoxLimits(),
    complete: true,
  };
}

/** Everything this backend cannot do, stated rather than left to be discovered. */
export function limitsOf(capabilities: BackendCapabilities): string[] {
  const limits = socketLimits(capabilities);
  if (capabilities.policyCovers.metadata === "nothing") {
    limits.push(
      "File metadata is not a separate operation. A rule cannot forbid listing a directory while " +
        "permitting a read of it, or the reverse.",
    );
  }
  if (capabilities.mayExecuteBeyondItsView) {
    limits.push(
      "Execution is not narrowed by any rule: the session may run any binary its view lets it read. What " +
        "confines the executor is the view, not a list of permitted programs.",
    );
  } else {
    limits.push(
      "Execution is confined by the view rather than by a list. A program the view does not grant cannot " +
        "run; and a system directory cannot be granted as a tree, so an interpreter must be granted by path.",
    );
  }
  if (capabilities.missingPathReads === "invisible") {
    limits.push(
      "A denied path looks ABSENT rather than denied: the error is indistinguishable from a missing file. " +
        "A session told to read one reports that it does not exist, and is right about what it can see.",
    );
  }
  /*
   * Placed before the exec and metadata limits because it is the one a reader meets FIRST: a dev server that
   * will not bind fails before anything else is noticed, and the box records no denial for the refused port.
   * The remedy is `serversInSession`, which lives beside `mayListen` so the two cannot drift apart.
   */
  if (capabilities.mayListen === "agent-only") {
    limits.push(capabilities.serversInSession);
  }
  // The one limit that is a property of the READOUT rather than of the backend.
  limits.push(
    "This readout states what the backend DECLARES. Whether a specific deny is enforced is a measurement, " +
      "and the probe has one per platform, not one per configuration.",
  );
  return limits;
}

/**
 * Build the status for a backend.
 *
 * The extra map carries facts only the caller knows: the profile and its version, whether an overlay
 * applied, the keychain's state, the platform. Each is optional and each renders as unknown when absent,
 * because "nobody asked" must never read as "nothing to report".
 */
export function describeBackend(
  backend: SandboxBackend,
  extra: Readonly<Record<string, string | undefined>> = {},
): BackendStatus {
  const capabilities = backend.capabilities;

  /** A fact whose absence is unknown, not a healthy default. */
  const fact = (key: string, supplied: string | undefined, fallback: string): StatusFact =>
    supplied === undefined || supplied.length === 0
      ? { key, value: fallback, confidence: "unknown" }
      : { key, value: supplied, confidence: "stated" };

  const facts: StatusFact[] = [
    fact("policyCovers.read", capabilities.policyCovers.read === "nothing" ? undefined : capabilities.policyCovers.read, "not stated"),
    fact("policyCovers.write", capabilities.policyCovers.write === "nothing" ? undefined : capabilities.policyCovers.write, "not stated"),
    fact("conflictResolution", capabilities.conflictResolution, "not stated"),
    fact("executeConfinement", capabilities.executeConfinement, "not stated"),
    fact(
      "socketForbid",
      capabilities.socketForbid === "refused" ? "refused: a socket deny is not available" : capabilities.socketForbid,
      "not stated",
    ),
    fact("missingPathReads", capabilities.missingPathReads, "not stated"),
    fact(
      "mayListen",
      capabilities.mayListen === "agent-only" ? "agent-only: a program in the box cannot bind a port" : capabilities.mayListen,
      "not stated",
    ),
    fact(
      "projectConfiguration",
      capabilities.projectConfiguration === "ignored" ? "ignored: a repository cannot widen the boundary" : capabilities.projectConfiguration,
      "not stated",
    ),
    fact("profile", extra["profile"], "unknown: no profile was resolved"),
    fact("overlay", extra["overlay"], "unknown: no overlay status was reported"),
    fact("keychain", extra["keychain"], "unknown: nobody asked whether a provider key needs one"),
    fact("platform", extra["platform"], "unknown: the platform was not reported"),
  ];

  return {
    backend: capabilities.name,
    mechanism: mechanismOf(capabilities),
    facts,
    limits: limitsOf(capabilities),
    complete: facts.every((entry) => entry.confidence === "stated"),
  };
}

/** The readout as a person reads it. */
export function formatStatus(status: BackendStatus): string {
  const lines: string[] = ["backend   " + status.backend, "mechanism " + status.mechanism, "", "what it decides"];
  // The column is derived from the longest key rather than hardcoded: a key that outgrows the padding runs
  // into its own value, which is how 'projectConfigurationignored: …' happened. A readout whose columns
  // collide is a readout a reader has to re-parse by eye.
  const width = Math.max(...status.facts.map((entry) => entry.key.length)) + 2;
  for (const entry of status.facts) {
    const mark = entry.confidence === "unknown" ? "  (UNKNOWN)" : "";
    lines.push("  " + entry.key.padEnd(width) + entry.value + mark);
  }
  lines.push("", "what it does not do");
  for (const limit of status.limits) lines.push("  - " + limit);
  if (!status.complete) {
    lines.push(
      "",
      "SOME FACTS ARE UNKNOWN, and are labelled so rather than assumed healthy. An unknown is a question",
      "nobody asked; it is not an absence of problems.",
    );
  }
  return lines.join("\n");
}

/** The machine-readable form. The same keys as formatStatus, so a reader and a script cannot disagree. */
export function statusJson(status: BackendStatus): Record<string, unknown> {
  return {
    backend: status.backend,
    mechanism: status.mechanism,
    decides: Object.fromEntries(
      status.facts.map((entry) => [entry.key, { value: entry.value, confidence: entry.confidence }]),
    ),
    limits: [...status.limits],
    complete: status.complete,
  };
}
