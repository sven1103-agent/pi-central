import { readFileSync } from "node:fs";
import { join } from "node:path";
/**
 * Electron main-process completion notifications (SN-6), as pure decisions.
 *
 * The renderer's web-notification permission remains denied by `window-security.ts`; this adapter consumes the same
 * `completion` protocol event and the two installation preference keys, then creates an Electron native Notification
 * in the main process. No preload or IPC is added.
 */
export interface ElectronCompletionPrefs {
  enabled: "on" | "off";
  backgroundOnly: "on" | "off";
}

export type ElectronNotificationPermission = "granted" | "default" | "denied" | "unsupported";

export interface ElectronCompletionNotificationInput {
  supported: boolean;
  prefs: ElectronCompletionPrefs;
  /**
   * Focused means the window exists, is not destroyed, is not minimized, and `window.isFocused()` is true.
   * `undefined` means there is no live window.
   */
  focused: boolean | undefined;
  /**
   * `default` is a supported platform whose OS authorization has not been observed. Electron offers no separate
   * authorization probe, so delivery is attempted and a native `failed` event changes this to `denied`.
   */
  permission: ElectronNotificationPermission;
}

export interface ElectronNotificationLike {
  onclick: ((...args: unknown[]) => void) | null;
  on?: ((event: string, listener: (...args: unknown[]) => void) => unknown) | undefined;
  show(): void;
  close?(): void;
}

export type ElectronNotificationFactory = (options: { title: string; body: string }) => ElectronNotificationLike;

export interface ElectronCompletionPayload {
  completionId: string;
  sessionId: string;
  sessionName: string;
  outcome: string;
  excerpt: string;
}

export type ElectronCompletionPrefsRead =
  | { ok: true; prefs: ElectronCompletionPrefs }
  | { ok: false; reason: string };

export const ELECTRON_COMPLETION_DEFAULTS: ElectronCompletionPrefs = { enabled: "on", backgroundOnly: "on" };

function utf8Bytes(codePoint: number): number {
  if (codePoint <= 0x7f) return 1;
  if (codePoint <= 0x7ff) return 2;
  if (codePoint <= 0xffff) return 3;
  return 4;
}

/** Cut to at most `maxBytes` UTF-8 bytes without splitting a code point (the same rule as the browser adapter). */
export function truncateUtf8(text: string, maxBytes: number): string {
  let bytes = 0;
  let out = "";
  for (const character of text) {
    const width = utf8Bytes(character.codePointAt(0) ?? 0);
    if (bytes + width > maxBytes) break;
    bytes += width;
    out += character;
  }
  return out;
}

/** The Electron notification title: session name bounded to 100 UTF-8 bytes at a code-point boundary. */
export function electronNotificationTitle(sessionName: string): string {
  return truncateUtf8(sessionName, 100);
}

/** Pure decision: whether a completion should be shown through Electron's native Notification. */
export function shouldShowElectronCompletion(
  input: ElectronCompletionNotificationInput,
  outcome: string,
): boolean {
  if (outcome !== "completed") return false;
  if (input.prefs.enabled !== "on") return false;
  if (input.prefs.backgroundOnly === "on" && input.focused === true) return false;
  if (!input.supported) return false;
  if (input.permission === "denied" || input.permission === "unsupported") return false;
  return true;
}

/**
 * Show one Electron notification. Never throws: constructor/show failures and the native `failed` event are logged
 * and swallowed, and the completion ID is recorded only after `show()` succeeded.
 */
