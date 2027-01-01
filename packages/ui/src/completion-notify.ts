/**
 * Browser/PWA operating-system completion notifications (SN-4).
 *
 * The decision logic is pure and receives every platform fact through `options`, so a test can exercise the whole
 * table without a DOM, a Notification constructor, or a clock. The thin wiring that reads `window`/`document` and
 * hands protocol events to `notifyCompletion` lives at the bottom of the module and in {@link installCompletionNotifier}.
 *
 * Limitation, stated plainly: there is no push service and no service-worker notification flow, so a notification
 * only fires while a Pi Central page or installed PWA is running and connected. A closed browser receives nothing.
 */
import type { SessionCompletion } from "@pi-central/protocol";
import type { CompletionPrefs } from "./completion-prefs.ts";

export type NotificationPermissionState = "unsupported" | "default" | "granted" | "denied";

export interface CompletionNotificationOptions {
  /** The platform exposed a Notification constructor. */
  supported: boolean;
  permission: NotificationPermissionState;
  prefs: CompletionPrefs;
  /** `document.visibilityState === "visible" && document.hasFocus()`. */
  focused: boolean;
  /** Optional diagnostic sink; called at most once for a missing API or a notification failure. */
  log?: ((message: string) => void) | undefined;
}

export interface CompletionNotificationDetails {
  title: string;
  body: string;
  tag: string;
  data: { completionId: string; sessionId: string };
}

export interface NotificationLike {
  onclick: (() => void) | null;
  onclose?: (() => void) | null;
  onerror?: ((event: unknown) => void) | null;
  close(): void;
}

export type NotificationFactory = (title: string, options: NotificationOptionsLike) => NotificationLike;

export interface NotificationOptionsLike {
  body: string;
  tag: string;
  data: { completionId: string; sessionId: string };
}

/**
 * Collapse final-answer whitespace and bound to 200 UTF-8 bytes with an ellipsis when cut.
 *
 * Kept local rather than importing the orchestrator's adapter: the UI receives only the internal contract, and the
 * adapter already applied this rule before the completion reached the wire.
 */
function truncateUtf8(text: string, maxBytes: number): string {
  let bytes = 0;
  let out = "";
  for (const character of text) {
    const codePoint = character.codePointAt(0) ?? 0;
    const width = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
    if (bytes + width > maxBytes) break;
    bytes += width;
    out += character;
  }
  return out;
}

/** The notification title: `sessionName`, truncated to 100 UTF-8 bytes at a code-point boundary. */
export function notificationTitle(sessionName: string): string {
  return truncateUtf8(sessionName, 100);
}

/** Build the exact Notification content for one completion. */
export function notificationFor(completion: SessionCompletion): CompletionNotificationDetails {
  return {
    title: notificationTitle(completion.sessionName),
    body: completion.excerpt,
    tag: completion.completionId,
    data: { completionId: completion.completionId, sessionId: completion.sessionId },
  };
}

/** A page-local bounded set of handled completion IDs (last 64), so a repeated ID does nothing. */
export class HandledCompletionIds {
  #ids = new Set<string>();
  #queue: string[] = [];
  readonly max: number;

  constructor(max = 64) {
    this.max = max;
  }

