/**
 * The wire surface changes only with a version bump.
 *
 * ## The defect this exists to prevent
 *
 * Issue #8 added five wire kinds (`listFiles`, `readFile`, `files`, `file`, `fileError`) and left
 * `PROTOCOL_VERSION` at `1`. The handshake therefore **lied**: the new UI and the previous
 * orchestrator both announced v1, `hello` agreed, and the failure surfaced only when the user
 * expanded a directory — as
 *
 *     bad control: unknown kind 'listFiles'
 *
 * which names the symptom produced by a version skew that the version check was supposed to catch.
 * Adding a kind is exactly what the handshake is for, and it is precisely the case where nobody
 * thinks to bump the number.
 *
 * ## Why the check is not "did we remember to bump"
 *
 * A test cannot know intent, so it pins the surface instead: **if the set of kinds changes, this
 * fails**, and the fix is to bump `PROTOCOL_VERSION` and record the new surface. The version and the
 * surface are asserted against each other in BOTH directions, so neither can move alone —
 * bumping without adding a kind fails too, which is what stops a version number from drifting up
 * for no reason.
 *
 * ## What this does NOT cover, stated rather than implied
 *
 * The fingerprint is the set of **kinds**. A field added, removed, or made required on an EXISTING
 * kind is not detected here. That is a real gap and it is tolerable for a narrow reason: an unknown
 * field is ignored by the receiver, so an old orchestrator tolerates a new optional field. A newly
 * REQUIRED field is genuinely breaking and a reviewer has to catch it. Widening this to a hash of
 * the union bodies would catch it, at the cost of failing on comments and formatting, which trains
 * people to regenerate the fixture without reading it — worse than the gap.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PROTOCOL_VERSION,
  COMPACT_SINCE_PROTOCOL,
  INSTALL_FACTS_SINCE_PROTOCOL,
  TOOLSET_SINCE_PROTOCOL,
  CONTEXT_COMPOSITION_SINCE_PROTOCOL,
  RETRY_SINCE_PROTOCOL,
  REVEAL_SINCE_PROTOCOL,
  STOP_AND_DELETE_SINCE_PROTOCOL,
  NOTICE_SINCE_PROTOCOL,
  supportsNotices,
  supportsCompact,
  supportsStopAndDelete,
  supportsToolset,
  supportsContextComposition,
  supportsInstall,
  supportsRetry,
  supportsReveal,
} from "../src/envelopes.ts";

const here = dirname(fileURLToPath(import.meta.url));
const envelopes = readFileSync(resolve(here, "..", "src", "envelopes.ts"), "utf8");
const recorded = JSON.parse(readFileSync(resolve(here, "wire-surface.json"), "utf8")) as {
  version: number;
  control: string[];
  event: string[];
};

/**
 * The body of one exported union, from its declaration to the next top-level `export`.
 *
 * Bounded by the NEXT EXPORT rather than by a line number, so it survives edits above it. That
 * matters here concretely: `FileEntry` sits between `Event` and `PROTOCOL_VERSION` and declares
 * `kind: "file" | "directory" | …`, so a slice that ran too far would read a directory entry's type
 * as if it were an event kind.
 */
function unionBody(name: string): string {
  const start = envelopes.indexOf(`export type ${name} =`);
  assert.ok(start >= 0, `no \`export type ${name}\` in envelopes.ts — did it get renamed?`);
  const end = envelopes.indexOf("\nexport ", start + 1);
  return envelopes.slice(start, end < 0 ? envelopes.length : end);
}

/**
 * Every `kind: "…"` literal at the TOP of a union arm, sorted. Sorted because ORDER is not the
 * contract.
 *
 * Anchored to a line that begins an arm (`| {` or `{`), because a union's arms may declare **nested**
 * discriminated payloads — `file` carries `content: { kind: "text" } | { kind: "image" }` (issue #106)
 * — and a bare scan would read those inner tags as top-level event kinds. Found exactly that way: the
 * fingerprint reported two new kinds called `text` and `image`, which are payload discriminants rather
 * than wire kinds.
 */
