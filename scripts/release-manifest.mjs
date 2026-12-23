#!/usr/bin/env node
/**
 * Build and sign `manifest.json` from the release archives in a directory.
 *
 * The manifest is the single signed authority for a release: version, artifact filenames, HTTPS
 * URLs, sizes and SHA-256 digests. Both `install.sh` and `pi-central update` refuse anything whose
 * manifest signature does not verify, and refuse an archive whose digest differs from the manifest.
 *
 * The signing key is never committed. The release workflow passes it in `PI_CENTRAL_RELEASE_KEY`;
 * locally, `--key-file` points at `.keys/pi-central-release.pem` produced by
 * `scripts/generate-release-key.mjs`. The script refuses a key whose public half does not match the
 * key embedded in the installer and updater, so a rotation cannot silently ship an unverifiable
 * release.
 */
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MANIFEST_SCHEMA,
  RELEASE_NAME,
  SUPPORTED_TARGETS,
  artifactFileName,
  sha256Hex,
} from "../packages/orchestrator/src/update-manifest.ts";
import { RELEASE_PUBLIC_KEY_PEM } from "../packages/orchestrator/src/release-key.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

function option(name, fallback) {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1];
}
function fail(message) {
  console.error(`release-manifest: ${message}`);
  process.exit(1);
}

const dir = resolve(ROOT, option("--dir", "release"));
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const version = option("--version", pkg.version);
const baseUrl = option("--base-url", `https://github.com/sven1103-agent/pi-central/releases/download/v${version}`);
const unsigned = args.includes("--unsigned");
const requireAll = args.includes("--require-all");
const keyText = option("--key-file", undefined) === undefined
  ? process.env["PI_CENTRAL_RELEASE_KEY"]
  : readFileSync(resolve(option("--key-file")), "utf8");

if (!unsigned && (keyText === undefined || keyText.trim() === "")) {
  fail("no signing key: set PI_CENTRAL_RELEASE_KEY or pass --key-file (or --unsigned for a local inspection manifest)");
}
if (!existsSync(dir)) fail(`no artifact directory at ${dir}`);

let signingKey;
let publicFromKey;
if (!unsigned) {
  try {
    signingKey = createPrivateKey(keyText);
    publicFromKey = createPublicKey(signingKey).export({ type: "spki", format: "pem" }).toString();
  } catch (error) {
    fail(`could not read the signing key: ${error.message}`);
  }
  const embedded = createPublicKey(RELEASE_PUBLIC_KEY_PEM).export({ type: "spki", format: "pem" }).toString();
  if (publicFromKey.trim() !== embedded.trim()) {
    fail(
      "the signing key does not match the public key embedded in release-key.ts and install.sh; " +
        "rotate both together (scripts/generate-release-key.mjs) before releasing",
    );
  }
}

const present = new Set(readdirSync(dir));
const artifacts = {};
for (const target of SUPPORTED_TARGETS) {
  const file = artifactFileName(version, target.slice(0, target.lastIndexOf("-")), target.slice(target.lastIndexOf("-") + 1));
  if (!present.has(file)) {
    if (requireAll) fail(`missing artifact for ${target}: ${file}`);
    continue;
  }
  const bytes = readFileSync(join(dir, file));
  artifacts[target] = {
    file,
    url: `${baseUrl.replace(/\/$/, "")}/${file}`,
    sha256: sha256Hex(bytes),
    size: bytes.length,
  };
}
if (Object.keys(artifacts).length === 0) fail(`no artifacts for ${version} found in ${dir}`);

const manifest = {
  schema: MANIFEST_SCHEMA,
  name: RELEASE_NAME,
  version,
  publishedAt: new Date().toISOString(),
  artifacts,
};
const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
const manifestPath = join(dir, "manifest.json");
writeFileSync(manifestPath, manifestBytes);
console.log(`release-manifest: wrote ${manifestPath} (${Object.keys(artifacts).length} artifact(s))`);

if (!unsigned) {
  const signature = sign("sha256", manifestBytes, signingKey);
  const signaturePath = join(dir, "manifest.json.sig");
  writeFileSync(signaturePath, signature);
  console.log(`release-manifest: wrote ${signaturePath}`);
} else {
  console.log("release-manifest: UNSIGNED — this manifest is for local inspection only");
}
