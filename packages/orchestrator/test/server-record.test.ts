import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assessServerRecord,
  marksFromEtime,
  readServerRecord,
  removeServerRecord,
  startedAtForThisProcess,
  writeServerRecord,
  type ServerRecord,
} from "../src/server-record.ts";

function tempRoot(): { root: string; done: () => void } {
  const root = mkdtempSync(join(tmpdir(), "pi-central-server-record-"));
  return { root, done: () => rmSync(root, { recursive: true, force: true }) };
}

test("the server record round-trips and is removed cleanly", () => {
  const fixture = tempRoot();
  try {
    const args = ["--port", "8787", "--ui-origin", "http://localhost:5173"];
    const written = writeServerRecord(fixture.root, {
      pid: process.pid,
      port: 8787,
      startedAt: startedAtForThisProcess(),
      args,
    });
    assert.equal(written.ok, true);
    const read = readServerRecord(fixture.root);
    assert.ok(read.record);
    assert.deepEqual(read.record?.args, args);
    assert.equal(read.record?.port, 8787);
    removeServerRecord(fixture.root);
    assert.equal(readServerRecord(fixture.root).record, undefined);
  } finally {
    fixture.done();
  }
});

test("a corrupt or wrong-version record is ignored, never repaired", () => {
  const fixture = tempRoot();
  try {
    writeFileSync(join(fixture.root, "server.json"), "{ not json");
    assert.equal(readServerRecord(fixture.root).record, undefined);
    writeFileSync(join(fixture.root, "server.json"), JSON.stringify({ version: 2, pid: 123, port: 8787, startedAt: 0, args: [] }));
    assert.equal(readServerRecord(fixture.root).record, undefined);
  } finally {
    fixture.done();
  }
});

test("a PID that started at a different time is not the recorded process", () => {
  const record: ServerRecord = {
    version: 1,
    pid: 4242,
    port: 8787,
    startedAt: 1_000_000,
    args: [],
    recordedAt: 1_000_000,
  };
  const same = assessServerRecord(record, {
    status: "present",
    marks: 1_001_000,
    summary: "01:00",
  });
  assert.equal(same.state, "matching");
  const recycled = assessServerRecord(record, {
    status: "present",
    marks: 1_500_000,
    summary: "10:00",
  });
  assert.equal(recycled.state, "different");
  assert.equal(assessServerRecord(record, { status: "absent", reason: "gone" }).state, "absent");
  assert.equal(assessServerRecord(record, { status: "unknown", reason: "EPERM" }).state, "unknown");
  assert.equal(
    assessServerRecord(record, { status: "present", marks: undefined, summary: "Y 1" }).state,
    "different",
  );
});

test("etime is parsed on the same clock the record stores", () => {
  const now = 1_700_000_000_000;
  assert.equal(marksFromEtime("00:05", now), now - 5000);
  assert.equal(marksFromEtime("1-00:00:01", now), now - (86_400 + 1) * 1000);
  assert.equal(marksFromEtime("not-etime", now), undefined);
});
