import { defineConfig } from "vitepress";
import { toRepoUrl } from "./repo-links.mjs";

/**
 * The public site for the user manual in `website/docs`.
 *
 * ## Two kinds of link, and only one of them is a page of the site
 *
 * The manual's pages link to one another (`../guides/approvals.md`) AND to the engineering record one
 * and two levels above the site root (`../../../docs/CONSTRAINTS.md`,
 * `../../../packages/ui/DESIGN.md`). The second kind is a real path in the repository —
 * `scripts/check-docs.mjs` fails if it stops resolving — but it is not a page of the site, so
 * VitePress would report it as a dead link.
 *
 * The two tempting repairs are both wrong: delete the cross-reference and the manual loses the
 * evidence for a limit it states; set `ignoreDeadLinks: true` and the build can no longer catch a
 * genuinely broken internal link, which is the one thing a static site's build is for.
 *
 * So the path stays relative in the Markdown, resolves in the repository, and is rewritten at render
 * time into a link to the file (`repo-links.mjs`). The dead-link check stays on, so a build failure is
 * still a real one.
 */

/** Where a link that leaves the site root points. The repository, at the default branch. */
const REPO_ROOT = "https://github.com/sven1103-agent/pi-central";

/** The site is served from `/` locally, and from a sub-path when it is a project Pages site. */
function normaliseBase(value) {
  if (!value) return "/";
  const withLeading = value.startsWith("/") ? value : `/${value}`;
  return withLeading.endsWith("/") ? withLeading : `${withLeading}/`;
}

/**
 * Wrap VitePress's own `link_open` rule so a link that leaves the site root becomes a repository URL.
 *
 * Wrapping rather than replacing matters: VitePress's rule is what normalises `.md` to `.html`,
 * resolves `index.md` to its directory and marks external links — all of which still need to happen
 * to the rewritten URL, and none of which is reimplemented here. VitePress installs its rule before
 * it calls `markdown.config`, which is why wrapping is possible at all.
 */
function repoLinks(md) {
  const vitepressRule = md.renderer.rules.link_open;

  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const hrefIndex = token.attrIndex("href");
    /*
     * `env` is not always the shape `markdownToVue` builds. The local-search index renders every page
     * through the same Markdown instance with its own env, and a heading anchor arrives with no `href`
     * attribute at all. Both are guarded rather than assumed: an exception here fails the build with a
     * stack trace from inside a renderer rule, which names nothing a reader could act on.
     */
    if (hrefIndex >= 0 && token.attrs !== null && env !== null && typeof env === "object") {
      const repoUrl = toRepoUrl(token.attrs[hrefIndex][1], env.relativePath);
      if (repoUrl) token.attrs[hrefIndex][1] = repoUrl;
    }
    return vitepressRule(tokens, idx, options, env, self);
  };
}

const sidebar = [
  {
    text: "Getting started",
    items: [
      { text: "Install and start it", link: "/getting-started/install" },
      { text: "Your sandbox", link: "/guides/your-sandbox" },
      { text: "Your first session", link: "/getting-started/first-session" },
    ],
  },
  {
    text: "Guides",
    items: [
      { text: "Sessions and workspaces", link: "/guides/sessions-and-workspaces" },
      { text: "Approvals", link: "/guides/approvals" },
      { text: "Reading a transcript", link: "/guides/reading-a-transcript" },
      { text: "Files and images", link: "/guides/files-and-images" },
      { text: "History", link: "/guides/history" },
      { text: "The session browser", link: "/guides/the-session-browser" },
      { text: "Settings", link: "/guides/settings" },
      { text: "The desktop app", link: "/guides/desktop-app" },
      { text: "Updating", link: "/guides/updating" },
    ],
  },
  {
    text: "Reference",
    items: [
      { text: "Command line", link: "/reference/command-line" },
      { text: "Keyboard shortcuts", link: "/reference/keyboard" },
      { text: "Glossary", link: "/reference/glossary" },
    ],
  },
  {
    text: "Something is wrong",
    items: [
      { text: "Common problems", link: "/troubleshooting/common-problems" },
      { text: "FAQ", link: "/troubleshooting/faq" },
    ],
  },
];

export default defineConfig({
  title: "Pi Central",
  description:
    "The user manual for Pi Central — a local dashboard for running several sandboxed Pi coding-agent sessions at once.",
  lang: "en-GB",
  base: normaliseBase(process.env.PI_CENTRAL_SITE_BASE),
  srcDir: "docs",
  /*
   * Build output beside the config, not inside `docs/`. `docs/` is the manual itself, and two checkers
   * read every Markdown file in the repository (`check-docs`, `check-version`); a built copy in there
   * would be scanned as source.
   */
  outDir: "dist",
  /*
   * Vite's dependency cache, under `node_modules/` rather than the theme directory it defaults to.
   * `scripts/check-version.mjs` walks the whole tree for `package.json` files and compares every one it
   * finds with the root manifest; the cache writes its own, so a cache left beside the config makes a
   * site build break the release gate on the next version bump. `node_modules` is a directory that
   * policy already skips, and `.gitignore` already ignores it at any depth.
   */
  cacheDir: "../node_modules/.vitepress-cache",
  /*
   * DARK ONLY, which is the same decision the app makes (`packages/ui/src/styles.css` records it): the
   * state hues were contrast-tested against one background, and an untested inversion is how a "light
   * mode" becomes a contrast regression. `force-dark` states it in the browser too, so a reader's OS
   * preference cannot produce a light page this stylesheet has never been measured on.
   */
  appearance: "force-dark",
  cleanUrls: false,
  markdown: {
    // The pages are also read on GitHub, where a fenced block carries no line numbers.
    lineNumbers: false,
    config: repoLinks,
  },
  themeConfig: {
    logo: { light: "/pi-central-logo-icon.svg", dark: "/pi-central-logo-icon.svg", alt: "Pi Central" },
    siteTitle: "Pi Central",
    nav: [
      { text: "Manual", link: "/" },
      { text: "Engineering record", link: `${REPO_ROOT}/tree/main/docs` },
      { text: "npm", link: "https://www.npmjs.com/package/pi-central" },
    ],
    sidebar,
    outline: { level: [2, 3], label: "On this page" },
    docFooter: { prev: "Previous", next: "Next" },
    editLink: { pattern: `${REPO_ROOT}/edit/main/website/docs/:path`, text: "Edit this page" },
    lastUpdated: false,
    footer: {
      message:
        "The manual for people using Pi Central. The reasoning behind the product lives in the engineering record.",
      copyright: "MIT licensed",
    },
    search: {
      provider: "local",
      options: {
        translations: {
          button: { buttonText: "Search the manual", buttonAriaLabel: "Search the manual" },
          modal: {
            noResultsText: "Nothing in the manual matches that",
            resetButtonTitle: "Clear search",
          },
        },
      },
    },
    returnToTopLabel: "Back to the top",
    sidebarMenuLabel: "Menu",
    externalLinkIcon: true,
  },
  head: [
    ["meta", { name: "theme-color", content: "#0e1116" }],
    ["link", { rel: "icon", type: "image/svg+xml", href: "/pi-central-logo-icon.svg" }],
    ["meta", { property: "og:type", content: "website" }],
    ["meta", { property: "og:title", content: "Pi Central — the user manual" }],
  ],
});
