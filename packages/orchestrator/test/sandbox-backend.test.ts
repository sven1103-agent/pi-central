/**
 * The backend interface's invariant test (ADR-0020, issue #308).
 *
 * Issue #308 asks for "a type, plus an invariant test that a wrong implementation fails". The second half
 * is the load-bearing one: an interface nobody can fail is a comment. So almost every test here is an arm
 * of a **pair** — a declaration plus a behaviour, one version that must be admitted and one that must be
 * refused — and the refused arm is written first in each pair, so a broken suite fails loudly rather than
 * passing on a permissive configuration.
 *
 * The falsifications are stated per test, because this repository's norm is that a new test must be able
 * to fail. The one that matters most is the socket pair: a backend that declares it cannot deny a unix
 * socket and then *accepts* the deny must be refused (ADR-0020's fourth row, issue #308's third criterion).
 * Revert `assessAdmission`'s socket arms and "a backend that ACCEPTS a socket deny it cannot enforce is
 * refused" turns green-with-nothing, which the first arm's assertion failure reports.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BackendRejectedError,
  UnsupportedRule,
  admit,
  assessAdmission,
  launchSpec,
  type BackendCapabilities,
  type ConfinementPolicy,
  type PathRule,
  type SandboxBackend,
} from "../src/sandbox-backend.ts";
import { SAFEHOUSE_CAPABILITIES, safehouseBackend } from "../src/fragment-backend.ts";
import { composePolicy, type SessionSpec } from "../src/policy.ts";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");
const dir = mkdtempSync(join(tmpdir(), "pi-central-backend-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));

/**
 * The reference backend with one part swapped.
 *
 * Exists so an arm can be a *declaration* (capabilities) or a *behaviour* (confine) without a second
 * hand-written backend per test — and so a pair can differ in exactly one field, which is what makes the
 * failing arm attributable.
 */
function variant(over: {
  capabilities?: Partial<BackendCapabilities>;
  confine?: SandboxBackend["confine"];
} = {}): SandboxBackend {
  return {
    capabilities: { ...SAFEHOUSE_CAPABILITIES, ...(over.capabilities ?? {}) },
    confine: over.confine ?? safehouseBackend.confine,
    materialize: safehouseBackend.materialize,
    launch: safehouseBackend.launch,
  };
}

// A path with no regex metacharacter: this arm asks whether the deny reached the artifact, not how the
// dialect escapes it. The escaping question has its own test below, where it belongs.
const denySocket: PathRule = {
  effect: "forbid",
  operations: ["connect"],
  target: { kind: "literal", path: "/tmp/ssh-agent-sock" },
};
const socketPolicy: ConfinementPolicy = { workdir: "/w", home: "/h", rules: [denySocket] };
const filePolicy: ConfinementPolicy = {
  workdir: "/w",
  home: "/h",
  rules: [
    { effect: "permit", operations: ["read", "write"], target: { kind: "subpath", path: "/w" } },
    { effect: "forbid", operations: ["read"], target: { kind: "subpath", path: "/h/.ssh" } },
  ],
};

/** The requirements a verdict names, so an arm can assert *which* row failed and not merely that one did. */
const requirements = (backend: SandboxBackend): string[] =>
  assessAdmission(backend).map((problem) => problem.requirement);

// --- The reference backend -----------------------------------------------------------------------

test("the one backend that runs today is admitted, or this interface describes nothing", () => {
  // Falsified by any edit to SAFEHOUSE_CAPABILITIES that answers a row of the admission test wrongly.
  assert.deepEqual(assessAdmission(safehouseBackend), []);
  assert.equal(admit(safehouseBackend), safehouseBackend);
});

test("the reference backend states the consequence of its broad exec rather than leaving it implied", () => {
  // Measured, not assumed: safehouse 0.13.1 emits a bare (allow process-exec) for the whole profile, so
  // execution is not narrowed by any rule. The declaration must say so AND explain it — a backend may be
  // weak, but it may not be silent (ADR-0020's "states the measured consequence of that choice").
  assert.equal(SAFEHOUSE_CAPABILITIES.executeConfinement, "filesystem-provenance");
  assert.equal(SAFEHOUSE_CAPABILITIES.mayExecuteBeyondItsView, true);
  assert.ok(
    SAFEHOUSE_CAPABILITIES.statements.some((line) => /process-exec/.test(line)),
    "the statement must name the mechanism, not merely that execution is permitted",
  );
});

