/**
 * The public key has to agree in the updater and the installer (ADR-0031).
 *
 * They verify the same signed manifest in two different environments: the installer before Node
 * exists, using `openssl`, and the updater inside Node. If a key rotation updated one copy and not
 * the other, every fresh install and every update would refuse — and neither side would say why.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createPublicKey } from "node:crypto";
import { RELEASE_PUBLIC_KEY_PEM } from "../packages/orchestrator/src/release-key.ts";

function pemFrom(text) {
  const match = /-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----/.exec(text);
  return match?.[0].trim();
}

test("the installer embeds the same public key as the updater", () => {
  const installer = readFileSync(new URL("../install.sh", import.meta.url), "utf8");
  const embedded = pemFrom(installer);
  assert.ok(embedded, "install.sh must embed the release public key");
  assert.equal(embedded, RELEASE_PUBLIC_KEY_PEM.trim());
  assert.equal(createPublicKey(RELEASE_PUBLIC_KEY_PEM).asymmetricKeyType, "ec");
});

test("the installer verifies the signature before unpacking, and the checksum before installing", () => {
  const installer = readFileSync(new URL("../install.sh", import.meta.url), "utf8");
  const verifyAt = installer.indexOf("openssl dgst -sha256 -verify");
  const unpackAt = installer.indexOf("tar -xzf");
  const switchAt = installer.indexOf("ln -sfn");
  assert.ok(verifyAt > 0, "install.sh must verify the manifest signature");
  assert.ok(unpackAt > verifyAt, "the manifest must be verified before the archive is unpacked");
  assert.ok(switchAt > installer.indexOf('actual_sha" = "$sha'), "the checksum must be checked before the link switches");
});

test("the repository excludes the private key directory", () => {
  const ignore = readFileSync(new URL("../.gitignore", import.meta.url), "utf8");
  assert.match(ignore, /^\.keys\/$/m);
});
