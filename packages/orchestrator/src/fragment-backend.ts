/**
 * Safehouse as an implementation of the sandbox backend interface — the reference, not a second backend.
 *
 * This module exists because an interface with no implementation is a guess. It renders exactly the
 * dialect fragment.ts renders (SBPL), composes exactly the argv policy.ts composes, and states what the
 * current boundary covers — so the four parts of ADR-0020 are demonstrated against the one backend that
 * runs today rather than described in the abstract.
 *
 * It is **not** wired into composePolicy and does not call it. policy.ts stays the single place a session
 * command line is built (ADR-0002, ADR-0015); the equality between the two is asserted by a test
 * (fragment-backend.test.ts), which is what makes "this interface can express what we already do" a
 * measurement instead of a claim. Wiring arrives with the second backend (#310), where having two
 * implementations is what turns one assembler into a registry.
 *
 * ## The declarations that are not flattering, and why they are stated
 *
 * A reference implementation that described only its strengths would be the quotation-becomes-premise
 * failure this spike recorded twice. So two answers here read worse than a marketing line, and both are
 * measured:
 *
 *   - executeConfinement "filesystem-provenance" with mayExecuteBeyondItsView true. Measured on Safehouse
 *     0.13.1: `safehouse --stdout --workdir ...` emits a bare `(allow process-exec)` for the whole
 *     profile, so no rule narrows what may run and a session executes any binary it can read.
 *   - conflictResolution "forbid-over-permit" is the interface's REQUIRED answer, and it is earned rather
 *     than asserted: an appended fragment is emitted after every base permit, and no base permit can
 *     follow it. That is the property, not an accident of the order this module happens to write.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type {
  BackendCapabilities,
  ConfinementPolicy,
  LaunchArgv,
  LaunchRequest,
  PathRule,
  RenderedConfinement,
  SandboxBackend,
} from "./sandbox-backend.ts";
import { UnsupportedRule } from "./sandbox-backend.ts";

/** The dialect this backend renders. Named so a diagnostic can say what the text is before parsing it. */
export const SBPL_DIALECT = "sbpl";

/**
 * How each rule operation is spelled in SBPL.
 *
 * `connect` is deliberately absent: an SBPL network rule takes a `remote`, and a unix socket is named there
 * by `path-regex` — a regex over a socket path, not a subpath of one. That is why a socket forbid is
 * EXPRESSIBLE here (see socketForbid) but only for a literal target, and a subpath socket forbid is refused
 * rather than approximated into a prefix match.
 */
const OPERATION_FILTERS: Record<"read" | "write" | "metadata", string> = {
  read: "file-read*",
  write: "file-write*",
  metadata: "file-read-metadata",
};

/** What this backend states about itself. Every word here is a measurement or a decision. */
export const SAFEHOUSE_CAPABILITIES: BackendCapabilities = {
  name: "Safehouse profile + appended SBPL fragment",
  policyCovers: {
    // Rules, all three. It is not a "view" backend: nothing is overmounted, so a deny is a rule that can be
    // enumerated wrong — which is why every deny in fragment.ts targets a directory and never a name.
    read: "rule",
    write: "rule",
    metadata: "rule",
  },
  // The property Increment 9 must not lose: the profile is applied by the kernel to the session process, so
  // the agent's own file tools inherit it. The fragment's denies are part of that same applied profile.
  bindsProcesses: "agent-and-its-file-tools",
  // Required answer, and earned rather than asserted — see the header.
  conflictResolution: "forbid-over-permit",
  unsupportedDeny: "refused-at-configuration",
  executeConfinement: "filesystem-provenance",
  mayExecuteBeyondItsView: true,
  // The current fragment denies the ssh-agent listeners as `remote unix-socket` rules, so a socket forbid
  // survives a port in this backend's dialect.
  socketForbid: "rule",
  // A denied read is "operation not permitted" from inside a session (the C12/C15 messages quote it).
  missingPathReads: "denied",
  // A SECOND NARROWING, and the one a reader notices first when they move to Box. Measured:
  // `safehouse --stdout --workdir <dir>` emits `(allow network-bind (local ip))` and
  // `(allow network-inbound (local ip))` from `20-network.sb`, so a dev server binds normally here and Box
  // refuses the same bind.
  mayListen: "any-port",
  serversInSession:
    "A server binds normally: the generated profile permits network-bind and network-inbound on any local " +
      "address — measured on Safehouse 0.13.1 via `safehouse --stdout`. This is the capability most likely to " +
      "be noticed on the way to Strands Box, because a server that cannot bind fails with no denial written " +
      "anywhere.",
  // Measured (POLICY.md): <workdir>/.safehouse is a Safehouse surface that WIDENS, so Pi Central never passes
  // --trust-workdir-config. The surface is not offered through this interface at all.
  projectConfiguration: "ignored",
  statements: [
    "Execution is not narrowed by any rule: the composed profile grants process-exec for the whole session " +
      "(measured on Safehouse 0.13.1 via safehouse --stdout), so the session may run any binary it can read. " +
      "What confines the executor is the filesystem view, not an exec list.",
    "A deny is authoritative only because it is appended after every broader permit. Restating a host path at " +
      "a matching specificity is therefore required when the base profile names it more narrowly than the deny " +
      "does — fragment.ts does this for ~/.ssh's config files.",
    "A unix-socket forbid is expressed as a remote unix-socket path-regex, not as a subpath, because SBPL has " +
      "no subpath filter for a socket. A caller asking for a subpath socket forbid is refused.",
    "A denied read is EPERM from inside the session (\"operation not permitted\"), which is indistinguishable " +
      "from a missing file to anything that only inspects the message rather than the errno.",
  ],
};

