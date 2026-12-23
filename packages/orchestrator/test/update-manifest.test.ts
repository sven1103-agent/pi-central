import { test } from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import {
  assessReleaseUpdate,
  compareReleaseVersions,
  parseManifest,
  verifyArtifactDigest,
  verifyManifestSignature,
  sha256Hex,
} from "../src/update-manifest.ts";

function keyPair(): { privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"]; publicPem: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return { privateKey, publicPem: publicKey.export({ type: "spki", format: "pem" }).toString() };
}

function manifestBytes(version = "0.2.0"): Buffer {
  const manifest = {
    schema: 1,
    name: "pi-central",
    version,
    publishedAt: "2026-12-23T00:00:00.000Z",
    artifacts: {
      "darwin-arm64": {
        file: `pi-central-${version}-darwin-arm64.tar.gz`,
        url: `https://example.invalid/pi-central-${version}-darwin-arm64.tar.gz`,
        sha256: "a".repeat(64),
        size: 123,
      },
    },
  };
  return Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

test("a manifest signed with the matching key verifies; one tampered byte does not", () => {
  const { privateKey, publicPem } = keyPair();
  const bytes = manifestBytes();
  const signature = sign("sha256", bytes, privateKey);
  assert.equal(verifyManifestSignature(bytes, signature, publicPem), true);
  const tampered = Buffer.from(bytes);
  tampered[0] = 0x20;
  assert.equal(verifyManifestSignature(tampered, signature, publicPem), false);
});

test("a signature made with another key is refused", () => {
  const first = keyPair();
  const second = keyPair();
  const bytes = manifestBytes();
  const signature = sign("sha256", bytes, first.privateKey);
  assert.equal(verifyManifestSignature(bytes, signature, second.publicPem), false);
});

test("parseManifest accepts the generated document and rejects an unsupported target or non-https URL", () => {
  const ok = parseManifest(manifestBytes());
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.manifest.version, "0.2.0");
    assert.equal(ok.manifest.artifacts["darwin-arm64"]?.file, "pi-central-0.2.0-darwin-arm64.tar.gz");
  }
  const badTarget = JSON.parse(manifestBytes().toString("utf8")) as Record<string, unknown>;
  (badTarget["artifacts"] as Record<string, unknown>)["windows-x64"] = {};
  assert.equal(parseManifest(JSON.stringify(badTarget)).ok, false);
  const http = JSON.parse(manifestBytes().toString("utf8")) as { artifacts: Record<string, { url: string }> };
  http.artifacts["darwin-arm64"]!.url = "http://example.invalid/file.tar.gz";
  assert.equal(parseManifest(JSON.stringify(http)).ok, false);
});

test("version comparison orders releases and prereleases, and update assessment refuses downgrades", () => {
  assert.equal(compareReleaseVersions("0.2.0", "0.1.9"), 1);
  assert.equal(compareReleaseVersions("0.2.0", "0.2.0"), 0);
  assert.equal(compareReleaseVersions("0.2.0-rc.1", "0.2.0"), -1);
  assert.equal(compareReleaseVersions("0.2.0-rc.2", "0.2.0-rc.1"), 1);
  assert.deepEqual(assessReleaseUpdate("0.1.0", "0.2.0").action, "install");
  assert.equal(assessReleaseUpdate("0.2.0", "0.2.0").action, "refuse");
  const down = assessReleaseUpdate("0.2.0", "0.1.0");
  assert.equal(down.action, "refuse");
  if (down.action === "refuse") assert.equal(down.kind, "downgrade");
  assert.equal(assessReleaseUpdate("not-a-version", "0.2.0").action, "refuse");
});

test("the archive digest check rejects any mismatch", () => {
  const bytes = Buffer.from("hello");
  assert.equal(verifyArtifactDigest(bytes, sha256Hex(bytes)), true);
  assert.equal(verifyArtifactDigest(bytes, "a".repeat(64)), false);
});

test("the public key helper re-reads its exported PEM", () => {
  const { publicPem } = keyPair();
  assert.match(createPublicKey(publicPem).asymmetricKeyType ?? "", /ec/);
  assert.ok(createPrivateKey !== undefined);
});