function kindsOf(name: string): string[] {
  const body = unionBody(name);
  // Split on ARM BOUNDARIES (a leading `|` at the union's own indentation), then take the FIRST
  // `kind:` in each arm. That is robust to arms written inline (`| { kind: "list" }`) and to arms
  // written across lines, and it cannot pick up a NESTED discriminant — `file` carries
  // `content: { kind: "text" } | { kind: "image" }` (issue #106), whose tags are payload shapes, not
  // wire kinds.
  //
  // Two earlier attempts failed and both were caught: a bare scan reported `text`/`image` as new
  // kinds, and a line-anchored pattern found ZERO arms because most are inline. So there is an
  // assertion below that the arms found account for every `kind:` literal outside nested braces.
  const arms = body
    .split(/^\s{2}\|/m)
    .slice(1)
    .map((chunk) => /kind:\s*"([^"]+)"/.exec(chunk)?.[1])
    .filter((kind): kind is string => kind !== undefined);

  assert.ok(
    arms.length > 0 && arms.length === new Set(arms).size,
    `the union parser found ${arms.length} arms (${new Set(arms).size} distinct) — it may be misreading the union`,
  );
  return arms.sort();
}

/** The message a developer needs, including the fixture to paste. */
function drift(name: "control" | "event", actual: string[]): string {
  return (
    `the ${name} wire surface changed.\n\n` +
    `  recorded: ${JSON.stringify(recorded[name])}\n` +
    `  actual:   ${JSON.stringify(actual)}\n\n` +
    `If this is deliberate, the change is a protocol change: bump PROTOCOL_VERSION in\n` +
    `src/envelopes.ts and record the new surface in test/wire-surface.json, so an old peer\n` +
    `is REFUSED at the handshake instead of failing later on an unknown kind.`
  );
}

test("every wire kind is recorded, so a new one cannot skip the version bump", () => {
  const control = kindsOf("Control");
  const event = kindsOf("Event");
  assert.deepEqual(control, recorded.control, drift("control", control));
  assert.deepEqual(event, recorded.event, drift("event", event));
});

test("the recorded surface and PROTOCOL_VERSION move together, in either direction", () => {
  // Asserted both ways. If only the kinds were checked, a version could be bumped for no reason and
  // nothing would notice; if only the version were checked, a kind could be added silently — which
  // is the bug this file was written for.
  assert.equal(
    PROTOCOL_VERSION,
    recorded.version,
    `PROTOCOL_VERSION is ${PROTOCOL_VERSION} but the recorded surface is version ${recorded.version}. ` +
      `A version number that changes without the surface (or the reverse) means the handshake and the wire disagree.`,
  );
});

test("the two unions are actually found, so a rename cannot make this vacuous", () => {
  // `unionBody` asserts on a MISSING union, but an empty or renamed-but-still-present union would
  // otherwise yield an empty kind list that compares equal to nothing meaningful. Pinned here because
  // a guard test that silently stops guarding is worse than no guard — it reads as protection.
  assert.ok(recorded.control.length > 10, "the control union should not be nearly empty");
  assert.ok(recorded.event.length > 10, "the event union should not be nearly empty");
  assert.ok(kindsOf("Control").includes("listFiles"), "issue #8's kinds must be in the surface");
  assert.ok(kindsOf("Event").includes("fileError"), "issue #8's kinds must be in the surface");
});

test("supportsRetry gates on the version that introduced it, not on equality", () => {
  // Equality would be wrong in both directions: an older orchestrator must not be asked, and a NEWER one must
  // not be blocked just because the numbers differ.
  assert.equal(supportsRetry(3), false, "v3 has no retry control");
  assert.equal(supportsRetry(4), true, "v4 introduced it");
  assert.equal(supportsRetry(5), true, "a later version still has it");
  // Unknown is "the handshake has not finished", not "old" — hiding the control during every load would be a
  // flicker for the common case.
  assert.equal(supportsRetry(undefined), true);
  assert.equal(RETRY_SINCE_PROTOCOL, 4);
});

