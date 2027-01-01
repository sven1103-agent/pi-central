/**
 * The Electron completion adapter's decision table (SN-6), tested with injected facts and a fake factory.
 *
 * Falsification: remove any outcome/preference/focus/permission/duplicate guard, revert the show-before-handle
 * order, omit the native `failed` listener, or let a factory/show throw escape, and the named assertion fails.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ELECTRON_COMPLETION_DEFAULTS,
  electronNotificationTitle,
  notifyElectronCompletion,
  readElectronCompletionPrefs,
  shouldShowElectronCompletion,
  type ElectronCompletionNotificationInput,
  type ElectronNotificationLike,
} from "../src/completion-notify.ts";

const COMPLETION = {
  completionId: "c1",
  sessionId: "s1",
  sessionName: "Review",
  outcome: "completed",
  excerpt: "done",
};

const BASE: ElectronCompletionNotificationInput = {
  supported: true,
  prefs: { enabled: "on", backgroundOnly: "on" },
  focused: false,
  permission: "granted",
};

interface FakeEntry {
  title: string;
  body: string;
  clicked: (() => void) | null;
  failed: ((error?: unknown) => void) | null;
  closed?: boolean;
}

function fakeNotification(entry: FakeEntry): ElectronNotificationLike {
  return {
    get onclick() { return entry.clicked; },
    set onclick(value: (() => void) | null) { entry.clicked = value; },
    on(event, listener) {
      if (event === "click") entry.clicked = listener as () => void;
      if (event === "failed") entry.failed = listener as (error?: unknown) => void;
      return this;
    },
    show() {},
    close() { entry.closed = true; },
  };
}

test("enabled, unfocused, granted and completed shows one notification, and click runs the focus callback", () => {
  const shown: FakeEntry[] = [];
  let clicks = 0;
  const notification = notifyElectronCompletion(
    COMPLETION,
    BASE,
    ({ title, body }) => {
      const entry: FakeEntry = { title, body, clicked: null, failed: null };
      shown.push(entry);
      return fakeNotification(entry);
    },
    new Set(),
    () => assert.fail("no failure should be logged"),
    () => { clicks += 1; },
  );
  assert.ok(notification);
  assert.deepEqual(shown.map((n) => [n.title, n.body]), [["Review", "done"]]);
  shown[0]?.clicked?.();
  assert.equal(clicks, 1);
});

test("the decision table rejects non-completed outcomes, disabled, focused with background-only, unsupported and denied", () => {
  assert.equal(shouldShowElectronCompletion(BASE, "completed"), true);
  for (const outcome of ["truncated", "aborted", "failed"]) {
    assert.equal(shouldShowElectronCompletion(BASE, outcome), false, outcome);
  }
  assert.equal(shouldShowElectronCompletion({ ...BASE, prefs: { enabled: "off", backgroundOnly: "on" } }, "completed"), false);
  assert.equal(shouldShowElectronCompletion({ ...BASE, focused: true }, "completed"), false);
  assert.equal(shouldShowElectronCompletion({ ...BASE, focused: true, prefs: { enabled: "on", backgroundOnly: "off" } }, "completed"), true);
  assert.deepEqual(ELECTRON_COMPLETION_DEFAULTS, { enabled: "on", backgroundOnly: "off" });
  assert.equal(shouldShowElectronCompletion({ ...BASE, focused: true, prefs: ELECTRON_COMPLETION_DEFAULTS }, "completed"), true);
  assert.equal(shouldShowElectronCompletion({ ...BASE, supported: false }, "completed"), false);
  assert.equal(shouldShowElectronCompletion({ ...BASE, permission: "denied" }, "completed"), false);
  assert.equal(shouldShowElectronCompletion({ ...BASE, permission: "unsupported" }, "completed"), false);
  // `default` is a supported platform whose OS authorization is not separately probeable by Electron; delivery is
  // attempted and a native `failed` event records the refusal (R-1).
  assert.equal(shouldShowElectronCompletion({ ...BASE, permission: "default" }, "completed"), true);
  assert.equal(shouldShowElectronCompletion({ ...BASE, focused: undefined }, "completed"), true);
});

test("a native failed event logs one diagnostic line and marks authorization denied (R-1)", () => {
  const shown: FakeEntry[] = [];
  const logs: string[] = [];
  let denied = 0;
  const notification = notifyElectronCompletion(
    COMPLETION,
    { ...BASE, permission: "default" },
    ({ title, body }) => {
      const entry: FakeEntry = { title, body, clicked: null, failed: null };
      shown.push(entry);
      return fakeNotification(entry);
    },
    new Set(),
    (message) => logs.push(message),
    () => undefined,
    () => { denied += 1; },
  );
  assert.ok(notification);
  shown[0]?.failed?.("not authorized");
  assert.equal(logs.length, 1);
  assert.match(logs[0] ?? "", /refused a completion notification/);
  assert.equal(denied, 1);
});

test("duplicate IDs do nothing, the handled set is bounded to 64, and show() failure does NOT suppress retries (R-6)", () => {
  const handled = new Set<string>();
  const shown: FakeEntry[] = [];
  const factory = ({ title, body }: { title: string; body: string }) => {
    const entry: FakeEntry = { title, body, clicked: null, failed: null };
    return {
      get onclick() { return entry.clicked; },
      set onclick(value: (() => void) | null) { entry.clicked = value; },
      on() { return this; },
      show() { shown.push(entry); },
    };
  };
  assert.ok(notifyElectronCompletion(COMPLETION, BASE, factory, handled, () => undefined, () => undefined));
  assert.equal(notifyElectronCompletion(COMPLETION, BASE, factory, handled, () => undefined, () => undefined), undefined);
  assert.equal(shown.length, 1);

  const bounded = new Set<string>();
  for (let i = 0; i < 65; i += 1) {
    notifyElectronCompletion(
      { ...COMPLETION, completionId: `c-${i}` },
      BASE,
      factory,
      bounded,
      () => undefined,
      () => undefined,
    );
  }
  assert.equal(bounded.size, 64);
  assert.equal(bounded.has("c-0"), false);
  assert.equal(bounded.has("c-64"), true);

  let logs = 0;
  const failing = new Set<string>();
  const constructFailure = notifyElectronCompletion(
    COMPLETION,
    BASE,
    () => { throw new Error("native notification failed"); },
    failing,
    () => { logs += 1; },
    () => undefined,
  );
  assert.equal(constructFailure, undefined);
  assert.equal(logs, 1);
  assert.equal(failing.has(COMPLETION.completionId), false);

  const showFailure = notifyElectronCompletion(
    COMPLETION,
    BASE,
    ({ title, body }) => {
      const entry: FakeEntry = { title, body, clicked: null, failed: null };
      return { ...fakeNotification(entry), show() { throw new Error("show failed"); } };
    },
    failing,
    () => { logs += 1; },
    () => undefined,
  );
  assert.equal(showFailure, undefined);
  assert.equal(failing.has(COMPLETION.completionId), false, "a failed show must not mark the completion handled");
  assert.ok(notifyElectronCompletion(COMPLETION, BASE, factory, failing, () => undefined, () => undefined), "a retry is still delivered");
});

test("the title is truncated at a code-point boundary to 100 UTF-8 bytes (R-5)", () => {
  const ascii = electronNotificationTitle("a".repeat(300));
  assert.equal(Buffer.byteLength(ascii, "utf8"), 100);
  const emoji = electronNotificationTitle("😀".repeat(100));
  assert.ok(Buffer.byteLength(emoji, "utf8") <= 100);
  assert.equal([...emoji].length, 25, "25 four-byte emoji fit in 100 bytes, with no split character");
});

test("completionFromMessage extracts a completion envelope and ignores snapshots/bad JSON", async () => {
  const { completionFromMessage } = await import("../src/completion-notify.ts");
  const envelope = JSON.stringify({
    dir: "orchestrator→client",
    protocol: 23,
    payload: { kind: "completion", completion: COMPLETION },
  });
  assert.deepEqual(completionFromMessage(envelope), COMPLETION);
  assert.equal(completionFromMessage("not json"), undefined);
  assert.equal(completionFromMessage(JSON.stringify({ payload: { kind: "snapshot" } })), undefined);
  assert.equal(completionFromMessage(JSON.stringify({ payload: { kind: "completion", completion: { outcome: "completed" } } })), undefined);
});

test("preference reads distinguish absent (defaults) from corrupt/unreadable (suppress and report) (R-3)", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-central-electron-prefs-"));
  try {
    assert.deepEqual(readElectronCompletionPrefs(root), { ok: true, prefs: ELECTRON_COMPLETION_DEFAULTS });
    writeFileSync(join(root, "preferences.json"), JSON.stringify({
      version: 1,
      prefs: {
        "pi-central.completion-notifications": "off",
        "pi-central.completion-notifications-background-only": "off",
      },
    }));
    assert.deepEqual(readElectronCompletionPrefs(root), { ok: true, prefs: { enabled: "off", backgroundOnly: "off" } });
    writeFileSync(join(root, "preferences.json"), "not json");
    const corrupt = readElectronCompletionPrefs(root);
    assert.equal(corrupt.ok, false);
    assert.match(corrupt.ok === false ? corrupt.reason : "", /not valid JSON/);
    writeFileSync(join(root, "preferences.json"), JSON.stringify({ version: 2, prefs: {} }));
    assert.equal(readElectronCompletionPrefs(root).ok, false);
    writeFileSync(join(root, "preferences.json"), JSON.stringify({ version: 1, prefs: {} }));
    chmodSync(join(root, "preferences.json"), 0o000);
    assert.equal(readElectronCompletionPrefs(root).ok, false, "a permission-denied read is a failure, not absent");
  } finally {
    try { chmodSync(join(root, "preferences.json"), 0o600); } catch { /* nothing to restore */ }
    rmSync(root, { recursive: true, force: true });
  }
});
