/**
 * The sandbox backend interface (ADR-0020, issue #308).
 *
 * ADR-0020 decided that Pi Central's isolation is *defined as an interface* rather than as Safehouse's
 * command line, and named four parts. This module is parts 2, 3 and 4 in code, and part 1 as a shape:
 *
 *   1. **An argv** — `launch()`: wrap an inner command in the backend's own confinement argv.
 *   2. **A policy whose `forbid` wins regardless of order** — a `forbid` is an exception to a broad
 *      `permit`, never a later `permit`. `FragmentBackend` restates Safehouse's narrower grants at
 *      matching specificity today because SBPL resolves conflicts by *last matching rule*; a backend
 *      that cannot offer the stronger property must say so, and `assessAdmission` refuses it.
 *   3. **What its policy covers, and how it decides what may execute** — `BackendCapabilities`.
 *      "Looks migrated and is open" is the failure this part exists to prevent: Box's policy rules bind
 *      the box's shell and Python while the agent's own file tools follow its filesystem lists, so a
 *      port that wrote denies only in the policy would confine the wrong process (C15c).
 *   4. **Where the policy comes from, and who may widen it** — `sources` in the request, and the
 *      `projectConfiguration` capability. A shipped default may narrow; only an explicit, recorded act
 *      may widen (POLICY.md).
 *
 * ## Why the *declaration* is the deliverable, not a smaller type
 *
 * A boundary can be wrong in two ways and only one of them is visible. An interface with three methods
 * and no statement of coverage compiles against a backend that confines nothing, and the port looks
 * finished. So every property that cannot be witnessed from a call site is a **required** field here:
 * a backend cannot stay silent about what its rules bind, it must pick a word. `assessAdmission`
 * then refuses the answers ADR-0020's admission test rejects — including the one this slice is measured
 * by, a backend that accepts a deny it cannot enforce.
 *
 * ## What this module deliberately does NOT do
 *
 * It is not wired into `composePolicy` yet. `policy.ts` remains the single place a session command line
 * is built (ADR-0002, ADR-0015), and the interface is proven against that guarantee rather than
 * replacing it: `fragment-backend.test.ts` asserts the reference implementation's argv equals
 * `composePolicy`'s for the flags both build. Wiring is #310's, together with the second backend.
 */
import type { LaunchSpec } from "./rpc.ts";

/**
 * The operations a path rule can speak about.
 *
 * `metadata` is separate from `read` because SBPL separates `file-read-metadata` from `file-read*`, and
 * the difference decided a real defect: a session granted only metadata for a directory cannot list its
 * contents (C15a), so the pair is not interchangeable in either direction.
 *
 * `connect` is a **unix socket**, not an address. It is in the same enum on purpose: on macOS a file
 * deny does not cover `connect()` on a socket (C4a, the fragment's SSH-agent block), so a boundary that
 * modelled only files would leave the signing oracle reachable while looking closed.
 */
export type RuleOperation = "read" | "write" | "metadata" | "connect";

/**
 * What a rule is about — a single path, or everything beneath one.
 *
 * There is deliberately **no pattern kind**. A name list or a glob fails open on the next name nobody
 * predicted, which is [C15c]; the directory is the unit. A backend that cannot express a `subpath`
 * refuses it (`UnsupportedRule`) instead of widening it to a prefix, and that refusal is asserted.
 */
export type RuleTarget =
  | { readonly kind: "literal"; readonly path: string }
  | { readonly kind: "subpath"; readonly path: string };

/** One rule. A `forbid` is an exception to any `permit`, and it must win regardless of order. */
export interface PathRule {
  readonly effect: "permit" | "forbid";
  readonly operations: readonly RuleOperation[];
  readonly target: RuleTarget;
}

/**
 * What a backend can say about one file operation.
 *
 * `rule` and `view` are both real answers and they are not the same mechanism: on Linux the deny set is
 * a mount-view overmount, so nothing is path-matched at all and a deny cannot be enumerated wrong,
 * while SBPL is a rule set that can. A backend that answers `nothing` for `read` or `write` is refused
 * admission: it is not a boundary, whatever it is useful for.
 */
export type FileCoverage = "rule" | "view" | "nothing";

/** What a backend states about itself, beyond the call sites. Every field is required; silence is the failure. */
export interface BackendCapabilities {
  /** What to display a reader, e.g. `Safehouse profile + appended SBPL fragment`. */
  readonly name: string;

  /**
   * Which file operations the backend's policy actually decides — the ADR's part 3, first half.
   *
   * `read` and `write` may not be `nothing`: a policy that covers neither is not a confinement.
   */
  readonly policyCovers: {
    readonly read: FileCoverage;
    readonly write: FileCoverage;
    readonly metadata: FileCoverage;
  };

