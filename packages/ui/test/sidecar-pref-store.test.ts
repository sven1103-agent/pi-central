/**
 * The reader's browser answer belongs to the installation, and both ends spell it the same way (issue #316).
 *
 * ## The defect
 *
 * A restored session came back without its browser. The switch's answer lived only in localStorage, and the
 * orchestrator reopens the reader's sessions **before any window is connected** — so at the moment the answer was
 * needed, the only reachable one was the installation's default.
 *
 * ## Two defects, actually, and the second was invisible
 *
 * The key was "pi-central:session-browser" — a COLON. The preference store's isPrefsKey accepts [a-z0-9.-] only
 * (ADR-0019), so every write was dropped with a single stderr line: the switch looked like it saved, and the value
 * never reached preferences.json. Moving the answer to the installation would have fixed nothing on its own, because
 * the store would have refused it too.
 *
 * ## How these can fail
 *
 *   - changing the key on one side only fails "read from the store, not from a literal", because that test reads the
 *     orchestrator's source rather than a string;
 *   - writing the pre-release colon spelling fails "the store ACCEPTS the key", which asks isPrefsKey directly;
 *   - removing the legacy read fails "a pre-release answer is carried over";
 *   - removing remove() from the write path fails "no opinion is stored as ABSENCE".
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SIDECAR_PREF_KEY, parseSidecarPref, serializeSidecarPref } from "@pi-central/protocol";
import { isPrefsKey } from "../../orchestrator/src/prefs-store.ts";
import { PrefsStore } from "../src/prefs-store.ts";
import {
  LEGACY_SIDECAR_PREF_KEY,
  SIDECAR_PREFS_KEY,
  effectiveSidecar,
  readSidecarPref,
  writeSidecarPref,
} from "../src/sidecar-prefs.ts";

/** A localStorage stand-in, one origin's. */
function memoryStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => void map.delete(key),
    setItem: (key: string, value: string) => void map.set(key, value),
  } as Storage;
}

/**
 * The orchestrator, as a stand-in: it holds the map and answers getPrefs / setPrefs.
 *
 * initialise() is awaited, because a PrefsStore is EMPTY until it has asked the installation — that is the whole
 * migration — and a test that skipped it would be asserting against a store the page never has.
 */
async function orchestrator(initial: Record<string, string> = {}): Promise<{
  /**
   * What the INSTALLATION holds, read at call time.
   *
   * A function rather than a field on purpose: destructuring a getter captures its value at destructure time, and the
   * whole point here is to read it AFTER the write.
   */
  installation: () => Record<string, string>;
  store: PrefsStore;
}> {
  const held: { prefs: Record<string, string> } = { prefs: { ...initial } };
  let target: PrefsStore | undefined;
  const store = new PrefsStore({
    protocol: () => 13,
    send: (control) => {
      if (control.kind === "setPrefs") {
        held.prefs = { ...(control.prefs as Record<string, string>) };
        queueMicrotask(() => target?.accept({ kind: "prefs", prefs: held.prefs }));
      }
      if (control.kind === "getPrefs") {
        queueMicrotask(() => target?.accept({ kind: "prefs", prefs: held.prefs }));
      }
      return true;
    },
    seed: memoryStorage(),
  });
  target = store;
  await store.initialise();
  return { installation: () => held.prefs, store };
}

test("the store ACCEPTS the key — the colon spelling it used to have was refused on every write", () => {
  // The defect, directly: isPrefsKey is what dropped it, so asserting the key against the same function is the
  // closest a unit test gets to "the write reaches the file".
  assert.equal(isPrefsKey(SIDECAR_PREF_KEY), true, "the preference key must be one the store keeps");
  assert.equal(isPrefsKey(LEGACY_SIDECAR_PREF_KEY), false, "and the pre-release spelling must NOT be — that is the bug");
});

