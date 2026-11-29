/**
 * Strands Box as a second backend, behind the sandbox backend interface (ADR-0020, issue #310).
 *
 * The interface in sandbox-backend.ts was written from measurements of a candidate the spike examined.
 * This module is that candidate as code: it renders the dialect the spike translated our deny set into
 * (spikes/platform-independence/harness/.box/), states what the box confines, and — where the box is
 * narrower than today's backend — REFUSES rather than approximates.
 *
 * ## The property this module exists to protect
 *
 * Box confines in two places, and only one of them binds the agent's own file tools. A rule in the
 * Dogwood policy "applies only to the box's shell and to Python in the box". The [filesystem] deny list
 * is what every process in the box keeps to, at the kernel level, through the mount view.
 *
 * So every PathRule here lands on the surface that actually enforces it, and the rendered profile says
 * so in its own comment. A renderer that wrote only the policy file would compile, run, confine a shell
 * nobody uses, and leave the agent's own file tools open — "looks migrated and is open".
 *
 * ## The three narrowings, each a refusal
 *
 * Recorded in ADR-0020 and BOUNDARY.md, and measured — but recording them is not enough, because a note
 * does not stop a caller. Each is a thrown UnsupportedRule at configuration time:
 *
 *   1. **Exact paths only.** Box refuses a tree: "a system root is never a grantable tree". A subpath
 *      deny is therefore refused rather than quietly narrowed to its own directory.
 *   2. **No unix-socket deny.** net:connect carries a host, not a socket path; naming a socket
 *      attribute refuses to load. This backend declares socketForbid "refused", and that declaration
 *      is what the interface's admission test measures.
 *   3. **A denied path must exist at launch.** Box cannot lower a deny for an absent path, so such an
 *      entry is marked optional — and stops holding until the path appears. Stated, not discovered.
 *
 * ## What is asserted where
 *
 * A profile can be validated WITHOUT starting a workload, so this module's dialect is checkable on any
 * machine with Box installed — no Linux host needed. That is the difference between a claim in a
 * document and a test: the test renders a policy, hands it to Box, and asserts that a broken one is
 * refused.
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

/** The profile's dialect. Named so a diagnostic can say what the text is before parsing it. */
export const BOX_PROFILE_DIALECT = "box-profile-toml";

/** The name this backend gives the Dogwood policy the profile loads. */
export const BOX_POLICY_FILE = "pi-central-policy.dw";

/**
 * What this backend states about itself.
 *
 * Read against the box's documentation and the spike's measurements, not against a wish. The entry that
 * reads worst is the one that matters most: socketForbid "refused" is a capability LOST relative to
 * Safehouse, and saying so is the whole point of the field.
 */
