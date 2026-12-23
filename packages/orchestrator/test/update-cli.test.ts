import { test } from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTarGz } from "../src/release-archive.ts";
import { sha256Hex } from "../src/update-manifest.ts";
import { applyReleaseUpdate, runUpdateCli, type FetchLike } from "../src/update-cli.ts";
import { versionedPaths } from "../src/install-tree.ts";

function tempTree(): { root: string; done: () => void } {
  const root = mkdtempSync(join(tmpdir(), "pi-central-update-"));
  return { root, done: () => rmSync(root, { recursive: true, force: true }) };
}

function archiveFor(version: string): Buffer {
  return createTarGz([
    { path: "pi-central/package.json", data: Buffer.from(`{"name":"pi-central","version":"${version}"}\n`) },
    { path: "pi-central/bin/pi-central.js", data: Buffer.from("#!/usr/bin/env node\n"), mode: 0o755 },
    { path: "pi-central/dist/ui/index.html", data: Buffer.from("<title>Pi Central</title>\n") },
    { path: "pi-central/runtime/bin/node", data: Buffer.from("fake node binary"), mode: 0o755 },
  ]);
}

function fakeFetch(routes: Record<string, Buffer>): { fetchImpl: FetchLike; calls: string[] } {
  const calls: string[] = [];
  const fetchImpl: FetchLike = async (input) => {
    calls.push(input);
    const body = routes[input];
    if (body === undefined) {
      return {
        ok: false,
        status: 404,
        statusText: "Not Found",
        headers: { get: () => null },
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    }
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      headers: { get: (name) => (name.toLowerCase() === "content-length" ? String(body.length) : null) },
      arrayBuffer: async () => Uint8Array.from(body).buffer,
    };
  };
  return { fetchImpl, calls };
}

test("a signed release updates a versioned tree, switches current and keeps the old version", async () => {
  const fixture = tempTree();
  try {
    const paths = versionedPaths(fixture.root);
    mkdirSync(join(paths.versionDir("0.1.0"), "runtime", "bin"), { recursive: true });
    writeFileSync(join(paths.versionDir("0.1.0"), "runtime", "bin", "node"), "");
    const { mkdirSync: mkdir, symlinkSync } = await import("node:fs");
    mkdir(paths.dataRoot, { recursive: true });
    symlinkSync("versions/0.1.0", paths.currentLink, "dir");

    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const archive = archiveFor("0.2.0");
    const url = "https://example.invalid/pi-central-0.2.0-darwin-arm64.tar.gz";
    const manifest = Buffer.from(
      `${JSON.stringify(
        {
          schema: 1,
          name: "pi-central",
          version: "0.2.0",
          publishedAt: "2026-12-23T00:00:00.000Z",
          artifacts: {
            "darwin-arm64": { file: "pi-central-0.2.0-darwin-arm64.tar.gz", url, sha256: sha256Hex(archive), size: archive.length },
          },
        },
        null,
        2,
      )}\n`,
    );
    const signature = sign("sha256", manifest, privateKey);
    const manifestUrl = "https://example.invalid/manifest.json";
    const { fetchImpl, calls } = fakeFetch({
      [manifestUrl]: manifest,
      [`${manifestUrl}.sig`]: signature,
      [url]: archive,
    });

    const result = await applyReleaseUpdate({
      currentVersion: "0.1.0",
      dataRoot: fixture.root,
      manifestUrl,
      platform: "darwin",
      arch: "arm64",
      fetchImpl,
      publicKeyPem: publicPem,
    });
    assert.equal(result.ok, true);
    if (result.ok && result.action === "installed") {
      assert.equal(result.installed, "0.2.0");
      assert.equal(result.previous, "0.1.0");
    } else {
      assert.fail(`expected installed, got ${JSON.stringify(result)}`);
    }
    assert.equal(readlinkSync(paths.currentLink), "versions/0.2.0");
    assert.match(readFileSync(join(paths.versionDir("0.2.0"), "package.json"), "utf8"), /"version":"0\.2\.0"/);
    assert.ok(readFileSync(join(paths.versionDir("0.1.0"), "runtime", "bin", "node")) !== undefined);
    assert.deepEqual(calls, [manifestUrl, `${manifestUrl}.sig`, url]);
  } finally {
    fixture.done();
  }
});

