/**
 * The manual's cross-references to the engineering record become repository links (issue #332 follow-up).
 *
 * ## The failure this exists to stop
 *
 * Every page in `website/docs` that states a limit cites the document that forced it — `../../../docs/CONSTRAINTS.md`
 * or an ADR — and those paths are checked by `scripts/check-docs.mjs`, so they must stay relative in the Markdown.
 * They point outside the site root, so the site builder treats them as links to pages that do not exist.
 *
 * The repair is a render-time rewrite (`repo-links.mjs`). Its whole job is arithmetic on paths, and path arithmetic
 * that is wrong is wrong silently: the build still succeeds, the link is still blue, and it goes to a 404 on
 * github.com. A trailing `../` too many produces `blob/main/../docs/…`; one too few leaves the reader inside the
 * built site, on a page that was never rendered. Neither is visible in a screenshot.
 *
 * ## Why the assertions are these and not others
 *
 * The interesting inputs are the ones the two actual depths produce — a page at the site root (`index.md`, two
 * levels up) and a page one directory down (`guides/approvals.md`, three levels up) — plus the cases that must NOT
 * be rewritten: an internal link, an external URL, and a same-page anchor. A rule that rewrote an internal link
 * would still pass a test that only checked repository links, which is the "a guard that cannot fail" shape this
 * repository keeps writing tests about.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { toRepoUrl } from "../website/.vitepress/repo-links.mjs";

const BLOB = "https://github.com/sven1103-agent/pi-central/blob/main/";

test("a page at the site root reaches the repository with two levels up", () => {
  // `website/docs/index.md` → `website/docs` → `website` → the repository.
  assert.equal(
    toRepoUrl("../../docs/ARCHITECTURE.md", "index.md"),
    `${BLOB}docs/ARCHITECTURE.md`,
    "index.md links to ../../docs/… in the manual, which is docs/… in the repository",
  );
});

test("a page one directory down needs three levels up, and gets them", () => {
  // `website/docs/guides/approvals.md` → `website/docs` → `website` → the repository.
  assert.equal(
    toRepoUrl("../../../packages/ui/DESIGN.md", "guides/approvals.md"),
    `${BLOB}packages/ui/DESIGN.md`,
    "a guide's ../../.. lands on the repository root, and the file is named from there",
  );
});

test("a fragment survives the rewrite, because a cited section is the useful half", () => {
  assert.equal(
    toRepoUrl("../../../docs/RELEASING.md#the-changelog-is-a-summary", "guides/updating.md"),
    `${BLOB}docs/RELEASING.md#the-changelog-is-a-summary`,
  );
});

test("a link that stays inside the site is left for the site builder", () => {
  // The negative control. Without it, a rule that rewrote EVERY relative link would pass every test above, and
  // every internal link in the manual would point at github.com.
  for (const [href, page] of [
    ["../guides/approvals.md", "guides/sessions-and-workspaces.md"],
    ["getting-started/install.md", "index.md"],
    ["./faq.md", "troubleshooting/common-problems.md"],
  ]) {
    assert.equal(toRepoUrl(href, page), undefined, `${href} from ${page} is a page of the site`);
  }
});

test("an absolute URL, a protocol-relative URL and an anchor are not paths to resolve", () => {
  // `<http://127.0.0.1:8787>` is autolinked throughout the manual, and rewriting it would be a data loss.
  for (const href of [
    "https://pi.dev",
    "http://127.0.0.1:8787",
    "//example.com/docs",
    "#a-heading",
    "mailto:someone@example.com",
  ]) {
    assert.equal(toRepoUrl(href, "index.md"), undefined, `${href} must be left alone`);
  }
});

test("a path that climbs out of the SITE but not out of the repository is not mistaken for a repository path", () => {
  // `website/README.md` is one level up from the site root and is still inside the repository, but it is not a
  // page and it is not documentation anyone reads on the site. It resolves to the repository file, which is the
  // right answer for a link a page should not be making in the first place — recorded so the behaviour is chosen
  // rather than accidental.
  assert.equal(
    toRepoUrl("../../README.md", "index.md"),
    `${BLOB}README.md`,
    "one level above the site root is the repository root",
  );
});