export const BOX_CAPABILITIES: BackendCapabilities = {
  name: "Strands Box (mount view + seccomp, filesystem lists + Dogwood policy)",
  policyCovers: {
    // "view" means the [filesystem] lists, which is the kernel surface and the one the agent's own file
    // tools obey. This dialect has no separate metadata action.
    read: "view",
    write: "view",
    metadata: "nothing",
  },
  // The property Increment 9 must not lose: a deny in the filesystem list is kept by every process in
  // the box — measured, one entry generated the rules AND appeared in the agent's and every tool's deny
  // list.
  bindsProcesses: "agent-and-its-file-tools",
  // Required by the interface. A Dogwood forbid outranks a permit regardless of order, which is the
  // property fragment.ts's restated specificity exists only because SBPL lacks.
  conflictResolution: "forbid-over-permit",
  // Measured: an unrecognised action refuses to load, naming it (check-translation.sh check 2).
  unsupportedDeny: "refused-at-configuration",
  // Provenance, and this time the view really is the control: a program written outside every grant was
  // refused, while one written into a grant ran.
  executeConfinement: "filesystem-provenance",
  mayExecuteBeyondItsView: false,
  // THE NARROWING. net:connect has no socket field, so a unix-socket deny has no counterpart.
  socketForbid: "refused",
  // NOT established by the spike: the socket arm reported REFUSED, but whether the errno is EPERM
  // (denied) or ENOENT (invisible) was left open in ADR-0020. A view that never exposes the path
  // suggests invisible, and this says so rather than claiming what was not measured.
  missingPathReads: "invisible",
  // A project-supplied policy would be a widening channel, so this backend does not offer the surface
  // at all. The admission test refuses anything but "ignored".
  projectConfiguration: "ignored",
  statements: [
    "A deny is only effective where the mount view applies it: the [filesystem] list, not the policy. A " +
      "rule in the policy engine binds the box's shell and its Python, and nothing else in the session.",
    "Entries are exact paths. A system directory is refused as a grant or a deny — measured: /usr/bin is " +
      "refused because a system root is never a grantable tree. A pattern is refused too, which is why " +
      "~/.ssh is denied as a directory rather than as a key-name list.",
    "A denied path must exist when the box launches. An entry for an absent path cannot be lowered, so it " +
      "is written optional and the deny does NOT hold until the path exists.",
    "There is no unix-socket deny: net:connect carries a host, not a socket path, and naming a socket " +
      "attribute refuses to load. A session therefore reaches any socket its view exposes, including an " +
      "ssh-agent socket if one is granted — a capability today's backend has and this one does not.",
    "Execution is confined by the view rather than by a list: a program written outside every grant was " +
      "refused, and one written into a grant ran. A list would fail closed on an interpreter nobody " +
      "predicted; a view cannot be enumerated wrong, but it cannot grant a system tree either.",
  ],
};

/** One entry in a filesystem deny list. */
export interface BoxDenyEntry {
  /** The path as Box spells it: home-relative under the operator home, absolute otherwise. */
  readonly path: string;
  /** The same path, absolute. What the caller asked for, and what a check should compare against. */
  readonly absolute: string;
  /**
   * True when the path may be absent at launch.
   *
   * Load-bearing rather than cosmetic: Box cannot lower a deny for an absent path, so an entry that must
   * hold is written without this, and one that may not exist is written with it — and stops being a deny
   * until the path appears.
   */
  readonly optional: boolean;
}

/**
 * The rendered artifact, which is TWO surfaces rather than one text.
 *
 * The deny entries are carried structurally beside the text, so a caller — and a test — can ask whether
 * a path is actually in the filesystem list without parsing TOML with a regex.
 */
export interface BoxConfinement extends RenderedConfinement {
  readonly deny: readonly BoxDenyEntry[];
  readonly denyWrite: readonly BoxDenyEntry[];
  /** The rules of the policy the profile loads. A different surface with different coverage. */
  readonly policy: string;
}