  /**
   * Does a rule bind **the agent's own file tools**, or only a shell the box starts?
   *
   * This is the property Increment 9 must not lose, and the reason it is a required word rather than a
   * comment: a backend that confines in two places (a policy engine plus a filesystem list) confines the
   * process its rules name and nothing else. Only `agent-and-its-file-tools` is admitted.
   */
  readonly bindsProcesses: "agent-and-its-file-tools" | "only-started-shells";

  /**
   * How a conflict between a `permit` and a `forbid` is decided.
   *
   * `forbid-over-permit` is order- and specificity-independent, which removes a real class of defect from
   * the fragment that motivated this interface. `last-matching-rule` is SBPL's semantics and means every
   * deny must be restated at matching specificity; a backend may declare it, and is refused admission
   * for it, because the increment's contract is the stronger property.
   */
  readonly conflictResolution: "forbid-over-permit" | "last-matching-rule";

  /**
   * What happens when a caller writes a deny the backend cannot express.
   *
   * `refused-at-configuration` is the only admitted answer. `ignored-at-run-time` is the defect
   * `check-translation.sh` check 2 records: a validator that accepts a broken policy says nothing about
   * a good one, and a deny that is accepted and dropped looks exactly like one that is enforced.
   */
  readonly unsupportedDeny: "refused-at-configuration" | "ignored-at-run-time";

  /**
   * Is "may run" an **exec list**, or a property of the filesystem view?
   *
   * The two are not interchangeable and the audit answer differs: a list is readable in one file but
   * fails closed on an interpreter nobody predicted; a view cannot be enumerated wrong but its answer
   * must be derived. Measured on the Linux sibling: a boxed agent ran a program it wrote into its own
   * grant and was refused one written outside every grant — provenance, not a list.
   */
  readonly executeConfinement: "exec-list" | "filesystem-provenance";

  /**
   * May the session execute a binary the view does **not** grant?
   *
   * Measured for the reference backend: `safehouse --stdout` emits `(allow process-exec)` for the whole
   * profile (0.13.1), so execution is not narrowed by any rule and a session runs any binary it can read.
   * A backend answering `true` must explain the consequence in `statements`.
   */
  readonly mayExecuteBeyondItsView: boolean;

  /** Can a `connect` forbid become a rule, or is it refused? A backend with no unix-socket action says `refused`. */
  readonly socketForbid: "rule" | "refused";

  /**
   * May a program in the session bind a network port — a dev server, `uvicorn`, a Jupyter kernel?
   *
   * `agent-only` means the sandbox lets the agent's own server listen on ports the policy names and
   * nothing else, so a server a *tool* starts cannot bind. Measured on Box 0.4.1, and Box states it:
   * "A program in a box can't listen on a network port, even on `127.0.0.1`" (`docs/cli/limitations.md`,
   * "Servers in the box"), with `[agent.ingress]` as the one exception — and "a tool such as `uv` or
   * `npm` can't take `ingress`". The box records no denial for the refused port, so the only symptom is
   * the program's own `Operation not permitted`.
   *
   * It is a capability rather than a note because it is the first thing a reader meets and the one thing
   * no profile can widen: no grant makes a bind succeed.
   */
  readonly mayListen: "any-port" | "agent-only";

  /**
   * What a read of a denied path looks like to the session: `EPERM` (denied) or `ENOENT` (invisible).
   *
   * Open in ADR-0020: the Linux measurement established that the connect is REFUSED but not which errno.
   * It belongs here because the two failures are indistinguishable *from inside* a session, and a denied
   * read that looks absent is the shape C12 records.
   */
  readonly missingPathReads: "denied" | "invisible";

  /**
   * What to do instead, when a server cannot be served from inside the boundary.
   *
   * Kept beside `mayListen` so the limit and its remedy cannot drift apart: a backend that narrows one
   * without saying what to do leaves a reader with a boundary they cannot work inside.
   */
  readonly serversInSession: string;

  /**
   * Is a configuration a **project** supplies honoured, or ignored?
   *
   * Silence here lets a repository widen the boundary of everyone who opens it. Measured: Safehouse's
   * `<workdir>/.safehouse` takes `key=value` options and granted a path the fragment never named, three
   * times over, so Pi Central does not pass `--trust-workdir-config` (POLICY.md).
   */
  readonly projectConfiguration: "ignored" | "honoured";