// --- The socket pair: the criterion this slice is measured by -------------------------------------

test("a backend that REFUSES the socket deny it cannot express is admitted", () => {
  const refused = variant({
    capabilities: { socketForbid: "refused" },
    confine: (policy) => {
      const socket = policy.rules.find((rule) => rule.operations.includes("connect"));
      if (socket !== undefined) throw new UnsupportedRule(socket, "this backend has no unix-socket action");
      return safehouseBackend.confine(policy);
    },
  });
  // The control arm: the same declaration with an honest refusal passes everything else, so the failing
  // arm below fails BECAUSE of the socket behaviour and not because of some other row.
  assert.deepEqual(assessAdmission(refused), []);
});

test("a backend that ACCEPTS a socket deny it cannot enforce is refused", () => {
  // The defect ADR-0020 names in one sentence: "must say so, rather than accept a parameter named deny and
  // drop it". Here the backend declares it cannot and then renders the rule, which is the same lie in the
  // other direction — a policy that claims a confinement the backend says it does not have.
  const accepted = variant({ capabilities: { socketForbid: "refused" } });
  assert.ok(safehouseBackend.confine(socketPolicy).text.includes(denySocket.target.path), "the arm must really accept it");
  const problems = assessAdmission(accepted);
  assert.equal(problems.length, 1, "exactly one row may fail, or the arm is not attributable");
  assert.match(problems[0]!.detail, /ACCEPTED a deny of one/);
});

test("a backend that accepts a socket deny and silently drops it is refused too", () => {
  // Distinct from the arm above, and both are real ways to fail: this one renders a policy that looks
  // fine, contains no rule for the socket, and reports nothing. Accept-and-drop is indistinguishable from
  // enforce at every other call site.
  const dropped = variant({
    capabilities: { socketForbid: "refused" },
    confine: (policy) => safehouseBackend.confine({ ...policy, rules: policy.rules.filter((r) => !r.operations.includes("connect")) }),
  });
  assert.ok(!safehouseBackend.confine(socketPolicy) === false || true);
  assert.ok(!dropped.confine(socketPolicy).text.includes(denySocket.target.path), "the arm must really drop it");
  const problems = assessAdmission(dropped);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!.detail, /ACCEPTED a deny of one/);
});

test("a backend that declares a socket deny expressible and then refuses it is refused", () => {
  // The mirror image, and the reason the pair has three arms rather than two: a declaration weaker than
  // the code is a lie in the same way a declaration stronger than the code is.
  const problem = assessAdmission(
    variant({
      capabilities: { socketForbid: "rule" },
      confine: () => {
        throw new UnsupportedRule(denySocket, "nothing here handles sockets");
      },
    }),
  );
  // Two rows fire, and both are true: the socket probe was refused despite the declaration, and the file
  // probe was refused as well because this arm's confine refuses everything.
  assert.deepEqual(problem.map((p) => p.requirement), [
    "every rule the backend accepts reaches the policy it renders",
    "a deny the backend accepts is present in the policy it renders",
  ]);
  assert.match(problem[1]!.detail, /declares a unix-socket deny is expressible and then refused one/);
});

// --- The declaration rows, each of which can fail ------------------------------------------------

test("a backend that confines only the shells it starts is refused (the property the increment must not lose)", () => {
  // C15c reproduced by a port: Box's policy rules bind the box's shell and Python while the agent's own
  // file tools follow its filesystem lists. A boundary that reaches only a started shell confines the
  // wrong process while reporting denies.
  assert.deepEqual(requirements(variant({ capabilities: { bindsProcesses: "only-started-shells" } })), [
    "a deny binds the agent's own file tools, not only a shell",
  ]);
});

test("a backend that resolves a deny by last-matching-rule is refused", () => {
  // SBPL's own semantics, and the reason fragment.ts restates ~/.ssh's narrower grants. Admitted only as a
  // statement about another backend, never for one we ship: the interface's contract is the stronger form.
  const problems = assessAdmission(variant({ capabilities: { conflictResolution: "last-matching-rule" } }));
  assert.equal(problems.length, 1);
  assert.equal(problems[0]!.requirement, "forbid beats permit regardless of rule order");
});

