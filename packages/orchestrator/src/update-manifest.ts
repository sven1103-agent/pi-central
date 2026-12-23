/**
 * Release manifest: the signed document that names every installable artifact.
 *
 * Strategy 2 (ADR-0031): an installation is a directory under `versions/<version>/` selected by a
 * `current` symlink, and updating means downloading the next signed archive, verifying it, and
 * switching the link. The manifest is the single authority for "what is the latest release, and
 * which bytes are it?" — the installer and the updater both read it, and nothing is installed
 * unless its signature and SHA-256 agree with the signed document.
 *
 * The signature is ECDSA P-256 over the exact bytes of `manifest.json` (the `.sig` asset is a DER
 * signature). ECDSA was chosen over Ed25519 because the installer must verify before Node exists,
 * with the `openssl` available on stock macOS and Linux; the updater verifies the same bytes with
 * Node's built-in crypto.
 */
import { createHash, timingSafeEqual, verify } from "node:crypto";
import { RELEASE_PUBLIC_KEY_PEM } from "./release-key.ts";

/** Where the latest stable manifest lives. `PI_CENTRAL_UPDATE_MANIFEST` overrides it for tests. */
export const RELEASE_MANIFEST_URL =
  "https://github.com/sven1103-agent/pi-central/releases/latest/download/manifest.json";

export const MANIFEST_SCHEMA = 1;
export const RELEASE_NAME = "pi-central";
export const SUPPORTED_TARGETS = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"] as const;
export type ReleaseTarget = (typeof SUPPORTED_TARGETS)[number];

export interface ReleaseArtifact {
  /** Asset filename, e.g. `pi-central-0.21.0-darwin-arm64.tar.gz`. Never a path. */
  readonly file: string;
  /** Absolute HTTPS URL of the asset in the same GitHub Release. */
  readonly url: string;
  /** Lowercase hex SHA-256 of the archive bytes. */
  readonly sha256: string;
  /** Archive size in bytes, so a truncated download fails before extraction. */
  readonly size: number;
}

export interface ReleaseManifest {
  readonly schema: typeof MANIFEST_SCHEMA;
  readonly name: typeof RELEASE_NAME;
  readonly version: string;
  readonly publishedAt: string;
  readonly artifacts: Partial<Record<ReleaseTarget, ReleaseArtifact>>;
}

export type ParsedManifest =
  | { ok: true; manifest: ReleaseManifest }
  | { ok: false; reason: string };

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

export function normalizeReleaseVersion(raw: string): string | undefined {
  const text = raw.trim().replace(/^v/i, "");
  return VERSION_RE.test(text) ? text : undefined;
}

/** The platform-arch key both the manifest and the artifact filename use. */
export function targetKey(platform: NodeJS.Platform | string, arch: string): string {
  return `${platform}-${arch}`;
}

export function artifactFileName(version: string, platform: string, arch: string): string {
  return `${RELEASE_NAME}-${version}-${targetKey(platform, arch)}.tar.gz`;
}

export function isSupportedTarget(value: string): value is ReleaseTarget {
  return (SUPPORTED_TARGETS as readonly string[]).includes(value);
}

/**
 * Parse and validate a manifest document. Signature verification is separate and must happen FIRST
 * on the raw bytes; this function only rejects a signed document that is still malformed or names
 * something the updater does not support.
 */
export function parseManifest(input: string | Uint8Array): ParsedManifest {
  let parsed: unknown;
  try {
    const text = typeof input === "string" ? input : new TextDecoder().decode(input);
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: "manifest is not valid JSON" };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: "manifest is not a JSON object" };
  }
  const shape = parsed as Record<string, unknown>;
  if (shape["schema"] !== MANIFEST_SCHEMA) {
    return { ok: false, reason: `manifest schema is ${String(shape["schema"])}, expected ${MANIFEST_SCHEMA}` };
  }
  if (shape["name"] !== RELEASE_NAME) {
    return { ok: false, reason: `manifest names ${JSON.stringify(shape["name"])}, not ${RELEASE_NAME}` };
  }
  if (typeof shape["version"] !== "string" || normalizeReleaseVersion(shape["version"]) === undefined) {
    return { ok: false, reason: `manifest version ${JSON.stringify(shape["version"])} is not a release version` };
  }
  if (typeof shape["publishedAt"] !== "string" || shape["publishedAt"] === "") {
    return { ok: false, reason: "manifest has no publishedAt timestamp" };
  }
  const rawArtifacts = shape["artifacts"];
  if (typeof rawArtifacts !== "object" || rawArtifacts === null || Array.isArray(rawArtifacts)) {
    return { ok: false, reason: "manifest artifacts is not an object" };
  }
  const artifacts: Partial<Record<ReleaseTarget, ReleaseArtifact>> = {};
  for (const [key, value] of Object.entries(rawArtifacts as Record<string, unknown>)) {
    if (!isSupportedTarget(key)) {
      return { ok: false, reason: `manifest names an unsupported target ${JSON.stringify(key)}` };
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return { ok: false, reason: `artifact ${key} is not an object` };
    }
    const entry = value as Record<string, unknown>;
    const file = entry["file"];
    const url = entry["url"];
    const sha256 = entry["sha256"];
    const size = entry["size"];
    if (typeof file !== "string" || file === "" || file.includes("/") || file.includes("\\") || !file.endsWith(".tar.gz")) {
      return { ok: false, reason: `artifact ${key} has an invalid file name` };
    }
    if (typeof url !== "string") return { ok: false, reason: `artifact ${key} has no url` };
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      return { ok: false, reason: `artifact ${key} has a malformed url` };
    }
    if (parsedUrl.protocol !== "https:") {
      return { ok: false, reason: `artifact ${key} url is not https` };
    }
    if (typeof sha256 !== "string" || !SHA256_RE.test(sha256.toLowerCase())) {
      return { ok: false, reason: `artifact ${key} has an invalid sha256` };
    }
    if (typeof size !== "number" || !Number.isInteger(size) || size <= 0) {
      return { ok: false, reason: `artifact ${key} has an invalid size` };
    }
    artifacts[key] = { file, url: parsedUrl.href, sha256: sha256.toLowerCase(), size };
  }
  if (Object.keys(artifacts).length === 0) {
    return { ok: false, reason: "manifest lists no artifacts" };
  }
  return {
    ok: true,
    manifest: {
      schema: MANIFEST_SCHEMA,
      name: RELEASE_NAME,
      version: normalizeReleaseVersion(shape["version"]) as string,
      publishedAt: shape["publishedAt"],
      artifacts,
    },
  };
}