  /**
   * The consequences that do not fit a word, in the backend's own terms.
   *
   * Asserted to be non-empty when `mayExecuteBeyondItsView` is `true`, so a broad exec cannot be declared
   * without being explained. It is otherwise free text: what is checked is presence, never wording.
   */
  readonly statements: readonly string[];
}

/** A confinement request: what a session needs, and what it must not have. */
export interface ConfinementPolicy {
  /** The session's working directory. Rules may name it; nothing outside it is implied. */
  readonly workdir: string;
  /**
   * The user's home, so a backend can express a home-relative rule in its own dialect.
   *
   * Passed rather than read from `process.env` so `confine` stays a pure function of its input, and so a
   * test can name a home that is not the machine's.
   */
  readonly home: string;
  readonly rules: readonly PathRule[];
}

/** A rendered policy. Opaque to the caller: only the backend that produced it can interpret it. */
export interface RenderedConfinement {
  /** The policy text, in the backend's dialect. */
  readonly text: string;
  /** The dialect's name, for a diagnostic that must say what it is looking at. */
  readonly dialect: string;
  /**
   * The absolute paths this artifact forbids, as data.
   *
   * Optional, and it exists because checking the TEXT for a path is a guess about spelling. Box spells a
   * path under the operator home `~/.ssh` and REFUSES an absolute one with that meaning, so a substring
   * search for `/home/u/.ssh` reports "accepted and dropped" against a policy that denies it correctly —
   * a false accusation in the one check whose whole job is catching a silent drop.
   *
   * A backend that has a cleaner answer than text should give it. Admission prefers this when present and
   * falls back to the text otherwise, so a backend is never penalised for a dialect the interface does not
   * know how to read.
   */
  readonly forbids?: readonly string[];
}

/** Wrap an inner command in the backend's confinement argv. */
export interface LaunchRequest {
  /** The command to confine — the session's own argv, composed by `policy.ts`, not by the backend. */
  readonly inner: { readonly command: string; readonly args: readonly string[] };
  /** The path `materialize()` returned for this session's confinement. */
  readonly policy: string;
  readonly workdir: string;
  /**
   * Environment names that must survive into the session, by name.
   *
   * Load-bearing rather than decorative (C15): a backend that runs the session under `env -i` delivers a
   * variable only when it is requested by name, so a name omitted here is dropped silently and the
   * failure looks like an unreachable server, not like a missing argument.
   */
  readonly deliver: readonly string[];
}

export interface LaunchArgv {
  readonly command: string;
  readonly args: string[];
}

/**
 * What a second backend must implement.
 *
 * Three members, and the smallness is the point: the boundary is a policy text, a place to put it, and a
 * wrapper argv. Everything a backend cannot do is stated in `capabilities` and refused by
 * `assessAdmission`, rather than being discovered as a session that started and did nothing.
 */
export interface SandboxBackend {
  readonly capabilities: BackendCapabilities;
  /**
   * Render the policy. **Pure**: it writes nothing and starts nothing, so `assessAdmission` can probe a
   * backend without leaving artifacts behind.
   *
   * @throws UnsupportedRule when a rule cannot be expressed. Accepting and dropping it is the one thing
   *   this method may not do.
   */
  confine(policy: ConfinementPolicy): RenderedConfinement;
  /** Write the rendered policy where the backend will read it, returning its path. Mode is the backend's business. */
  materialize(rendered: RenderedConfinement, dir: string, id: string): string;
  /** Wrap the inner command. */
  launch(request: LaunchRequest): LaunchArgv;
}

/** A rule the backend cannot express. Thrown at configuration time, never swallowed. */
export class UnsupportedRule extends Error {
  readonly rule: PathRule;
  constructor(rule: PathRule, reason: string) {
    super(
      `this sandbox backend cannot express a ${rule.effect} of ${rule.operations.join("+")} on ` +
        `${rule.target.kind} ${JSON.stringify(rule.target.path)}: ${reason}`,
    );
    this.name = "UnsupportedRule";
    this.rule = rule;
  }
}

/** One way a backend fails ADR-0020's admission test. */
export interface AdmissionProblem {
  /** The requirement, in the ADR's words, so a reader can find the row. */
  readonly requirement: string;
  /** What this backend answered, and why that is refused. */
  readonly detail: string;
}

/** Thrown by `admit`. Carries every problem, because a backend usually fails more than one row. */
export class BackendRejectedError extends Error {
  readonly problems: readonly AdmissionProblem[];
  constructor(name: string, problems: readonly AdmissionProblem[]) {
    super(
      `${name} does not admit as a sandbox backend, by ADR-0020's admission test:\n` +
        problems.map((problem) => `  - ${problem.requirement}: ${problem.detail}`).join("\n"),
    );
    this.name = "BackendRejectedError";
    this.problems = problems;
  }
}