export function notifyElectronCompletion(
  completion: ElectronCompletionPayload,
  input: ElectronCompletionNotificationInput,
  factory: ElectronNotificationFactory | undefined,
  handled: Set<string>,
  log: (message: string) => void,
  onClick: () => void,
  onFailed?: () => void,
): ElectronNotificationLike | undefined {
  if (handled.has(completion.completionId)) return undefined;
  if (!shouldShowElectronCompletion(input, completion.outcome)) return undefined;
  if (factory === undefined) return undefined;
  let notification: ElectronNotificationLike;
  try {
    notification = factory({
      title: electronNotificationTitle(completion.sessionName),
      body: completion.excerpt,
    });
  } catch (error) {
    log(`Pi Central: could not show a completion notification: ${(error as Error).message}`);
    return undefined;
  }
  const activate = (): void => {
    try {
      onClick();
    } catch (error) {
      log(`Pi Central: could not focus the app window from a completion notification: ${(error as Error).message}`);
    }
  };
  try {
    if (typeof notification.on === "function") {
      notification.on("click", activate);
      notification.on("failed", (_event: unknown, error?: unknown) => {
        log(`Pi Central: the operating system refused a completion notification: ${String(error ?? "unknown error")}`);
        onFailed?.();
      });
    } else {
      notification.onclick = activate;
    }
    notification.show();
  } catch (error) {
    log(`Pi Central: could not show a completion notification: ${(error as Error).message}`);
    return undefined;
  }
  handled.add(completion.completionId);
  if (handled.size > 64) {
    const oldest = handled.values().next().value;
    if (oldest !== undefined) handled.delete(oldest);
  }
  return notification;
}

/** Parse one orchestrator envelope and return its completion payload, if it is a completion event. */
export function completionFromMessage(message: string): ElectronCompletionPayload | undefined {
  let envelope: unknown;
  try {
    envelope = JSON.parse(message);
  } catch {
    return undefined;
  }
  if (typeof envelope !== "object" || envelope === null) return undefined;
  const payload = (envelope as { payload?: unknown }).payload;
  if (typeof payload !== "object" || payload === null) return undefined;
  const event = payload as { kind?: unknown; completion?: unknown };
  if (event.kind !== "completion" || typeof event.completion !== "object" || event.completion === null) return undefined;
  const completion = event.completion as Record<string, unknown>;
  if (
    typeof completion["completionId"] !== "string" ||
    typeof completion["sessionId"] !== "string" ||
    typeof completion["sessionName"] !== "string" ||
    typeof completion["outcome"] !== "string" ||
    typeof completion["excerpt"] !== "string"
  ) {
    return undefined;
  }
  return {
    completionId: completion["completionId"],
    sessionId: completion["sessionId"],
    sessionName: completion["sessionName"],
    outcome: completion["outcome"],
    excerpt: completion["excerpt"],
  };
}

/**
 * Read the two completion preferences from the installation file.
 *
 * A missing file (ENOENT) is the normal first run and yields the defaults. Any other read failure, invalid JSON, or
 * wrong document shape is reported as a failure so the caller suppresses delivery and logs the reason once.
 */
export function readElectronCompletionPrefs(stateRoot: string): ElectronCompletionPrefsRead {
  const path = join(stateRoot, "preferences.json");
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { ok: true, prefs: { ...ELECTRON_COMPLETION_DEFAULTS } };
    }
    return { ok: false, reason: `could not read ${path}: ${(error as Error).message}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: `${path} is not valid JSON` };
  }
  if (typeof parsed !== "object" || parsed === null) {
    return { ok: false, reason: `${path} is not a recognised preferences file` };
  }
  const document = parsed as { version?: unknown; prefs?: unknown };
  if (document.version !== 1) {
    return { ok: false, reason: `${path} is not a recognised preferences file` };
  }
  if (typeof document.prefs !== "object" || document.prefs === null || Array.isArray(document.prefs)) {
    return { ok: false, reason: `${path} has no preferences map` };
  }
  const map = document.prefs as Record<string, unknown>;
  const toggle = (value: unknown): "on" | "off" => (value === "off" ? "off" : "on");
  return {
    ok: true,
    prefs: {
      enabled: toggle(map["pi-central.completion-notifications"]),
      backgroundOnly: toggle(map["pi-central.completion-notifications-background-only"]),
    },
  };
}