test("the orchestrator reads the shared constant, not a literal of its own", () => {
  // Not "the strings match today" but "there is one string": both ends import the protocol's constant. A literal on
  // either side is what would let a rename produce a silent "no opinion" on the end that did not change.
  assert.equal(SIDECAR_PREFS_KEY, SIDECAR_PREF_KEY, "the UI's key IS the protocol's key");
  const supervisor = readFileSync(new URL("../../orchestrator/src/supervisor.ts", import.meta.url), "utf8");
  assert.match(
    supervisor,
    /readPref\(this\.#config\.stateRoot, SIDECAR_PREF_KEY,/,
    "the restore must read the shared key, so the switch and the restore cannot drift",
  );
});

test("a value written through the switch reaches the installation's map", async () => {
  const { store, installation } = await orchestrator();
  writeSidecarPref(store, true);
  assert.equal(store.get(SIDECAR_PREFS_KEY), "on", "the page reads its own answer back");
  assert.equal(store.flush(), true, "and the write is performed");
  // The fake answers on a microtask, as a socket does: the write is one round trip, not a synchronous assignment.
  await Promise.resolve();
  assert.equal(installation()[SIDECAR_PREF_KEY], "on", "the installation now holds the reader's answer");
});

test("a stored answer is read back through the store, not from the browser origin", async () => {
  // The point of the migration: the answer arrives from the installation, so it survives a change of port
  // (ADR-0019) — and is therefore readable at startup, before any window connects.
  const { store } = await orchestrator({ [SIDECAR_PREF_KEY]: "off" });
  assert.equal(readSidecarPref(store), false, "an explicit off from the installation must outrank the default");
});

test("a pre-release answer in localStorage is carried over instead of lost", async () => {
  // A reader who turned the switch on before this release has their answer in exactly one place. Losing it would
  // silently re-apply the installation default, which is the report ADR-0019 exists to end.
  const legacy = memoryStorage({ [LEGACY_SIDECAR_PREF_KEY]: "on" });
  const { store } = await orchestrator();
  const previous = globalThis.localStorage;
  globalThis.localStorage = legacy;
  try {
    assert.equal(readSidecarPref(store), true, "the old answer must still count");
  } finally {
    globalThis.localStorage = previous;
  }
});

test("the installation wins over the pre-release answer, so a later choice is not overwritten", async () => {
  const legacy = memoryStorage({ [LEGACY_SIDECAR_PREF_KEY]: "on" });
  const { store } = await orchestrator({ [SIDECAR_PREF_KEY]: "off" });
  const previous = globalThis.localStorage;
  globalThis.localStorage = legacy;
  try {
    assert.equal(readSidecarPref(store), false, "once the installation holds an answer, that answer is the reader's");
  } finally {
    globalThis.localStorage = previous;
  }
});

test("no opinion is stored as ABSENCE, so the installation default can take effect again", async () => {
  // The three-valued contract: undefined is not false. Written as a sentinel it would be a choice — and a choice
  // whose meaning is "the default applies" is exactly the confusion the picker's checkbox suffered twice.
  const { store, installation } = await orchestrator({ [SIDECAR_PREF_KEY]: "on" });
  writeSidecarPref(store, undefined);
  assert.equal(store.get(SIDECAR_PREF_KEY), null, "the page holds no opinion again");
  store.flush();
  await Promise.resolve();
  assert.equal(SIDECAR_PREF_KEY in installation(), false, "and neither does the installation");
  // Which means a default set later still applies.
  assert.equal(effectiveSidecar(readSidecarPref(store), true, true), true);
});

test("a storage that refuses is no opinion, never a throw", async () => {
  // Private mode and an opaque origin both throw on access. The switch still works for the window; it just cannot
  // remember, which is a smaller promise honestly kept (ADR-0019).
  const refusing = {
    get length() {
      return 0;
    },
    clear: () => {},
    getItem: () => {
      throw new Error("SecurityError");
    },
    key: () => null,
    removeItem: () => {},
    setItem: () => {},
  } as Storage;
  const previous = globalThis.localStorage;
  globalThis.localStorage = refusing;
  try {
    // No installation store either (an old peer), so both sources refuse: still no opinion, still no throw.
    const { store } = await orchestrator();
    assert.equal(readSidecarPref(store), undefined, "a refusing storage leaves the installation default in charge");
  } finally {
    globalThis.localStorage = previous;
  }
});

test("the wire spelling round-trips, and junk is no opinion", () => {
  assert.equal(parseSidecarPref("on"), true);
  assert.equal(parseSidecarPref("off"), false);
  for (const junk of [null, undefined, "", "true", "false", "1", "0", "yes"]) {
    assert.equal(parseSidecarPref(junk), undefined, "not a stored answer: " + JSON.stringify(junk));
  }
  assert.equal(serializeSidecarPref(true), "on");
  assert.equal(serializeSidecarPref(false), "off");
  assert.equal(serializeSidecarPref(undefined), null, "no opinion is absence, not a sentinel string");
});