/**
 * A synthetic policy for the behavioural half of admission: no real path is touched.
 *
 * Every target is a **literal**, deliberately. The probe asks one question — "does a deny the backend
 * accepts reach the artifact it renders?" — and a `subpath` target would ask a second one about whether
 * the backend supports trees at all. A backend that takes exact paths only is narrower, and legitimate;
 * a probe that used a subpath would refuse it for the wrong reason and report a disagreement between
 * declaration and code where there is none. Tree support is not a row of the admission test.
 */
const PROBE_HOME = "/admission-probe/home";
const PROBE_DENIED = `${PROBE_HOME}/.ssh`;
/**
 * The probe's socket path, deliberately free of regex metacharacters.
 *
 * The admission contract is that the rendered policy NAMES the path, and a backend whose dialect quotes or
 * escapes (SBPL's `path-regex` does) would fail a substring match on a dotted path for the right reason but
 * with a misleading verdict. How a dialect escapes is that backend's own test — this one is the interface's,
 * and it asks only whether the deny reached the artifact.
 */
const PROBE_SOCKET = "/admission-probe/sockets/agent-sock";
const PROBE_RULES: readonly PathRule[] = [
  { effect: "permit", operations: ["read", "write"], target: { kind: "literal", path: "/admission-probe/work" } },
  { effect: "forbid", operations: ["read", "write"], target: { kind: "literal", path: PROBE_DENIED } },
];

/**
 * Judge a backend against ADR-0020's admission test.
 *
 * Two halves, and both are needed. The **declaration** half reads `capabilities` — the properties that
 * cannot be witnessed from a call site. The **behavioural** half *calls* the backend, because a
 * declaration that its code does not honour is exactly the failure this slice exists to make loud:
 *
 *   - a deny the backend says it can express must appear in the rendered policy text (the artifact that
 *     is applied), not merely be accepted;
 *   - a deny it says it cannot express — the unix socket on a backend with no socket action — must be
 *     **refused**, and this is the arm the slice is measured by.
 *
 * Every returned problem is a sentence, because the caller of this function is a startup diagnostic
 * (#312) as much as a test.
 */
