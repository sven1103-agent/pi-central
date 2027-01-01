/**
 * Operating-system completion notification preferences (SN-5).
 *
 * Two keys in the existing installation preference store, parsed here beside their own serialisers. Unknown values
 * degrade to the defaults rather than to a broken setting: the installation file outlives upgrades.
 */

export type CompletionToggle = "on" | "off";

export interface CompletionPrefs {
  /** Notify when a task finishes. */
  enabled: CompletionToggle;
  /** Only notify when Pi Central is not focused. */
  backgroundOnly: CompletionToggle;
}

export const COMPLETION_NOTIFICATIONS_KEY = "pi-central.completion-notifications";
export const COMPLETION_NOTIFICATIONS_BACKGROUND_ONLY_KEY =
  "pi-central.completion-notifications-background-only";

export function defaultCompletionPrefs(): CompletionPrefs {
  return { enabled: "on", backgroundOnly: "off" };
}

/** Parse one `"on"`/`"off"` key; anything else becomes the default. */
export function parseCompletionToggle(raw: string | null | undefined, fallback: CompletionToggle): CompletionToggle {
  return raw === "on" || raw === "off" ? raw : fallback;
}

export function serializeCompletionToggle(value: CompletionToggle): string {
  return value;
}

/** Read both preferences through the store's reader; missing or unknown values become the defaults. */
export function loadCompletionPrefs(read: (key: string) => string | null): CompletionPrefs {
  const defaults = defaultCompletionPrefs();
  return {
    enabled: parseCompletionToggle(read(COMPLETION_NOTIFICATIONS_KEY), defaults.enabled),
    backgroundOnly: parseCompletionToggle(read(COMPLETION_NOTIFICATIONS_BACKGROUND_ONLY_KEY), defaults.backgroundOnly),
  };
}

/** Validate a raw pair (used by tests and by callers that already hold strings). */
export function parseCompletionPrefs(raw: {
  enabled?: string | null | undefined;
  backgroundOnly?: string | null | undefined;
}): CompletionPrefs {
  const defaults = defaultCompletionPrefs();
  return {
    enabled: parseCompletionToggle(raw.enabled, defaults.enabled),
    backgroundOnly: parseCompletionToggle(raw.backgroundOnly, defaults.backgroundOnly),
  };
}