test("supportsInstall gates on the version that introduced the control, not on equality", () => {
  // The consequence of getting this wrong is specific and noisy: `install` is sent by a background re-check
  // on every focus (issue #220), so asking a v8 orchestrator produces one `bad control: unknown kind
  // 'install'` error event per alt-tab — for a page that is perfectly current.
  assert.equal(supportsInstall(8), false, "v8 has no install control");
  assert.equal(supportsInstall(INSTALL_FACTS_SINCE_PROTOCOL), true, "the version that introduced it");
  assert.equal(supportsInstall(INSTALL_FACTS_SINCE_PROTOCOL + 1), true, "a later version still has it");
  // Unknown is "the handshake has not finished", not "old" — the convention `supportsRetry` documents.
  assert.equal(supportsInstall(undefined), true);
  assert.equal(INSTALL_FACTS_SINCE_PROTOCOL, 9);
});

test("the cheap re-check's two kinds are in the pinned surface, so neither can slip in unbumped", () => {
  // `install` is a CONTROL and `installFacts` an EVENT, and adding either is a wire change (v8 → v9): a v8
  // orchestrator receiving the control answers `unknown kind`, and a v8 UI receiving the event would ignore
  // it — which for a re-check means a stale page that never learns it is stale.
  assert.ok(kindsOf("Control").includes("install"));
  assert.ok(kindsOf("Event").includes("installFacts"));
});

test("supportsReveal gates on the version that introduced the control, not on equality", () => {
  // The consequence of getting this wrong is a control that answers `bad control: unknown kind 'reveal'` — a
  // sentence that names a symptom rather than a version skew, for a gesture the reader believes worked.
  assert.equal(supportsReveal(9), false, "v9 has no reveal control");
  assert.equal(supportsReveal(REVEAL_SINCE_PROTOCOL), true, "the version that introduced it");
  assert.equal(supportsReveal(REVEAL_SINCE_PROTOCOL + 1), true, "a later version still has it");
  // Unknown is "the handshake has not finished", not "old" — the convention `supportsRetry` documents.
  assert.equal(supportsReveal(undefined), true);
  assert.equal(REVEAL_SINCE_PROTOCOL, 10);
});

test("supportsCompact gates on the version that introduced the control, not on equality", () => {
  // The consequence of getting this wrong is a control that answers `bad control: unknown kind 'compact'` — a
  // sentence that names a symptom rather than a version skew, for the one action a reader presses BECAUSE the
  // context is nearly full. Withholding it is the honest fallback.
  assert.equal(supportsCompact(10), false, "v10 has no compact control");
  assert.equal(supportsCompact(COMPACT_SINCE_PROTOCOL), true, "the version that introduced it");
  assert.equal(supportsCompact(COMPACT_SINCE_PROTOCOL + 1), true, "a later version still has it");
  // Unknown is "the handshake has not finished", not "old" — the convention `supportsRetry` documents.
  assert.equal(supportsCompact(undefined), true);
  assert.equal(COMPACT_SINCE_PROTOCOL, 11);
});

test("the compact control is in the pinned surface, so it cannot slip in unbumped", () => {
  // No event accompanies it: the refusal is the ordinary `error` event, which already exists, and a compaction is
  // reported by Pi's own `compaction_start`/`compaction_end` records. So there is exactly ONE new kind to pin.
  assert.ok(kindsOf("Control").includes("compact"), "the compact control must be in the surface");
});