export function assessAdmission(backend: SandboxBackend): AdmissionProblem[] {
  const caps = backend.capabilities;
  const problems: AdmissionProblem[] = [];

  // --- Declaration -------------------------------------------------------------------------
  if (caps.bindsProcesses !== "agent-and-its-file-tools") {
    problems.push({
      requirement: "a deny binds the agent's own file tools, not only a shell",
      detail:
        `this backend confines "${caps.bindsProcesses}". A boundary that reaches only a shell the session ` +
        `starts leaves the agent's own file tools unconfined while reporting denies — "looks migrated and ` +
        `is open" (C15c).`,
    });
  }
  if (caps.conflictResolution !== "forbid-over-permit") {
    problems.push({
      requirement: "forbid beats permit regardless of rule order",
      detail:
        `this backend resolves a conflict by "${caps.conflictResolution}", so a deny is authoritative only ` +
        `if it is emitted after every broader permit and at matching specificity. That is the SBPL class of ` +
        `defect the interface exists to remove.`,
    });
  }
  if (caps.unsupportedDeny !== "refused-at-configuration") {
    problems.push({
      requirement: "an unsupported deny is refused at configuration time, not ignored at run time",
      detail:
        `this backend answers "${caps.unsupportedDeny}". A deny that is accepted and dropped is ` +
        `indistinguishable from one that is enforced, which is the arm ` +
        `spikes/platform-independence/harness/check-translation.sh check 2 records.`,
    });
  }
  for (const operation of ["read", "write", "metadata"] as const) {
    if (operation !== "metadata" && caps.policyCovers[operation] === "nothing") {
      problems.push({
        requirement: "the backend states which file operations its policy covers",
        detail: `this backend's policy covers nothing for "${operation}", so it is not a file boundary.`,
      });
    }
  }
  if (caps.mayExecuteBeyondItsView && caps.statements.length === 0) {
    problems.push({
      requirement: "the backend states the measured consequence of its exec choice",
      detail:
        "this backend permits executing a binary its view does not grant and says nothing about it. " +
        "Broad exec is a provenance question, not a hole (ADR-0020), and an unexplained one is a premise " +
        "nobody measured.",
    });
  }
  if (caps.projectConfiguration !== "ignored") {
    problems.push({
      requirement: "the backend states whether a project-supplied configuration is honoured",
      detail:
        `this backend answers "${caps.projectConfiguration}". A repository that can widen the boundary of ` +
        `everyone who opens it is not a boundary (POLICY.md, measured: Safehouse's .safehouse file granted ` +
        `a path the fragment never named).`,
    });
  }

  // --- Behaviour ---------------------------------------------------------------------------
  let rendered: RenderedConfinement | undefined;
  try {
    rendered = backend.confine({ workdir: "/admission-probe/work", home: PROBE_HOME, rules: PROBE_RULES });
  } catch (error) {
    problems.push({
      requirement: "every rule the backend accepts reaches the policy it renders",
      detail:
        `this backend refused a file deny it declares it covers, so its declaration and its code ` +
        `disagree: ${(error as Error).message}`,
    });
  }
  if (rendered !== undefined) {
    // The rendered artifact is what gets applied, so it is what is checked. A backend that returns a policy
    // naming a different path is a backend whose deny lands somewhere else.
    //
    // Structured forbids are preferred over a text search, because dialects transliterate: Box spells a
    // home-relative path `~/.ssh` and refuses the absolute form, so a substring test would accuse a correct
    // policy of dropping the deny.
    const named = rendered.forbids !== undefined ? rendered.forbids.includes(PROBE_DENIED) : rendered.text.includes(PROBE_DENIED);
    if (!named) {
      problems.push({
        requirement: "a deny the backend accepts is present in the policy it renders",
        detail:
          `this backend accepted a deny of ${PROBE_DENIED} and rendered a policy that does not name it ` +
          `(checked ${rendered.forbids !== undefined ? "its declared forbids" : "its text"}). ` +
          `Accepted-and-dropped is the defect the admission test exists for.`,
      });
    }
    if (!rendered.text.includes("/admission-probe/work")) {
      problems.push({
        requirement: "a permit the backend accepts is present in the policy it renders",
        detail: "this backend accepted a permit and rendered a policy that does not name its target.",
      });
    }
  }

  // A LITERAL target, which is the shape every real socket deny has (a launchd listener, an agent socket)
  // and the shape SBPL can express: a unix socket is named by an exact path or by a regex over one, so a
  // subpath socket deny is itself a refused rule and cannot serve as the probe.
  const socketRule: PathRule = {
    effect: "forbid",
    operations: ["connect"],
    target: { kind: "literal", path: PROBE_SOCKET },
  };
  let socketRendered: RenderedConfinement | undefined;
  let socketRefused: Error | undefined;
  try {
    socketRendered = backend.confine({ workdir: "/admission-probe/work", home: PROBE_HOME, rules: [socketRule] });
  } catch (error) {
    socketRefused = error as Error;
  }
  if (caps.socketForbid === "refused") {
    if (socketRefused === undefined) {
      problems.push({
        requirement: "an unsupported deny is refused at configuration time, not ignored at run time",
        detail:
          "this backend declares it has no unix-socket action and yet ACCEPTED a deny of one. A backend " +
          "that cannot deny a socket must refuse the deny, not accept a parameter named deny and drop it " +
          "(ADR-0020).",
      });
    } else if (!(socketRefused instanceof UnsupportedRule)) {
      problems.push({
        requirement: "an unsupported deny is refused at configuration time, not ignored at run time",
        detail: `the socket deny was refused with something other than UnsupportedRule: ${socketRefused.message}`,
      });
    }
  } else if (socketRendered === undefined) {
    problems.push({
      requirement: "a deny the backend accepts is present in the policy it renders",
      detail:
        `this backend declares a unix-socket deny is expressible and then refused one: ` +
        `${socketRefused?.message ?? "no policy rendered"}`,
    });
  } else {
    const named =
      socketRendered.forbids !== undefined
        ? socketRendered.forbids.includes(PROBE_SOCKET)
        : socketRendered.text.includes(PROBE_SOCKET);
    if (!named) {
      problems.push({
        requirement: "a deny the backend accepts is present in the policy it renders",
        detail: `this backend declared a socket deny expressible and rendered a policy that does not name ${PROBE_SOCKET}.`,
      });
    }
  }

  return problems;
}

/** `assessAdmission`, as a refusal. The shape a startup check and a test both want. */
export function admit(backend: SandboxBackend): SandboxBackend {
  const problems = assessAdmission(backend);
  if (problems.length > 0) throw new BackendRejectedError(backend.capabilities.name, problems);
  return backend;
}

/** An argv shaped for `spawn`, so a caller cannot lose `env` between the backend and the process (C11). */
export function launchSpec(argv: LaunchArgv, cwd: string, env: Record<string, string>): LaunchSpec {
  return { command: argv.command, args: argv.args, cwd, env };
}