  /** Record an ID; returns true when it was NOT already handled (and is now recorded). */
  add(id: string): boolean {
    if (this.#ids.has(id)) return false;
    this.#ids.add(id);
    this.#queue.push(id);
    while (this.#queue.length > this.max) {
      const oldest = this.#queue.shift();
      if (oldest !== undefined) this.#ids.delete(oldest);
    }
    return true;
  }

  has(id: string): boolean {
    return this.#ids.has(id);
  }

  get size(): number {
    return this.#ids.size;
  }
}

/** Normalise a browser permission reading into the closed Settings set. */
export function permissionState(value: unknown, supported: boolean): NotificationPermissionState {
  if (!supported) return "unsupported";
  return value === "granted" || value === "denied" ? value : "default";
}

/** Read the platform's current permission, never throwing. */
export function readPermission(current: NotificationPermissionState): NotificationPermissionState {
  return current;
}

/**
 * Decide whether this completion should show a notification, and return its content.
 *
 * Pure over injected facts. A handled-ID check is included for the caller's convenience, but the caller must still
 * record the ID only when a notification is actually shown: a suppressed completion (disabled, focused, denied) is
 * not delivered and a later event for the same ID should not be silently swallowed by a toggle change.
 */
export function decideNotification(
  completion: SessionCompletion,
  options: CompletionNotificationOptions,
  handled: HandledCompletionIds,
): CompletionNotificationDetails | undefined {
  if (handled.has(completion.completionId)) return undefined;
  if (completion.outcome !== "completed") return undefined;
  if (options.prefs.enabled !== "on") return undefined;
  if (options.prefs.backgroundOnly === "on" && options.focused) return undefined;
  if (!options.supported) {
    options.log?.("Pi Central: browser notifications are not available in this browser or context; completion notifications are off.");
    return undefined;
  }
  if (options.permission !== "granted") return undefined;
  return notificationFor(completion);
}

/**
 * Show one operating-system notification for a completion, if the decision allows it.
 *
 * Returns the shown notification (or `undefined` when suppressed/failed). Duplicate suppression is updated only when
 * a notification is actually shown. Constructor or click-listener failures are logged once and never thrown.
 */
export function notifyCompletion(
  completion: SessionCompletion,
  options: CompletionNotificationOptions,
  handled: HandledCompletionIds,
  factory: NotificationFactory | undefined,
  onLog: (message: string) => void = () => undefined,
): NotificationLike | undefined {
  const details = decideNotification(completion, options, handled);
  if (details === undefined) return undefined;
  if (factory === undefined) return undefined;
  let notification: NotificationLike;
  try {
    notification = factory(details.title, {
      body: details.body,
      tag: details.tag,
      data: details.data,
    });
  } catch (error) {
    onLog(`Pi Central: could not show a completion notification: ${(error as Error).message}`);
    return undefined;
  }
  handled.add(completion.completionId);
  try {
    notification.onclick = () => {
      try {
        if (typeof window !== "undefined") window.focus();
        notification.close();
      } catch (error) {
        onLog(`Pi Central: could not focus the window from a completion notification: ${(error as Error).message}`);
      }
    };
    notification.onerror = () => {
      onLog("Pi Central: the browser refused to show a completion notification.");
    };
  } catch (error) {
    onLog(`Pi Central: could not attach the completion notification click handler: ${(error as Error).message}`);
  }
  return notification;
}

// --- Thin browser wiring ---------------------------------------------------------------------------------------

/** The browser Notification constructor, when this context exposes one. */
export function browserNotificationSupport(): {
  supported: boolean;
  permission: NotificationPermissionState;
  request: (() => Promise<NotificationPermission>) | undefined;
} {
  if (typeof globalThis.Notification !== "function") {
    return { supported: false, permission: "unsupported", request: undefined };
  }
  const Ctor = globalThis.Notification;
  const permission = permissionState(Ctor.permission, true);
  return {
    supported: true,
    permission,
    request: typeof Ctor.requestPermission === "function" ? () => Ctor.requestPermission() : undefined,
  };
}

/** Request permission from a user action (Settings' checkbox), never on page load. */
export async function requestNotificationPermission(): Promise<NotificationPermissionState> {
  const support = browserNotificationSupport();
  if (!support.supported || support.request === undefined) return support.permission;
  try {
    return permissionState(await support.request(), true);
  } catch {
    return support.permission;
  }
}

/** Whether the page is visibly focused, using the browser's own definition. */
export function browserFocused(): boolean {
  if (typeof document === "undefined") return false;
  return document.visibilityState === "visible" && typeof document.hasFocus === "function" && document.hasFocus();
}

/**
 * Create the live browser adapter for one page.
 *
 * The `handled` set is per page; the returned `notify` receives completion protocol events only, never Pi records.
 * The constructor and logging are resolved at call time, so a missing API or a throwing constructor degrades quietly.
 */
export function createBrowserCompletionNotifier(prefs: () => CompletionPrefs): {
  notify: (completion: SessionCompletion) => void;
  permission: () => NotificationPermissionState;
  requestPermission: () => Promise<NotificationPermissionState>;
  support: () => boolean;
} {
  const handled = new HandledCompletionIds(64);
  /** Keep shown notifications alive until close/click; Firefox can otherwise drop the wrapper before display. */
  const live = new Map<string, NotificationLike>();
  let loggedUnsupported = false;
  let loggedFailure = false;
  let loggedPermission = false;
  const log = (message: string): void => {
    if (message.includes("not available")) {
      if (loggedUnsupported) return;
      loggedUnsupported = true;
    } else {
      if (loggedFailure) return;
      loggedFailure = true;
    }
    console.warn(message);
  };
  const retain = (id: string, notification: NotificationLike): void => {
    live.set(id, notification);
    try {
      notification.onclose = () => {
        live.delete(id);
      };
    } catch {
      /* not all notification implementations expose a close event */
    }
    while (live.size > 64) {
      const oldest = live.keys().next().value;
      if (oldest === undefined) break;
      const entry = live.get(oldest);
      live.delete(oldest);
      entry?.close();
    }
  };
  const factory: NotificationFactory | undefined = (title, options) => {
    if (typeof globalThis.Notification !== "function") throw new Error("Notification API is unavailable");
    return new globalThis.Notification(title, options) as unknown as NotificationLike;
  };
  return {
    notify: (completion) => {
      const support = browserNotificationSupport();
      const current = prefs();
      const focused = browserFocused();
      const options: CompletionNotificationOptions = {
        supported: support.supported,
        permission: support.permission,
        prefs: current,
        focused,
        log,
      };
      const shown = notifyCompletion(completion, options, handled, support.supported ? factory : undefined, log);
      if (shown !== undefined) {
        retain(completion.completionId, shown);
        return;
      }
      if (
        !loggedPermission &&
        completion.outcome === "completed" &&
        current.enabled === "on" &&
        !(current.backgroundOnly === "on" && focused) &&
        support.supported &&
        support.permission !== "granted"
      ) {
        loggedPermission = true;
        const origin = typeof location === "undefined" ? "this origin" : location.origin;
        console.warn(
          `Pi Central: browser notification permission is ${support.permission} for ${origin}; allow notifications for this site to show task completions.`,
        );
      }
    },
    permission: () => browserNotificationSupport().permission,
    requestPermission: () => requestNotificationPermission(),
    support: () => browserNotificationSupport().supported,
  };
}