/** Does this rule speak about a unix socket rather than a path? */
function isSocketRule(rule: PathRule): boolean {
  return rule.operations.includes("connect");
}

/** A path as a `path-regex` body: every regex metacharacter escaped, so a dot stays a dot. */
function escapeRegex(path: string): string {
  return path.replace(/[.*+?^{}()|[\]\\]/g, "\\$&");
}

/**
 * Render one rule as SBPL, or throw.
 *
 * The refusals are the point of this function: a `connect` on a subpath, a relative path, an empty operation
 * list, and a socket rule mixed with file operations all fail here, at configuration time — the only place
 * they can be caught. Accepting one and emitting nothing is the failure this module exists to prevent.
 */
function renderRule(rule: PathRule): string {
  if (!rule.target.path.startsWith("/")) {
    throw new UnsupportedRule(rule, "a path target must be absolute; a relative one resolves against a cwd the backend chose");
  }
  if (rule.operations.length === 0) {
    throw new UnsupportedRule(rule, "a rule with no operations says nothing and would be applied as nothing");
  }
  const socket = isSocketRule(rule);
  if (socket && rule.operations.length > 1) {
    throw new UnsupportedRule(
      rule,
      "a unix-socket forbid cannot be combined with file operations: SBPL expresses them with different rule " +
        "forms, and combining them would emit one form and silently drop the other",
    );
  }
  if (socket) {
    if (rule.target.kind === "subpath") {
      throw new UnsupportedRule(
        rule,
        "SBPL names a unix socket by an exact path or by a regex over one; it has no subpath filter for a " +
          "socket, and approximating a subtree with a prefix regex is the name-pattern failure C15c records",
      );
    }
    const form = rule.effect === "forbid" ? "deny" : "allow";
    return [
      `(${form} network-outbound`,
      `    (remote unix-socket (path-regex #"^${escapeRegex(rule.target.path)}$"))`,
      ")",
    ].join("\n");
  }
  const filters = [
    ...new Set(rule.operations.map((operation) => OPERATION_FILTERS[operation as "read" | "write" | "metadata"])),
  ];
  const filter = rule.target.kind === "subpath" ? "subpath" : "literal";
  return [`(${rule.effect} ${filters.join(" ")}`, `    (${filter} ${JSON.stringify(rule.target.path)})`, ")"].join("\n");
}

/**
 * Safehouse, seen through the interface.
 *
 * Holds no state: every input is a parameter, so `confine` is pure and `assessAdmission` can probe it without
 * touching the filesystem or starting anything.
 */
export const safehouseBackend: SandboxBackend = {
  capabilities: SAFEHOUSE_CAPABILITIES,

  confine(policy: ConfinementPolicy): RenderedConfinement {
    const workdir = resolve(policy.workdir);
    const out: string[] = [
      ";; ---------------------------------------------------------------------------",
      ";; Pi Central — rendered confinement (ADR-0020, sandbox-backend.ts).",
      ";;",
      ";; Generated; do not edit by hand. Deterministic, so drift is diffable.",
      `;; backend: ${SAFEHOUSE_CAPABILITIES.name}`,
      ";;",
      ";; Appended AFTER Safehouse's generated rules: every forbid here is emitted after every permit, and no",
      ";; base permit can follow it, so a forbid wins in fact and not only in intent.",
      ";; ---------------------------------------------------------------------------",
      "",
      `;; workdir ${workdir}`,
      `;; home    ${policy.home}`,
      "",
    ];
    // Permits first, then forbids. SBPL does not require it given the paragraph above, but the file then reads
    // as the grant set it is, with its exceptions listed at the end where a reader looks for them.
    for (const effect of ["permit", "forbid"] as const) {
      const rules = policy.rules.filter((rule) => rule.effect === effect);
      if (rules.length === 0) continue;
      out.push(effect === "permit" ? ";; --- grants -------------------------------------------------------------" : ";; --- exceptions ---------------------------------------------------------");
      for (const rule of rules) out.push(renderRule(rule), "");
    }
    return { text: out.join("\n"), dialect: SBPL_DIALECT };
  },

  materialize(rendered: RenderedConfinement, dir: string, id: string): string {
    if (!/^[A-Za-z0-9._-]+$/.test(id)) {
      throw new Error(`refusing to name a confinement after an unsafe id: ${JSON.stringify(id)}`);
    }
    if (rendered.dialect !== SBPL_DIALECT) {
      throw new Error(`this backend renders ${SBPL_DIALECT}, not ${rendered.dialect}`);
    }
    const target = resolve(dir);
    mkdirSync(target, { recursive: true, mode: 0o700 });
    const file = join(target, `${id}.sb`);
    // 0600 in a 0700 directory: Safehouse reads this as the orchestrator, and a writable policy file would be a
    // policy-injection route. Safehouse additionally emits a terminal write deny for an appended profile, so
    // the session cannot rewrite the rules that confine it.
    writeFileSync(file, rendered.text, { mode: 0o600 });
    return file;
  },

  launch(request: LaunchRequest): LaunchArgv {
    const args: string[] = ["--workdir", resolve(request.workdir), `--append-profile=${request.policy}`];
    // Derived from the caller's list rather than written out: a literal list drifts, and a name omitted here is
    // discarded by Safehouse's env -i with no symptom at the launch site (C15).
    if (request.deliver.length > 0) args.push(`--env-pass=${request.deliver.join(",")}`);
    args.push("--", request.inner.command, ...request.inner.args);
    return { command: "safehouse", args };
  },
};