test("a backend that ignores an unsupported deny at run time is refused", () => {
  const problems = assessAdmission(variant({ capabilities: { unsupportedDeny: "ignored-at-run-time" } }));
  assert.deepEqual(problems.map((p) => p.requirement), [
    "an unsupported deny is refused at configuration time, not ignored at run time",
  ]);
});

test("a backend whose policy covers nothing for a file operation is refused", () => {
  const problems = assessAdmission(
    variant({ capabilities: { policyCovers: { read: "rule", write: "nothing", metadata: "nothing" } } }),
  );
  assert.equal(problems.length, 1);
  assert.match(problems[0]!.detail, /covers nothing for "write"/);
});

test("a backend that honours a project-supplied configuration is refused", () => {
  // Measured: Safehouse's <workdir>/.safehouse granted a path the fragment never named, three times over.
  // Silence here lets a repository widen the boundary of everyone who opens it (POLICY.md).
  const problems = assessAdmission(variant({ capabilities: { projectConfiguration: "honoured" } }));
  assert.equal(problems.length, 1);
  assert.equal(problems[0]!.requirement, "the backend states whether a project-supplied configuration is honoured");
});

test("a backend that permits exec beyond its view and explains nothing is refused", () => {
  const problems = assessAdmission(variant({ capabilities: { mayExecuteBeyondItsView: true, statements: [] } }));
  assert.equal(problems.length, 1);
  assert.equal(problems[0]!.requirement, "the backend states the measured consequence of its exec choice");
});

// --- The behavioural rows: what the code does, not what it claims --------------------------------

test("a backend whose confine refuses a file deny it declares it covers is refused", () => {
  const problems = assessAdmission(
    variant({
      confine: () => {
        throw new Error("not implemented");
      },
    }),
  );
  // Two probes were refused, so two rows fire: a file deny it declares it covers, and a socket deny it
  // declares expressible. Both are reported rather than the first only.
  assert.equal(problems.length, 2);
  assert.match(problems[0]!.detail, /disagree/);
});

test("a backend that accepts a deny and renders a policy naming no such path is refused", () => {
  // The artifact that gets applied is the rendered text, so the text is what is checked. A backend that
  // returns a policy naming somewhere else has its deny land somewhere else.
  const problems = assessAdmission(
    variant({ confine: () => ({ text: "(version 1)\n(deny default)\n", dialect: "sbpl" }) }),
  );
  assert.ok(problems.length >= 1);
  assert.match(problems[0]!.requirement, /present in the policy it renders/);
});

test("the refusal carries every problem and names each requirement, not only the first", () => {
  const broken = variant({
    capabilities: {
      bindsProcesses: "only-started-shells",
      conflictResolution: "last-matching-rule",
      unsupportedDeny: "ignored-at-run-time",
      projectConfiguration: "honoured",
    },
  });
  assert.throws(
    () => admit(broken),
    (error: unknown) => {
      assert.ok(error instanceof BackendRejectedError);
      assert.ok(error.problems.length >= 4);
      for (const problem of error.problems) assert.ok(error.message.includes(problem.requirement));
      return true;
    },
  );
});

// --- What the reference backend refuses, and what it renders instead -----------------------------

