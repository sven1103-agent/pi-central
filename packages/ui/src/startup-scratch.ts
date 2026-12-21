/**
 * The one automatic session start a window may make.
 *
 * The marks are tab-scoped: a reload while the first start is still in flight must not send a second
 * `start`, while a genuinely new window may still open its own scratch session. The App also checks
 * only its first ready snapshot, so emptying the fleet later never starts something unasked.
 */
export const STARTUP_SCRATCH_KEY = "pi-central.startup-scratch";

export interface StartupScratchStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * A second tab-scoped mark for browsers that deny web storage. `window.name` survives a reload but not
 * a new window. The key is namespaced and the value contains no session data.
 */
export function windowNameStorage(): StartupScratchStorage {
  return {
    getItem(key) {
      if (typeof window === "undefined") return null;
      const prefix = `${key}=`;
      return window.name.startsWith(prefix) ? window.name.slice(prefix.length) : null;
    },
    setItem(key, value) {
      if (typeof window !== "undefined") window.name = `${key}=${value}`;
    },
  };
}

export function claimStartupScratch(
  facts: { ready: boolean; liveCount: number; setupBlocked: boolean },
  storage: StartupScratchStorage,
  secondary?: StartupScratchStorage,
): boolean {
  if (!facts.ready || facts.liveCount > 0 || facts.setupBlocked) return false;
  const marked = storage.getItem(STARTUP_SCRATCH_KEY) ?? secondary?.getItem(STARTUP_SCRATCH_KEY);
  if (marked !== null && marked !== undefined) return false;
  storage.setItem(STARTUP_SCRATCH_KEY, "requested");
  secondary?.setItem(STARTUP_SCRATCH_KEY, "requested");
  return true;
}
