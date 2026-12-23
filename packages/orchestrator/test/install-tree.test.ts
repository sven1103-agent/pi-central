import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectVersionedInstall, launcherScript, shellQuote, versionedPaths } from "../src/install-tree.ts";

function tree(): { root: string; done: () => void } {
  const root = mkdtempSync(join(tmpdir(), "pi-central-tree-"));
  return { root, done: () => rmSync(root, { recursive: true, force: true }) };
}

test("a versions/<v> directory with a current symlink and bundled runtime is recognised", () => {
  const fixture = tree();
  try {
    const paths = versionedPaths(fixture.root);
    const versionDir = paths.versionDir("0.2.0");
    mkdirSync(join(versionDir, "runtime", "bin"), { recursive: true });
    writeFileSync(join(versionDir, "runtime", "bin", "node"), "");
    symlinkSync("versions/0.2.0", paths.currentLink, "dir");
    const detected = detectVersionedInstall(versionDir);
    assert.equal(detected.kind, "versioned");
    if (detected.kind === "versioned") {
      assert.equal(detected.version, "0.2.0");
      assert.equal(detected.dataRoot, fixture.root);
    }
  } finally {
    fixture.done();
  }
});

test("an npm global layout is refused rather than mistaken for a versioned install", () => {
  const fixture = tree();
  try {
    const packageRoot = join(fixture.root, "node_modules", "pi-central");
    mkdirSync(packageRoot, { recursive: true });
    const detected = detectVersionedInstall(packageRoot);
    assert.equal(detected.kind, "other");
    if (detected.kind === "other") assert.match(detected.reason, /not under a versions/);
  } finally {
    fixture.done();
  }
});

test("a version directory without current or runtime is refused with the missing part named", () => {
  const fixture = tree();
  try {
    const versionDir = versionedPaths(fixture.root).versionDir("0.2.0");
    mkdirSync(versionDir, { recursive: true });
    const noLink = detectVersionedInstall(versionDir);
    assert.equal(noLink.kind, "other");
    if (noLink.kind === "other") assert.match(noLink.reason, /not a symlink/);
    symlinkSync("versions/0.2.0", versionedPaths(fixture.root).currentLink, "dir");
    const noRuntime = detectVersionedInstall(versionDir);
    assert.equal(noRuntime.kind, "other");
    if (noRuntime.kind === "other") assert.match(noRuntime.reason, /runtime\/bin\/node/);
  } finally {
    fixture.done();
  }
});

test("the launcher names current, never a version, so switching the link updates it", () => {
  const script = launcherScript("/tmp/pi central/data");
  assert.match(script, /\/tmp\/pi central\/data\/current\/runtime\/bin\/node/);
  assert.match(script, /\/tmp\/pi central\/data\/current\/bin\/pi-central\.js/);
  assert.ok(!script.includes("versions/"));
  assert.equal(shellQuote("a'b"), "'a'\\''b'");
});