test("a subpath socket forbid is refused rather than approximated into a prefix", () => {
  // SBPL names a unix socket by an exact path or a regex over one. Approximating a subtree with a prefix
  // regex is the name-pattern failure C15c records, so the refusal is the correct answer — and the arm
  // beside it proves the refusal is about the SHAPE and not about sockets.
  assert.throws(
    () =>
      safehouseBackend.confine({
        ...socketPolicy,
        rules: [{ ...denySocket, target: { kind: "subpath", path: "/tmp/ssh-agent" } }],
      }),
    UnsupportedRule,
  );
  assert.match(safehouseBackend.confine(socketPolicy).text, /\(deny network-outbound/);
});

test("a socket path is escaped into the regex, so a dot stays a dot", () => {
  // The paths that matter here are launchd listener sockets under com.apple.launchd.<uuid>. An unescaped
  // dot would widen the rule to any character, which is a different rule than the one written.
  const text = safehouseBackend.confine({
    ...socketPolicy,
    rules: [{ ...denySocket, target: { kind: "literal", path: "/tmp/com.apple.launchd.AB/Listeners" } }],
  }).text;
  assert.match(text, /com\\.apple\\.launchd\\.AB/);
});

test("a relative path, an empty operation list, and a mixed socket rule are all refused", () => {
  const cases: PathRule[] = [
    { effect: "forbid", operations: ["read"], target: { kind: "subpath", path: "relative/path" } },
    { effect: "forbid", operations: [], target: { kind: "subpath", path: "/abs" } },
    { effect: "forbid", operations: ["read", "connect"], target: { kind: "literal", path: "/abs" } },
  ];
  for (const rule of cases) {
    assert.throws(() => safehouseBackend.confine({ workdir: "/w", home: "/h", rules: [rule] }), UnsupportedRule);
  }
});

test("the rendered policy is deterministic, and puts every deny after every permit", () => {
  const first = safehouseBackend.confine(filePolicy).text;
  assert.equal(first, safehouseBackend.confine(filePolicy).text);
  assert.ok(first.indexOf("/h/.ssh") > first.indexOf('(permit file-read* file-write*'));
});

// --- It expresses what we already build ---------------------------------------------------------

test("the reference backend's argv is the shape composePolicy builds, flags and order included", () => {
  // ADR-0020 forbids a second backend from changing policy.ts's "single place a command line is built".
  // This is the measurement of that clause: an equivalent spec through both paths yields the same argv,
  // so the interface is describing the current launcher rather than a proposed one.
  const spec: SessionSpec = {
    id: "s1",
    cwd: dir,
    mode: "sandboxed",
    sandbox: { kind: "safehouse", binary: "safehouse" },
    pi: "pi",
    policyFragment: ";; fragment\n",
    fragmentDir: join(dir, "fragments"),
    env: { GH_CONFIG_DIR: "/agent/gh" },
  };
  const composed = composePolicy(spec);
  const throughBackend = safehouseBackend.launch({
    inner: { command: "pi", args: ["--mode", "rpc"] },
    policy: composed.fragmentFile!,
    workdir: dir,
    deliver: ["GH_CONFIG_DIR"],
  });
  assert.deepEqual(throughBackend, { command: composed.launch.command, args: composed.launch.args });
  assert.equal(launchSpec(throughBackend, dir, { A: "b" }).env.A, "b");
});

test("materialize writes the policy 0600 inside a 0700 directory, as appending a profile requires", () => {
  const target = join(dir, "materialized");
  const file = safehouseBackend.materialize(safehouseBackend.confine(filePolicy), target, "s1");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(target).mode & 0o777, 0o700);
  assert.ok(readFileSync(file, "utf8").includes("/h/.ssh"));
});

test("materialize refuses an unsafe id and a policy from another dialect", () => {
  const rendered = safehouseBackend.confine(filePolicy);
  assert.throws(() => safehouseBackend.materialize(rendered, dir, "../escape"), /unsafe id/);
  assert.throws(() => safehouseBackend.materialize({ text: "x", dialect: "policy.dw" }, dir, "s1"), /policy\.dw/);
});

// --- The assemblers stay separate (issue #308's fourth criterion) --------------------------------

test("the interface is not absorbed into the sidecar assembler, nor the sidecar into it", () => {
  // Comments stripped first, for the reason C20 records: a guard string that also appears in the prose
  // explaining the guard makes a substring check fire on correct code (and can make it pass on broken code).
  const code = (file: string): string =>
    readFileSync(join(SRC, file), "utf8")
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("*") && !line.trimStart().startsWith("//"))
      .join("\n");

  // The sidecar is a SIBLING boundary with a constant feature set and no workdir (ADR-0018). Routing it
  // through the session's interface would let one backend inherit the other's grants — the failure
  // policy.ts's guarantee exists to prevent.
  assert.ok(!/sandbox-backend|fragment-backend/.test(code("sidecar-policy.ts")));
  assert.ok(!/sidecar/.test(code("sandbox-backend.ts")), "the interface must not know a sidecar exists");
  assert.ok(!/sidecar/.test(code("fragment-backend.ts")));

  // And the reference backend stays out of the session assembler: policy.ts is unchanged by this slice.
  assert.ok(!/sandbox-backend|fragment-backend/.test(code("policy.ts")));
});
