#!/usr/bin/env node
/**
 * Put the brand mark where the site can serve it.
 *
 * ## Why this is a copy rather than a reference
 *
 * VitePress serves static files from `<srcDir>/public`, and its `themeConfig.logo` is a URL resolved
 * against the site's base — neither can point at `assets/` two directories above the site root. So the
 * mark has to exist inside the served tree.
 *
 * ## Why it is generated rather than committed
 *
 * A second committed copy of the logo is a copy that drifts: the brand changes in `assets/`, the site
 * keeps shipping the old mark, and nothing fails. It is also the class of file this repository's
 * `.gitignore` already refuses — an artifact of a build sitting in the source tree.
 *
 * The target is therefore git-ignored and rebuilt by both `site:dev` and `site:build`, which is the
 * only pair of entry points that need it.
 */
import { copyFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "assets", "pi-central-logo-icon.svg");
const targetDir = join(root, "website", "docs", "public");
const target = join(targetDir, "pi-central-logo-icon.svg");

if (!existsSync(source)) {
  console.error(`sync-site-assets: no logo at ${source}`);
  process.exit(1);
}

mkdirSync(targetDir, { recursive: true });
copyFileSync(source, target);
console.log("sync-site-assets: copied the brand mark into website/docs/public");
