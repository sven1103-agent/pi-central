/**
 * The browser completion notifier's pure decision table (SN-4/SN-7).
 *
 * Every case injects support, permission, preferences, focus state and a notification factory. Falsification: remove
 * any guard in `decideNotification` or `notifyCompletion` (outcome check, enabled/background rule, permission,
 * duplicate set, 64-entry bound, click handler) and the corresponding assertion fails.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { SessionCompletion } from "@pi-central/protocol";
import { defaultCompletionPrefs } from "../src/completion-prefs.ts";
import {
  HandledCompletionIds,
  createBrowserCompletionNotifier,
  decideNotification,
  notificationFor,
  notificationTitle,
  notifyCompletion,
  type NotificationLike,
  type NotificationOptionsLike,
} from "../src/completion-notify.ts";

const COMPLETION: SessionCompletion = {
  completionId: "c1",
  sessionId: "s1",
  sessionName: "Review session",
  cwd: "/work",
  outcome: "completed",
  excerpt: "All done.",
  finishedAt: 123,
};

function makeFactory() {
  const shown: { title: string; options: NotificationOptionsLike; closed: boolean; clicked: (() => void) | null }[] = [];
  const factory = (title: string, options: NotificationOptionsLike): NotificationLike => {
    const entry = { title, options, closed: false, clicked: null as (() => void) | null };
    shown.push(entry);
    return {
      set onclick(value: (() => void) | null) {
        entry.clicked = value;
      },
      get onclick() {
        return entry.clicked;
      },
      close() {
        entry.closed = true;
      },
    };
  };
  return { shown, factory };
}

test("enabled and unfocused with granted permission shows one notification with title/body/tag/data", () => {
  // Falsified by omitting the tag or data, or by using a different body than the excerpt.
  const { shown, factory } = makeFactory();
  const handled = new HandledCompletionIds();
  const result = notifyCompletion(
    COMPLETION,
    { supported: true, permission: "granted", prefs: defaultCompletionPrefs(), focused: false },
    handled,
    factory,
  );
  assert.ok(result);
  assert.equal(shown.length, 1);
  assert.equal(shown[0]?.title, "Review session");
  assert.equal(shown[0]?.options.body, "All done.");
  assert.equal(shown[0]?.options.tag, "c1");
  assert.deepEqual(shown[0]?.options.data, { completionId: "c1", sessionId: "s1" });
});

test("the default shows notifications while focused, and background-only can suppress them", () => {
  // Falsified by checking backgroundOnly in the wrong direction or ignoring the enabled toggle.
  const { shown, factory } = makeFactory();
  const base = { supported: true, permission: "granted" as const };
  notifyCompletion(COMPLETION, { ...base, prefs: defaultCompletionPrefs(), focused: true }, new HandledCompletionIds(), factory);
  assert.equal(shown.length, 1, "the default must notify while the page is focused");
  notifyCompletion({ ...COMPLETION, completionId: "c-focused" }, { ...base, prefs: { enabled: "on", backgroundOnly: "on" }, focused: true }, new HandledCompletionIds(), factory);
  assert.equal(shown.length, 1);
  notifyCompletion({ ...COMPLETION, completionId: "c-unfocused" }, { ...base, prefs: { enabled: "on", backgroundOnly: "on" }, focused: false }, new HandledCompletionIds(), factory);
  assert.equal(shown.length, 2);
  notifyCompletion({ ...COMPLETION, completionId: "c2" }, { ...base, prefs: { enabled: "off", backgroundOnly: "off" }, focused: false }, new HandledCompletionIds(), factory);
  assert.equal(shown.length, 2);
});

test("non-completed outcomes are ignored, even when everything else allows delivery", () => {
  // Falsified by checking outcome after the preference guards or not at all.
  const { shown, factory } = makeFactory();
  for (const outcome of ["truncated", "aborted", "failed"] as const) {
    const got = notifyCompletion(
      { ...COMPLETION, outcome },
      { supported: true, permission: "granted", prefs: defaultCompletionPrefs(), focused: false },
      new HandledCompletionIds(),
      factory,
    );
    assert.equal(got, undefined, `${outcome} must not notify`);
  }
  assert.equal(shown.length, 0);
});

test("a repeated completionId does nothing, and the handled set is bounded to the last 64", () => {
  // Falsified by using an unbounded Set, by dropping the duplicate check, or by a cap other than 64.
  const { shown, factory } = makeFactory();
  const handled = new HandledCompletionIds();
  const options = { supported: true, permission: "granted" as const, prefs: defaultCompletionPrefs(), focused: false };
  assert.ok(notifyCompletion(COMPLETION, options, handled, factory));
  assert.equal(notifyCompletion(COMPLETION, options, handled, factory), undefined, "the same ID must not show twice");
  assert.equal(shown.length, 1);

  const bounded = new HandledCompletionIds(64);
  for (let i = 0; i < 64; i += 1) assert.equal(bounded.add(`id-${i}`), true);
  assert.equal(bounded.size, 64);
  assert.equal(bounded.add("id-64"), true, "the 65th evicts the oldest");
  assert.equal(bounded.size, 64);
  assert.equal(bounded.has("id-0"), false, "the oldest entry was evicted");
  assert.equal(bounded.has("id-64"), true);
  assert.equal(bounded.add("id-64"), false, "the newest is still handled");
});

test("permission not granted or an unsupported API silently suppresses without throwing", () => {
  // Falsified by calling the factory without permission or by throwing on a missing API.
  const { shown, factory } = makeFactory();
  for (const permission of ["default", "denied", "unsupported"] as const) {
    const result = notifyCompletion(
      COMPLETION,
      { supported: true, permission, prefs: defaultCompletionPrefs(), focused: false },
      new HandledCompletionIds(),
      factory,
    );
    assert.equal(result, undefined);
  }
  const unsupported = notifyCompletion(
    COMPLETION,
    { supported: false, permission: "unsupported", prefs: defaultCompletionPrefs(), focused: false },
    new HandledCompletionIds(),
    undefined,
  );
  assert.equal(unsupported, undefined);
  assert.equal(shown.length, 0);
});

test("a throwing notification constructor is logged and swallowed, and the ID is not marked handled", () => {
  // Falsified by letting the constructor throw through or by recording the ID before a successful show.
  let logs = 0;
  const handled = new HandledCompletionIds();
  const result = notifyCompletion(
    COMPLETION,
    { supported: true, permission: "granted", prefs: defaultCompletionPrefs(), focused: false },
    handled,
    () => {
      throw new Error("constructor failed");
    },
    () => {
      logs += 1;
    },
  );
  assert.equal(result, undefined);
  assert.equal(logs, 1);
  assert.equal(handled.has(COMPLETION.completionId), false, "a failed notification was not handled");
});

test("click focuses the window and closes the notification", () => {
  // Falsified by omitting window.focus() or notification.close().
  const { shown, factory } = makeFactory();
  const previousWindow = (globalThis as { window?: unknown }).window;
  let focused = 0;
  (globalThis as { window?: unknown }).window = {
    focus() {
      focused += 1;
    },
  };
  try {
    const notification = notifyCompletion(
      COMPLETION,
      { supported: true, permission: "granted", prefs: defaultCompletionPrefs(), focused: false },
      new HandledCompletionIds(),
      factory,
    );
    assert.ok(notification);
    assert.ok(typeof shown[0]?.clicked === "function");
    shown[0]?.clicked?.();
    assert.equal(focused, 1);
    assert.equal(shown[0]?.closed, true);
  } finally {
    (globalThis as { window?: unknown }).window = previousWindow;
  }
});

test("the title is truncated at a code-point boundary to 100 UTF-8 bytes", () => {
  // Falsified by slicing UTF-16 code units or by not truncating.
  const ascii = notificationTitle("a".repeat(300));
  assert.equal(Buffer.byteLength(ascii, "utf8"), 100);
  const emoji = notificationTitle("😀".repeat(100));
  assert.ok(Buffer.byteLength(emoji, "utf8") <= 100);
  for (const character of emoji) assert.notEqual(character, "\uFFFD");
  assert.equal(notificationFor(COMPLETION).title, "Review session");
});

test("the live browser adapter retains the notification until close, so Firefox cannot collect it before showing", () => {
  // Falsified by removing the `live` map or the onclose cleanup; the fake notification then has no close hook.
  const previousNotification = (globalThis as { Notification?: unknown }).Notification;
  const shown: FakeNotification[] = [];
  class FakeNotification {
    static permission = "granted";
    static requestPermission = async () => "granted" as const;
    onclick: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    closed = false;
    constructor(_title: string, _options: unknown) {
      shown.push(this);
    }
    close() {
      this.closed = true;
    }
  }
  (globalThis as { Notification?: unknown }).Notification = FakeNotification;
  try {
    const notifier = createBrowserCompletionNotifier(() => defaultCompletionPrefs());
    notifier.notify(COMPLETION);
    assert.equal(shown.length, 1);
    assert.equal(typeof shown[0]?.onclose, "function", "the adapter must retain the notification and listen for close");
    assert.equal(typeof shown[0]?.onerror, "function", "the adapter must report a browser refusal");
  } finally {
    (globalThis as { Notification?: unknown }).Notification = previousNotification;
  }
});

test("a completion suppressed by browser permission logs one actionable diagnostic naming the origin", () => {
  // Falsified by removing the loggedPermission branch; the console remains silent for the user's actual state.
  const previousNotification = (globalThis as { Notification?: unknown }).Notification;
  const previousWarn = console.warn;
  const warnings: string[] = [];
  class FakeNotification {
    static permission = "denied";
    static requestPermission = async () => "denied" as const;
    onclick: (() => void) | null = null;
    close() {}
  }
  (globalThis as { Notification?: unknown }).Notification = FakeNotification;
  console.warn = (...args: unknown[]) => warnings.push(args.join(" "));
  try {
    const notifier = createBrowserCompletionNotifier(() => defaultCompletionPrefs());
    notifier.notify({ ...COMPLETION, completionId: "c-denied-1" });
    notifier.notify({ ...COMPLETION, completionId: "c-denied-2" });
    assert.equal(warnings.length, 1, "permission failure is logged once, not per completion");
    assert.match(warnings[0] ?? "", /permission is denied/);
    assert.match(warnings[0] ?? "", /allow notifications for this site/);
  } finally {
    console.warn = previousWarn;
    (globalThis as { Notification?: unknown }).Notification = previousNotification;
  }
});