/** Verify the DER ECDSA signature over the exact manifest bytes. Never throws. */
export function verifyManifestSignature(
  manifestBytes: Uint8Array,
  signatureBytes: Uint8Array,
  publicKeyPem: string = RELEASE_PUBLIC_KEY_PEM,
): boolean {
  try {
    return verify("sha256", Buffer.from(manifestBytes), publicKeyPem, Buffer.from(signatureBytes));
  } catch {
    return false;
  }
}

/** Compare a downloaded archive against the digest named in the signed manifest. */
export function verifyArtifactDigest(bytes: Uint8Array, expectedHex: string): boolean {
  const actual = createHash("sha256").update(bytes).digest();
  let expected: Buffer;
  try {
    expected = Buffer.from(expectedHex.toLowerCase(), "hex");
  } catch {
    return false;
  }
  return expected.length === actual.length && timingSafeEqual(actual, expected);
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Semver-ish comparison: numeric core, then standard prerelease ordering. `undefined` on bad input. */
export function compareReleaseVersions(left: string, right: string): number | undefined {
  const a = splitVersion(left);
  const b = splitVersion(right);
  if (a === undefined || b === undefined) return undefined;
  for (let i = 0; i < 3; i += 1) {
    const av = a.core[i] as number;
    const bv = b.core[i] as number;
    if (av !== bv) return av < bv ? -1 : 1;
  }
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;
  const length = Math.max(a.pre.length, b.pre.length);
  for (let i = 0; i < length; i += 1) {
    const av = a.pre[i];
    const bv = b.pre[i];
    if (av === undefined) return -1;
    if (bv === undefined) return 1;
    if (av === bv) continue;
    const an = /^\d+$/.test(av);
    const bn = /^\d+$/.test(bv);
    if (an && bn) return Number(av) < Number(bv) ? -1 : 1;
    if (an) return -1;
    if (bn) return 1;
    return av < bv ? -1 : 1;
  }
  return 0;
}

function splitVersion(raw: string): { core: [number, number, number]; pre: string[] } | undefined {
  const normalized = normalizeReleaseVersion(raw);
  if (normalized === undefined) return undefined;
  const match = VERSION_RE.exec(normalized);
  if (match === null) return undefined;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] === undefined ? [] : match[4].split("."),
  };
}

export type UpdateAssessment =
  | { action: "install"; version: string; reason: string }
  | { action: "refuse"; kind: "up-to-date" | "downgrade" | "invalid"; reason: string };

/** Decide whether the manifest's version is one this installation may install. */
export function assessReleaseUpdate(current: string, available: string): UpdateAssessment {
  const latest = normalizeReleaseVersion(available);
  if (latest === undefined) {
    return { action: "refuse", kind: "invalid", reason: `"${available}" is not a release version` };
  }
  const running = normalizeReleaseVersion(current);
  if (running === undefined) {
    return { action: "refuse", kind: "invalid", reason: `this installation's version ("${current}") is not a release version` };
  }
  const order = compareReleaseVersions(latest, running);
  if (order === undefined) {
    return { action: "refuse", kind: "invalid", reason: `${latest} could not be compared with ${running}` };
  }
  if (order === 0) {
    return { action: "refuse", kind: "up-to-date", reason: `${running} is already installed, and it is the latest release` };
  }
  if (order < 0) {
    return { action: "refuse", kind: "downgrade", reason: `${latest} is older than the running ${running}, so it was not installed` };
  }
  return { action: "install", version: latest, reason: `${latest} is newer than ${running}` };
}