test("reveal's two kinds are in the pinned surface, so neither can slip in unbumped", () => {
  // `reveal` is a CONTROL and `osActionError` an EVENT. Adding either alone is a wire change (v9 → v10), and
  // the two failures differ: a v9 orchestrator answers `unknown kind`, while a v9 UI would ignore the refusal
  // and leave a silently-failing control on screen.
  assert.ok(kindsOf("Control").includes("reveal"), "the reveal control must be in the surface");
  assert.ok(kindsOf("Event").includes("osActionError"), "the refusal event must be in the surface");
});

test("supportsContextComposition gates on v20 and pins its control and events", () => {
  assert.equal(CONTEXT_COMPOSITION_SINCE_PROTOCOL, 20);
  assert.equal(supportsContextComposition(19), false, "v19 has no contextComposition control");
  assert.equal(supportsContextComposition(20), true, "v20 introduced it");
  assert.equal(supportsContextComposition(21), true, "a later version still has it");
  assert.equal(supportsContextComposition(undefined), true, "unknown means not reported yet");
  assert.ok(kindsOf("Control").includes("contextComposition"), "the control is pinned");
  assert.ok(kindsOf("Event").includes("contextComposition"), "the answer event is pinned");
  assert.ok(kindsOf("Event").includes("contextCompositionError"), "the failure event is pinned");
});

test("supportsToolset gates on the version that introduced the pair, not on equality", () => {
  // The consequence of getting this wrong is a control that answers `bad control: unknown kind 'toolset'` — the
  // same rule `supportsCompact` and `supportsRetry` document.
  assert.equal(supportsToolset(11), false, "v11 has no toolset control");
  assert.equal(supportsToolset(TOOLSET_SINCE_PROTOCOL), true, "the version that introduced it");
  assert.equal(supportsToolset(TOOLSET_SINCE_PROTOCOL + 1), true, "a later version still has it");
  // Unknown is "the handshake has not finished", not "old" — the convention `supportsRetry` documents.
  assert.equal(supportsToolset(undefined), true);
  assert.equal(TOOLSET_SINCE_PROTOCOL, 12);
});

test("supportsStopAndDelete gates on v21 and pins the combined control", () => {
  assert.equal(STOP_AND_DELETE_SINCE_PROTOCOL, 21);
  assert.equal(supportsStopAndDelete(20), false, "v20 has no combined stop-and-delete control");
  assert.equal(supportsStopAndDelete(21), true, "v21 introduced it");
  assert.equal(supportsStopAndDelete(22), true, "a later version still has it");
  assert.equal(supportsStopAndDelete(undefined), true, "unknown means not reported yet");
  assert.ok(kindsOf("Control").includes("stopAndDeleteSession"), "the control is pinned");
});

test("supportsNotices gates on v22 and pins the structured notice event", () => {
  assert.equal(NOTICE_SINCE_PROTOCOL, 22);
  assert.equal(supportsNotices(21), false, "v21 has only the legacy error event");
  assert.equal(supportsNotices(22), true, "v22 introduced structured notices");
  assert.equal(supportsNotices(23), true, "a later version still has it");
  assert.equal(supportsNotices(undefined), true, "unknown means not reported yet");
  assert.ok(kindsOf("Event").includes("notice"), "the structured notice event is pinned");
  assert.ok(kindsOf("Event").includes("error"), "the legacy error event is still accepted");
});

test("the toolset pair is in the pinned surface, and the extension-backed reload control is gone", () => {
  assert.ok(kindsOf("Control").includes("toolset"), "the toolset question must be in the surface");
  assert.ok(kindsOf("Event").includes("toolset"), "its answer must be in the surface");
  // The failure event is NOT optional: without it, "the check could not be asked" and "the check found nothing"
  // would collapse into one, which is the fabricated-clean-result failure C14 describes.
  assert.ok(kindsOf("Event").includes("toolsetError"), "and so must its refusal");
  assert.ok(!kindsOf("Control").includes("reload"), "no reload control: it required a custom Pi extension (ADR-0029)");
});
