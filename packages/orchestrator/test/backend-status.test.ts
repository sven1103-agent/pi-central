/**
 * A machine says what it is running (issue #312).
 *
 * The requirement is not "print something". It is principle 8 in a sharp form: a displayed value that is
 * wrong is a defect. A status line that lists a backend's strengths and omits its limits is worse than no
 * status line, because a reader who sees one believes the boundary is what it says.
 *
 * So every assertion here is about what the readout refuses to hide:
 *
 *   - a backend that cannot deny a socket STATES that, and the sentence names the lost capability;
 *   - a fact nobody supplied is unknown, never a healthy-looking default;
 *   - the two backends produce the same keys in the same order, so a reader comparing machines compares
 *     values rather than layouts.
 *
 * The falsification that matters: delete a limit from limitsOf and the backend-specific test fails,
 * because those tests assert on the CONTENT of the limit, not its count.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { describeBackend, formatStatus, limitsOf, statusJson } from "../src/backend-status.ts";
import { safehouseBackend } from "../src/fragment-backend.ts";
import { boxBackend } from "../src/box-backend.ts";
import type { SandboxBackend } from "../src/sandbox-backend.ts";

test("the readout states the backend's own name, never a nicer one", () => {
  // A product name that reads better than the implementation is how a limit stops being visible.
  assert.equal(describeBackend(safehouseBackend).backend, safehouseBackend.capabilities.name);
  assert.match(describeBackend(boxBackend).backend, /Strands Box/);
});

test("the mechanism sentence is derived from the declared surface, so the two cannot disagree", () => {
  // Falsified by hardcoding a mechanism string: this then passes for the reference backend and fails for a
  // backend whose policyCovers says "view", which is Box.
  assert.match(describeBackend(safehouseBackend).mechanism, /through a policy of rules/);
  assert.match(describeBackend(boxBackend).mechanism, /through a filesystem view/);
});

test("a socket deny that is unavailable is stated as a LIMIT, naming what is lost", () => {
  // Box's real limitation. The sentence must say a capability is gone, not merely that a field is
  // "refused": a reader needs to know an ssh-agent socket becomes reachable.
  const limits = limitsOf(boxBackend.capabilities);
  const sentence = limits.find((limit) => /unix socket cannot be denied/.test(limit));
  assert.ok(sentence !== undefined, "the socket limit must appear in the limits, not only in a field");
  assert.match(sentence, /ssh-agent/);
});

test("broad exec is stated as a limit on the backend that has it, and its opposite on the one that does not", () => {
  // The two backends differ here, and BOTH must say something: silence about execution is the failure.
  const reference = limitsOf(safehouseBackend.capabilities).join(" ");
  const candidate = limitsOf(boxBackend.capabilities).join(" ");
  assert.match(reference, /Execution is not narrowed by any rule/);
  assert.match(candidate, /Execution is confined by the view/);
  assert.notEqual(reference, candidate, "the two must not report the same execution story");
});

test("no backend can have an empty limit list, because a boundary with no limit is unexamined", () => {
  assert.ok(limitsOf(safehouseBackend.capabilities).length >= 2);
  assert.ok(limitsOf(boxBackend.capabilities).length >= 2);
});

test("a fact nobody supplied is UNKNOWN, never a healthy default", () => {
  // The C13 precedent: a keychain nobody had asked about reported as healthy, every session started,
  // reported idle, and could not think. Falsified by defaulting these to "ok" — the confidence assertion
  // then fails while the value still looks fine, which is the point.
  const status = describeBackend(safehouseBackend);
  for (const key of ["profile", "overlay", "keychain", "platform"]) {
    const fact = status.facts.find((entry) => entry.key === key);
    assert.ok(fact !== undefined, key + " must appear in the readout");
    assert.equal(fact.confidence, "unknown", key + " was not supplied, so it cannot be stated");
    assert.match(fact.value, /unknown/);
  }
  assert.equal(status.complete, false);
});

test("supplying every fact makes the readout complete, so unknown is a real distinction", () => {
  // The control for the test above: without this, a readout that reported everything unknown would pass.
  const status = describeBackend(safehouseBackend, {
    profile: "solo v1",
    overlay: "none",
    keychain: "not needed",
    platform: "darwin",
  });
  assert.equal(status.complete, true);
  assert.ok(status.facts.every((entry) => entry.confidence === "stated"));
});

test("both backends report the SAME keys in the SAME order, so two machines are comparable", () => {
  const keys = (backend: SandboxBackend) => describeBackend(backend).facts.map((entry) => entry.key);
  assert.deepEqual(keys(safehouseBackend), keys(boxBackend));
});

test("the prose and the machine-readable form carry the same keys", () => {
  // A script and a reader disagreeing about the same machine is the defect this prevents.
  const status = describeBackend(safehouseBackend, { profile: "solo v1" });
  const json = statusJson(status);
  const decides = json["decides"] as Record<string, unknown>;
  assert.deepEqual(Object.keys(decides), status.facts.map((entry) => entry.key));
  const prose = formatStatus(status);
  for (const entry of status.facts) assert.ok(prose.includes(entry.key), entry.key + " must appear in the prose");
});

test("the prose says plainly that an unknown is a question nobody asked", () => {
  // Otherwise a reader learns to read UNKNOWN as "fine, but unlabelled".
  const prose = formatStatus(describeBackend(safehouseBackend));
  assert.match(prose, /An unknown is a question/);
  assert.match(prose, /not an absence of problems/);
});

test("a limit states that the readout reports declarations, not measurements", () => {
  // The honest ceiling of this command. Without it, a green readout reads as a verified boundary.
  for (const backend of [safehouseBackend, boxBackend]) {
    assert.ok(limitsOf(backend.capabilities).some((limit) => /DECLARES/.test(limit)));
  }
});
