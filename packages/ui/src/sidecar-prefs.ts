/**
 * The reader's choice for whether a session gets a browser (ADR-0018 §15c).
 *
 * ## Why this is a preference and not a launch flag
 *
 * It was `PI_CENTRAL_SIDECAR=1` and nothing else, which made the environment the only way to turn the feature on. That
 * works in a terminal and fails in exactly the case this product advertises: a dock PWA or a `.app` launched from
 * Finder inherits no shell environment, so the reader could not reach the feature at all and nothing told them why.
 *
 * `PI_CENTRAL_SIDECAR=1` still sets the DEFAULT, so an existing wrapper keeps working and a scripted launch stays
 * declarative. What changes is that the reader can now disagree with it from inside the app.
 *
 * ## Why the INSTALLATION holds it, and not one browser origin
 *
 * It began in `localStorage`, beside `railPrefs`, on the argument that a browser preference is per reader. That was
 * right and the storage was wrong: `localStorage` is partitioned per origin, and the desktop shell launches this
 * process with `--port 0` (ADR-0013 §4), so every launch is a new origin with an empty bucket (ADR-0019).
 *
 * The consequence was not a lost setting. The orchestrator reopens the reader's sessions **before any client is
 * connected** (issue #316), so at the moment a restored session needs its answer, the only answer reachable was the
 * installation default — and a reader who had turned the switch on came back to a fleet with no browsers and nothing
 * saying so. Written into the installation's store, the answer exists at startup, in a file the orchestrator can read
 * whether or not a window is open.
 *
 * ## Not a remembered server-side default; the same single answer, stored durably
 *
 * The three-valued field below is what the earlier design was protecting, and it is preserved exactly: `undefined` is
 * "no opinion" and falls through to the installation's default, `false` and `true` are the reader overruling it either
 * way. What made a stored copy dangerous before was that there were TWO sources — a switch in the page and a default in
 * the orchestrator — which could disagree. There is now one source, read by both ends through
 * `SIDECAR_PREF_KEY` (`@pi-central/protocol`), so no second answer exists to drift from what is on screen.
 *
 * ## Validated on read, because a store outlives upgrades
 *
 * Anything but the two strings below is treated as "no opinion", and no opinion means the installation's default
 * decides. Never `undefined` versus `false` confusion: that ambiguity is what made the picker's checkbox decorative.
 */
import {
  SIDECAR_PREF_KEY,
  parseSidecarPref,
  serializeSidecarPref,
  type SidecarPref,
} from "@pi-central/protocol";

/*
 * The three-value type and both conversions live in the PROTOCOL (issue #316), not here, because the orchestrator reads
 * this same key at startup to decide what a restored session gets. A parser on one side only would let a spelling the
 * writer emits become "no opinion" to the reader — and the direction that costs is the one where a reader's `false`
 * quietly turns back into the installation's default. Re-exported so a call site reads as it did before.
 */
export { parseSidecarPref, serializeSidecarPref, type SidecarPref };

/**
 * The key, re-exported so a call site reads naturally.
 *
 * Note that this is the INSTALLATION's spelling (`pi-central.`, a dot). The key before this release was
 * `pi-central:session-browser` — a colon, which the preference store refuses (`isPrefsKey`), so the switch appeared to
 * save and never persisted. `SIDECAR_PREF_KEY` in the protocol explains why the name is shared rather than local.
 */
export const SIDECAR_PREFS_KEY = SIDECAR_PREF_KEY;

/**
 * The key this preference was written under before the store refused it.
 *
 * Kept for ONE migration and then never again: a reader who turned the switch on before this release has their answer
 * in `localStorage` under this name, and dropping it would silently re-apply the installation default — the same
 * "your setting is gone" report ADR-0019 exists to end.
 */
export const LEGACY_SIDECAR_PREF_KEY = "pi-central:session-browser";

/**
 * What a NEW session should actually get, from the reader's choice and the installation's default.
 *
 * The reader wins when they have an opinion. This is the same precedence the orchestrator applies to a `start` request
 * (`sidecar === false` outranks `config.sidecar`) and to a restored session (which applies `effectiveSidecar` itself
 * against the same stored value), stated once here so the UI never has to guess — and so the switch can be rendered
 * already showing the answer rather than looking switched off while sessions keep getting browsers.
 */
export function effectiveSidecar(pref: SidecarPref, offered: boolean, installDefault: boolean): boolean {
  if (!offered) return false;
  if (pref !== undefined) return pref;
  return installDefault;
}

/** How this file reaches the reader's store: the prefs store's synchronous `get`, and its `set`. */
export interface SidecarPrefStore {
  get: (key: string) => string | null;
  set: (key: string, value: string) => void;
}

/**
 * Read the stored choice.
 *
 * Three sources, in order, and the order is the migration:
 *
 *   1. the installation's store, through `get`;
 *   2. the pre-release key in `localStorage`, which is the ONLY place a reader who used the switch before this release
 *      has an answer;
 *   3. nothing — "no opinion", so the installation's default decides.
 *
 * Step 2 is a plain `localStorage` read rather than a store read because the old key is not one the store accepts: it
 * was never in the installation's map, which is precisely the defect. The store's own `get` would fall through to its
 * seed and find it too, but only when the seed happens to be the reader's real origin — and the whole reason this
 * preference moved is that the origin changes. Reading the legacy key directly, once, is what makes the migration work
 * on the launch after the upgrade.
 *
 * A storage that refuses (private mode, opaque origin) must not lose the preference, so a throw is `undefined` and not
 * a crash: the switch still works for this window and the value is written to the installation on the next change.
 */
export function readSidecarPref(store: SidecarPrefStore): SidecarPref {
  const stored = parseSidecarPref(store.get(SIDECAR_PREFS_KEY));
  if (stored !== undefined) return stored;
  try {
    return parseSidecarPref(localStorage.getItem(LEGACY_SIDECAR_PREF_KEY));
  } catch {
    return undefined;
  }
}

/**
 * Persist the choice to the installation.
 *
 * A failure is silent HERE and reported by the store's own flush: `set` cannot throw by design (ADR-0019), and a
 * preference that cannot be saved must not break the gesture that set it. The one thing this function owns is that a
 * "no opinion" is written as a REMOVAL rather than as a sentinel string, so `get` sees absence and the installation's
 * default applies again.
 */
export function writeSidecarPref(store: SidecarPrefStore, pref: SidecarPref): void {
  if (pref === undefined) {
    /*
     * Removing rather than writing "": the store is a map of strings, so an empty value would parse as "no opinion"
     * but would also mean "this reader has chosen something", which is a different statement from "nothing chosen" —
     * and it is the statement that stops a future `PI_CENTRAL_SIDECAR=1` from taking effect.
     *
     * `PrefsStore.remove` is the only way to express a deletion through a whole-map write (ADR-0019), and the caller
     * that reaches here always holds the real store, which has it. A store without `remove` (a test double, an older
     * caller) falls back to writing nothing at all: no write is better than a wrong one.
     */
    const removable = (store as SidecarPrefStore & { remove?: (key: string) => void }).remove;
    if (removable !== undefined) removable.call(store, SIDECAR_PREFS_KEY);
    return;
  }
  store.set(SIDECAR_PREFS_KEY, serializeSidecarPref(pref) as string);
}
