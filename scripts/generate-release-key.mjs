#!/usr/bin/env node
/**
 * Generate the ECDSA P-256 key that signs release manifests.
 *
 * The PRIVATE key never belongs in the repository. It is written to a path outside the tracked tree
 * (default `.keys/pi-central-release.pem`, which `.gitignore` excludes) and is meant for the
 * `PI_CENTRAL_RELEASE_KEY` GitHub Actions secret. The PUBLIC key is printed so it can be checked
 * against the copy embedded in the installer and the updater.
 *
 *   node scripts/generate-release-key.mjs [--out path]
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const args = process.argv.slice(2);
let out = ".keys/pi-central-release.pem";
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "--out") out = args[++i] ?? out;
  else if (args[i] === "--force") out = out; // handled below by overwriting
}
const force = args.includes("--force");
const target = resolve(out);
if (existsSync(target) && !force) {
  console.error(`generate-release-key: ${target} already exists; pass --force to replace it`);
  process.exit(1);
}

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();

mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, privatePem, { mode: 0o600 });
chmodSync(target, 0o600);

// Read both back through Node so a broken export fails here rather than during a release.
createPrivateKey(privatePem);
createPublicKey(publicPem);

console.log(`private key written to ${target} (mode 0600, never commit it)`);
console.log("Store its contents as the GitHub Actions secret PI_CENTRAL_RELEASE_KEY.");
console.log("\nPublic key (must match packages/orchestrator/src/release-key.ts and install.sh):\n");
console.log(publicPem);