/** Escape a path for a Dogwood string literal. */
function dw(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/**
 * A path as Box spells it: home-relative when it lies under the home directory.
 *
 * Not a cosmetic choice. Measured against Box 0.3.1: a rule comparing `context.input.path` with an
 * absolute path under the operator home is REFUSED at load, with "a path under the operator home is
 * spelled ~/…; write ~/.ssh". So the profile and the policy each get their own spelling of the same
 * path, and a rule written in the wrong one does not load at all — which is the good failure, but only
 * if the renderer avoids it.
 */
function boxPath(path: string, home: string): string {
  const prefix = home === "/" ? undefined : home.endsWith("/") ? home : home + "/";
  if (prefix === undefined || !path.startsWith(prefix)) return path;
  return "~/" + path.slice(prefix.length);
}

/**
 * Classify a rule, or refuse it.
 *
 * The refusals are the deliverable. A socket deny, a subpath deny, and an empty rule each fail here, at
 * configuration time, because each would otherwise look applied and be open.
 */
function classify(rule: PathRule): { deny: boolean; writes: boolean } {
  if (rule.operations.includes("connect")) {
    throw new UnsupportedRule(
      rule,
      "this backend has no unix-socket action: net:connect carries a host, not a socket path, and a " +
        "socket attribute refuses to load (measured, check-translation.sh check 3). A backend that " +
        "cannot deny a socket must refuse the deny rather than accept and drop it (ADR-0020)",
    );
  }
  if (rule.target.kind === "subpath") {
    throw new UnsupportedRule(
      rule,
      "this backend takes exact paths only. A system tree is refused outright — measured: a subpath " +
        "grant or deny of /usr/bin fails because a system root is never a grantable tree. Narrowing a " +
        "subpath to its own directory here would deny the directory's entry and not the tree the " +
        "caller asked about",
    );
  }
  if (rule.operations.length === 0) {
    throw new UnsupportedRule(
      rule,
      "a rule with no operations says nothing and would be applied as nothing",
    );
  }
  return {
    deny: rule.effect === "forbid",
    writes: rule.operations.some((operation) => operation === "write"),
  };
}

/**
 * The interpreter a rendered, pack-less profile names.
 *
 * Box requires `[agent] command` — measured, "missing field `command` in `agent`" — and a packaged
 * profile gets it from its pack. A profile Pi Central renders has no pack, so the command is named here.
 *
 * A bare name rather than a resolved path, on purpose: the spike had to write `/usr/local/bin/node`
 * because a system tree such as `/usr/bin` is refused as a grant, and resolving a path here would bake
 * one machine's layout into the profile. A caller that needs a specific path passes one.
 */
export const DEFAULT_INTERPRETER = "node";

/**
 * Box, seen through the interface. Stateless: confine is pure, materialize is the only member that writes.
 *
 * A factory rather than a bare object because the profile must name an agent command, and that is the
 * one input the interface does not carry: the interface describes confinement, and the executable is the
 * session's business (`launch` receives it as the inner command).
 */
export function makeBoxBackend(interpreter: string = DEFAULT_INTERPRETER): SandboxBackend {
  return {
  capabilities: BOX_CAPABILITIES,

  confine(policy: ConfinementPolicy): RenderedConfinement {
    const workdir = resolve(policy.workdir);
    const home = resolve(policy.home);

    const read: string[] = [];
    const write: string[] = [];
    const deny: BoxDenyEntry[] = [];
    const denyWrite: BoxDenyEntry[] = [];
    const rules: string[] = [];

    for (const rule of policy.rules) {
      const { deny: isDeny, writes } = classify(rule);
      const absolute = rule.target.path;
      const entry = boxPath(rule.target.path, home);
      // A path at or under the workdir exists, because the workdir was validated before composing. Any
      // other path may be absent, and Box cannot lower a deny for an absent path.
      const optional = rule.target.path !== workdir && !rule.target.path.startsWith(workdir + "/");

      if (!isDeny) {
        if (writes) write.push(entry);
        else read.push(entry);
        continue;
      }
      if (writes) denyWrite.push({ path: entry, absolute, optional });
      deny.push({ path: entry, absolute, optional });

      // The rule list. It is NOT the enforcement — the lists above are — and the rendered profile says so
      // in its own comment, because a rule list that looks like the boundary is exactly how a deny gets
      // written in the wrong place.
      const actions = writes
        ? 'Box::Action::"fs:read", Box::Action::"fs:write", Box::Action::"fs:delete"'
        : 'Box::Action::"fs:read"';
      rules.push(
        '@id("forbid_' + rules.length + '")',
        "forbid (principal,",
        "  action in [" + actions + "],",
        "  resource)",
        'when { context.input.path like "' + dw(entry) + '" };',
        "",
      );
    }

    const list = (entries: readonly BoxDenyEntry[]): string[] =>
      entries.length === 0
        ? ["  # nothing denied on this surface"]
        : entries.map(
            (entry) =>
              '  "' +
              entry.path +
              '",' +
              (entry.optional ? "  # optional: absent at launch, not lowered" : ""),
          );

    const text = [
      "# Generated by Pi Central — the Strands Box profile entry for one session (ADR-0020, #310).",
      "# Deterministic, so drift is diffable.",
      "#",
      "# THE DENIES THAT BIND THE AGENT'S OWN FILE TOOLS ARE IN [filesystem], NOT IN THE POLICY FILE.",
      "# A rule in the Dogwood policy applies only to the box's shell and to its Python; the filesystem",
      "# lists are the kernel surface every process in the box keeps to. A deny written only in the",
      "# policy confines a shell nobody uses, and this profile is shaped to avoid exactly that.",
      "packs = []",
      'policies = ["' + BOX_POLICY_FILE + '"]',
      "",
      "[profile]",
      'name = "pi-central-session"',
      "",
      "[filesystem]",
      "deny = [",
      ...list(deny),
      "]",
      "deny_write = [",
      ...list(denyWrite),
      "]",
      "",
      "[project]",
      "# The session's working directory, and the one thing it may write.",
      'access = "write"',
      "",
      "[agent]",
      "# REQUIRED, and measured: Box refuses a profile with no agent command — 'missing field command in",
      "# agent'. The command comes from the pack in a packaged profile; this entry is what a rendered,",
      "# pack-less session needs, and the interface names the interpreter through `executable` below.",
      "command = [" + JSON.stringify(interpreter) + "]",
      "",
      "[agent.filesystem]",
      "read = [",
      ...(read.length === 0 ? ["  # the project grant above covers the workdir"] : read.map((p) => '  "' + p + '",')),
      "]",
      "write = [",
      ...(write.length === 0 ? ["  # the project grant above covers the workdir"] : write.map((p) => '  "' + p + '",')),
      "]",
      "",
    ].join("\n");

    const rendered: BoxConfinement = {
      text,
      dialect: BOX_PROFILE_DIALECT,
      deny,
      denyWrite,
      // The ABSOLUTE paths this artifact forbids, as data. The text spells them the way Box requires
      // (~/.ssh, not /home/u/.ssh), so a reader of the text — including the interface's own admission
      // check — would otherwise have to guess at a dialect's transliteration.
      forbids: deny.map((entry) => entry.absolute),
      policy:
        rules.length > 0
          ? rules.join("\n")
          : "// No rules: every deny for this session is in the filesystem list, which is the surface that\n" +
            "// binds the agent's own file tools. This file is empty on purpose, not by omission.\n",
    };
    return rendered;
  },

  materialize(rendered: RenderedConfinement, dir: string, id: string): string {
    if (!/^[A-Za-z0-9._-]+$/.test(id)) {
      throw new Error("refusing to name a confinement after an unsafe id: " + JSON.stringify(id));
    }
    if (rendered.dialect !== BOX_PROFILE_DIALECT) {
      throw new Error("this backend renders " + BOX_PROFILE_DIALECT + ", not " + rendered.dialect);
    }
    const target = resolve(dir);
    // Box refuses a project-local profile anywhere the agent can WRITE, because the agent could otherwise
    // rewrite the rules that confine it. This directory is beside the session's state, not in its workdir.
    mkdirSync(target, { recursive: true, mode: 0o700 });
    const file = join(target, id + ".toml");
    writeFileSync(file, rendered.text, { mode: 0o600 });
    const policy = (rendered as BoxConfinement).policy;
    if (typeof policy === "string") writeFileSync(join(target, BOX_POLICY_FILE), policy, { mode: 0o600 });
    return file;
  },

  launch(request: LaunchRequest): LaunchArgv {
    // Box's shape is profile-then-command: "run <profile> -- <args>" hands the args to THAT profile's
    // agent rather than to bash. The spike lost four runs to this, having assumed a flag.
    const args: string[] = ["run", request.policy];
    if (request.deliver.length > 0) args.push("--env-pass=" + request.deliver.join(","));
    args.push("--", request.inner.command, ...request.inner.args);
    return { command: "box", args };
  },
  };
}

/** Box with the default interpreter. The common construction. */
export const boxBackend: SandboxBackend = makeBoxBackend();