test("--check verifies the manifest but downloads no archive and changes nothing", async () => {
  const fixture = tempTree();
  try {
    const paths = versionedPaths(fixture.root);
    mkdirSync(join(paths.versionDir("0.1.0"), "runtime", "bin"), { recursive: true });
    writeFileSync(join(paths.versionDir("0.1.0"), "runtime", "bin", "node"), "");
    const { mkdirSync: mkdir, symlinkSync } = await import("node:fs");
    mkdir(paths.dataRoot, { recursive: true });
    symlinkSync("versions/0.1.0", paths.currentLink, "dir");
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const manifest = Buffer.from(
      `${JSON.stringify(
        {
          schema: 1,
          name: "pi-central",
          version: "0.2.0",
          publishedAt: "2026-12-23T00:00:00.000Z",
          artifacts: {
            "darwin-arm64": {
              file: "pi-central-0.2.0-darwin-arm64.tar.gz",
              url: "https://example.invalid/a.tar.gz",
              sha256: "a".repeat(64),
              size: 10,
            },
          },
        },
        null,
        2,
      )}\n`,
    );
    const manifestUrl = "https://example.invalid/manifest.json";
    const { fetchImpl, calls } = fakeFetch({
      [manifestUrl]: manifest,
      [`${manifestUrl}.sig`]: sign("sha256", manifest, privateKey),
    });
    const result = await applyReleaseUpdate({
      currentVersion: "0.1.0",
      dataRoot: fixture.root,
      manifestUrl,
      platform: "darwin",
      arch: "arm64",
      fetchImpl,
      publicKeyPem: publicPem,
      checkOnly: true,
    });
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.action, "available");
    assert.equal(readlinkSync(paths.currentLink), "versions/0.1.0");
    assert.deepEqual(calls, [manifestUrl, `${manifestUrl}.sig`]);
  } finally {
    fixture.done();
  }
});

test("a tampered archive is refused before the current pointer moves", async () => {
  const fixture = tempTree();
  try {
    const paths = versionedPaths(fixture.root);
    mkdirSync(join(paths.versionDir("0.1.0"), "runtime", "bin"), { recursive: true });
    writeFileSync(join(paths.versionDir("0.1.0"), "runtime", "bin", "node"), "");
    const { mkdirSync: mkdir, symlinkSync } = await import("node:fs");
    mkdir(paths.dataRoot, { recursive: true });
    symlinkSync("versions/0.1.0", paths.currentLink, "dir");
    const archive = archiveFor("0.2.0");
    const tampered = Buffer.from(archive);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const url = "https://example.invalid/pi-central-0.2.0-darwin-arm64.tar.gz";
    const manifest = Buffer.from(
      `${JSON.stringify(
        {
          schema: 1,
          name: "pi-central",
          version: "0.2.0",
          publishedAt: "2026-12-23T00:00:00.000Z",
          artifacts: {
            "darwin-arm64": { file: "pi-central-0.2.0-darwin-arm64.tar.gz", url, sha256: sha256Hex(archive), size: archive.length },
          },
        },
        null,
        2,
      )}\n`,
    );
    const manifestUrl = "https://example.invalid/manifest.json";
    const { fetchImpl } = fakeFetch({
      [manifestUrl]: manifest,
      [`${manifestUrl}.sig`]: sign("sha256", manifest, privateKey),
      [url]: tampered,
    });
    const result = await applyReleaseUpdate({
      currentVersion: "0.1.0",
      dataRoot: fixture.root,
      manifestUrl,
      platform: "darwin",
      arch: "arm64",
      fetchImpl,
      publicKeyPem: publicPem,
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.stage, "download");
    assert.equal(readlinkSync(paths.currentLink), "versions/0.1.0");
  } finally {
    fixture.done();
  }
});

test("a non-installer installation is refused with the installer route named", async () => {
  const fixture = tempTree();
  try {
    const packageRoot = join(fixture.root, "node_modules", "pi-central");
    mkdirSync(packageRoot, { recursive: true });
    const errors: string[] = [];
    const code = await runUpdateCli([], {
      packageRoot,
      currentVersion: "0.1.0",
      stateRoot: fixture.root,
      error: (line) => errors.push(line),
      log: () => undefined,
      fetchImpl: async () => {
        throw new Error("fetch must not be called for a refused installation");
      },
    });
    assert.equal(code, 1);
    assert.match(errors.join("\n"), /not managed by Pi Central's installer/);
    assert.match(errors.join("\n"), /install\.sh/);
  } finally {
    fixture.done();
  }
});

test("the CLI parser accepts the documented flags and refuses unknown ones", async () => {
  const { parseUpdateArgs } = await import("../src/update-cli.ts");
  assert.deepEqual(parseUpdateArgs(["--check", "--yes", "--manifest-url", "https://example.invalid/m.json"]), {
    ok: true,
    options: { check: true, yes: true, noRestart: false, manifestUrl: "https://example.invalid/m.json" },
  });
  assert.equal(parseUpdateArgs(["--bogus"]).ok, false);
  // Keep the import used so a refactor does not silently drop the key type export.
  assert.ok(createPrivateKey !== undefined);
});
