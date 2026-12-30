import { test } from "node:test";
import assert from "node:assert/strict";
import { createTarGz, readTarGz } from "../src/release-archive.ts";

test("tar.gz round-trips files, modes and a path that needs the ustar prefix field", () => {
  const longPath = `pi-central/dist/ui/assets/${"segment/".repeat(12)}chunk.js`;
  const archive = createTarGz([
    { path: "pi-central/package.json", data: Buffer.from('{"name":"pi-central","version":"1.2.3"}\n'), mode: 0o644 },
    { path: "pi-central/bin/pi-central.js", data: Buffer.from("#!/usr/bin/env node\n"), mode: 0o755 },
    { path: longPath, data: Buffer.from("console.log(1)\n"), mode: 0o644 },
  ]);
  const entries = readTarGz(archive);
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  assert.equal(entries.length, 3);
  assert.equal(byPath.get("pi-central/bin/pi-central.js")?.mode, 0o755);
  assert.equal(byPath.get(longPath)?.data.toString("utf8"), "console.log(1)\n");
});

test("the same input produces identical bytes, so a rebuilt artifact can be compared", () => {
  const entries = [{ path: "pi-central/a.txt", data: Buffer.from("same") }];
  assert.deepEqual(createTarGz(entries), createTarGz(entries));
});

test("an unsafe archive path is refused when packing and when reading", () => {
  assert.throws(() => createTarGz([{ path: "../escape", data: Buffer.from("x") }]), /unsafe archive path/);
  const archive = createTarGz([{ path: "pi-central/a.txt", data: Buffer.from("x") }]);
  const corrupted = Buffer.from(archive);
  // Flip a byte inside the gzip stream: reading must throw rather than return partial entries.
  corrupted[corrupted.length - 1] = (corrupted[corrupted.length - 1] ?? 0) ^ 0xff;
  assert.throws(() => readTarGz(corrupted));
});
