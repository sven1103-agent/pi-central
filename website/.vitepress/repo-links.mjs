/**
 * Rewrite a manual page's cross-reference to the engineering record into a repository link.
 *
 * ## Why this exists at all
 *
 * The manual is honest about its limits: a page that describes a cap links to the constraint that
 * forced it (`../../../docs/CONSTRAINTS.md`), and one that describes a design links to the ADR
 * (`../../../docs/decisions/0020-…md`). Those paths are real and `scripts/check-docs.mjs` fails if
 * they stop resolving, so they must keep the relative form in the Markdown file.
 *
 * But they point OUTSIDE the site root (`website/docs`), so to VitePress they are dead links — a page
 * of the site that does not exist. The two tempting repairs are both wrong: delete the
 * cross-reference (the manual loses the evidence for what it says) or set `ignoreDeadLinks: true`
 * (the build stops being able to catch a genuinely broken internal link, which is the one thing a
 * static site's build is for).
 *
 * So the path resolves in the file and is rewritten at render time: the reader gets the file in the
 * repository, and VitePress's dead-link check keeps its teeth for everything inside the site.
 *
 * ## The arithmetic
 *
 * The link is resolved against the page's own directory inside the site root, not against the
 * repository — the same `../../docs/…` means different things from `index.md` and from
 * `guides/approvals.md`, which is why a `../../`-shaped pattern match would be wrong. If the result
 * still escapes `website/docs`, it is a repository path; otherwise VitePress owns it.
 */

/** Where a link that leaves the site root points: the file on the default branch. */
const REPO_BLOB = "https://github.com/sven1103-agent/pi-central/blob/main/";

/** The site root, as a repository-relative path. `website/.vitepress` is one level up from it. */
const SITE_ROOT = "website/docs";

/**
 * @param {string} href the href VitePress is about to render
 * @param {string} pagePath the current page's path inside the site root, e.g. `guides/approvals.md`
 * @returns {string | undefined} the repository URL, or `undefined` to leave the href alone
 */
export function toRepoUrl(href, pagePath) {
  if (typeof href !== "string" || typeof pagePath !== "string") return undefined;
  // Absolute URLs, protocol-relative URLs and same-page anchors are not paths to resolve.
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//") || href.startsWith("#")) {
    return undefined;
  }

  const hashAt = href.indexOf("#");
  const rawPath = hashAt === -1 ? href : href.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : href.slice(hashAt);
  if (rawPath === "") return undefined;

  const insideSite = posixNormalise(posixJoin(posixDirname(pagePath), decodeURI(rawPath)));
  if (!insideSite.startsWith("..")) return undefined;

  const inRepo = posixNormalise(posixJoin(SITE_ROOT, insideSite));
  const url = REPO_BLOB + inRepo.split("/").map(encodeURIComponent).join("/");
  return url + hash;
}

// --- A posix path, without node:path, so this file is importable from a test and from Vite alike. ---

function posixDirname(path) {
  const at = path.lastIndexOf("/");
  return at === -1 ? "" : path.slice(0, at);
}

function posixJoin(...parts) {
  return parts.filter((part) => part !== "" && part !== ".").join("/");
}

/** Resolve `.` and `..` segments the way `path.posix.normalize` does. */
function posixNormalise(path) {
  const out = [];
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === ".." && out.length > 0 && out[out.length - 1] !== "..") out.pop();
    else out.push(segment);
  }
  return out.join("/");
}
