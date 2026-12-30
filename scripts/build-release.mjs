#!/usr/bin/env node
/**
 * Build one signed-release archive for a platform and architecture.
 *
 * Unlike the npm package (`build-package.mjs`), this artifact carries a pinned Node runtime, so a
 * user does not need Node installed. The archive layout is:
 *
 *   pi-central/package.json
 *   pi-central/bin/pi-central.js
 *   pi-central/dist/ui/...
 *   pi-central/node_modules/ws/...
 *   pi-central/runtime/bin/node
 *   pi-central/LICENSE
 *   pi-central/README.md
 *
 * The archive itself is created in-process (see `release-archive.ts`), so the bytes are
 * deterministic and the builder needs no `tar` on the host. The manifest that signs the archive's
 * SHA-256 is built separately by `release-manifest.mjs`.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createTarGz } from "../packages/orchestrator/src/release-archive.ts";
import { artifactFileName, sha256Hex } from "../packages/orchestrator/src/update-manifest.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

function option(name, fallback) {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1];
}
const skipBuild = args.includes("--skip-build");
const outDir = resolve(ROOT, option("--out", "release"));
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const platform = option("--platform", process.platform);
const arch = option("--arch", process.arch);
const explicitNode = option("--node", undefined);
const nodePath = resolve(explicitNode ?? process.execPath);

function fail(message) {
  console.error(`build-release: ${message}`);
  process.exit(1);
}

if (!["darwin", "linux"].includes(platform)) fail(`unsupported platform ${platform}`);
if (!["arm64", "x64"].includes(arch)) fail(`unsupported architecture ${arch}`);
if (!existsSync(nodePath)) fail(`node binary not found at ${nodePath}`);
if (explicitNode === undefined && (platform !== process.platform || arch !== process.arch)) {
  fail(
    `refusing to pack the host's ${process.platform}-${process.arch} node (${process.execPath}) as ` +
      `${platform}-${arch}; pass --node with the target runtime`,
  );
}
if (explicitNode === undefined && (process.platform !== platform || process.arch !== arch)) {
  fail(`host ${process.platform}-${process.arch} does not match requested ${platform}-${arch}`);
}

if (!skipBuild) {
  const build = spawnSync(process.execPath, [join(ROOT, "scripts", "build-package.mjs")], { cwd: ROOT, stdio: "inherit" });
  if (build.status !== 0) fail(`build-package failed with exit code ${String(build.status)}`);
}
for (const required of ["bin/pi-central.js", "dist/ui/index.html", "node_modules/ws/package.json", "package.json"]) {
  if (!existsSync(join(ROOT, required))) fail(`missing ${required}; run without --skip-build or npm run build:package first`);
}

/** Walk a directory into archive entries under `prefix`. */
function collect(directory, prefix, entries, options = {}) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    const archivePath = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      collect(path, archivePath, entries, options);
    } else if (entry.isFile()) {
      const mode = options.executable?.(entry.name) === true ? 0o755 : 0o644;
      entries.push({ path: archivePath, data: readFileSync(path), mode });
    } else if (entry.isSymbolicLink()) {
      fail(`refusing to pack symlink ${relative(ROOT, path)} in a release archive`);
    }
  }
}

const entries = [];
const addFile = (relativePath, archivePath, mode = 0o644) => {
  const path = join(ROOT, relativePath);
  if (!existsSync(path)) fail(`missing ${relativePath}`);
  entries.push({ path: archivePath, data: readFileSync(path), mode });
};
addFile("package.json", "pi-central/package.json");
addFile("LICENSE", "pi-central/LICENSE");
addFile("README.md", "pi-central/README.md");
addFile("bin/pi-central.js", "pi-central/bin/pi-central.js", 0o755);
entries.push({ path: "pi-central/runtime/bin/node", data: readFileSync(nodePath), mode: 0o755 });
collect(join(ROOT, "dist", "ui"), "pi-central/dist/ui", entries);
collect(join(ROOT, "node_modules", "ws"), "pi-central/node_modules/ws", entries);

const archive = createTarGz(entries);
const fileName = artifactFileName(pkg.version, platform, arch);
mkdirSync(outDir, { recursive: true });
const outPath = join(outDir, fileName);
writeFileSync(outPath, archive);
chmodSync(outPath, 0o644);

const digest = sha256Hex(archive);
console.log(`build-release: ${outPath}`);
console.log(`  version   ${pkg.version}`);
console.log(`  target    ${platform}-${arch}`);
console.log(`  bytes     ${archive.length}`);
console.log(`  sha256    ${digest}`);
console.log(`  runtime   ${nodePath}`);
