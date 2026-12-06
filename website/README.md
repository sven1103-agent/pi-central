---
reader: >-
  someone writing or revising a page in this manual, or deciding where a new page belongs.
type: >-
  Explanation (understanding-oriented), about the manual rather than the product.
rests-on: >-
  `scripts/check-docs.mjs` (the two checks a page must survive), `scripts/check-version.mjs` (the
  README rule), `website/.vitepress/config.mts` and `website/.vitepress/repo-links.mjs` (how a page is
  rendered), and every page in `website/docs/`, whose headers are the convention this file describes.
---
# The Pi Central user manual

This folder is the manual for **people using Pi Central**, not for people building it.

It is deliberately somewhere else than [`../docs`](../docs/ARCHITECTURE.md). That tree is the engineering
record: constraints discovered by breaking them, architecture decision records, increment plans, user
stories written before the code existed, and design reviews. Every one of those documents is addressed
to someone deciding or maintaining. Someone who has just installed Pi Central and wants to know how to
run two sessions at once finds nothing usable there, because nothing there was written for them.

So the two trees differ in reader, voice and job:

| | `../docs` | `website/docs` |
| --- | --- | --- |
| Reader | someone building, reviewing or auditing Pi Central | someone running Pi Central to get work done |
| Voice | reasoning, measurements, refutations | second person, present tense, task first |
| Shape | records that explain why | pages that answer "how do I…" and "what does this do" |
| Changes when | a decision changes | the product's behaviour changes |

## What is here

`docs/` holds the manual itself. Start at [docs/index.md](docs/index.md).

`.vitepress/` is the site that renders it — the configuration, the theme, and the one rule that is not
obvious (below). `npm run site:dev` serves the manual with hot reload; `npm run site:build` writes the
static site to `website/dist`. Both take the manual as it is: no page is generated, rewritten or
imported, so what a reader sees on the site is the Markdown in `docs/`.

Every page declares, in YAML front matter, **who it is for**, **which of the four documentation types
it is**, and **which source files it rests on**. That block is not decoration: it is how the next person
knows what a page is allowed to say and what to re-read before changing it. The four types are the ones
from [Diátaxis](https://diataxis.fr/) — tutorial, how-to guide, reference, explanation — and a page that
tries to be two of them at once is split.

It lives in front matter rather than as a visible blockquote at the top of the page because two of the
three fields are for the writer, not the reader. A person who opens a shortcut reference wants a table;
`displayChord` and `resolveShortcut` are what the next maintainer needs to know before editing it.
Front matter keeps the citation, keeps it machine-readable, and keeps it off the reading surface.

## How to read a page's front matter

```yaml
---
reader: >-
  someone who has installed Pi Central and wants a task finished.
type: >-
  Tutorial (learning-oriented).
rests-on: >-
  `packages/orchestrator/src/server.ts`, `packages/ui/src/App.tsx`.
---
```

- **reader** — the person, and what they already know.
- **type** — the quadrant. It tells you what the page promises: a tutorial teaches by doing, a how-to
  guide solves one problem, a reference lists facts neutrally, an explanation discusses why. When the
  original wording carried a note for the reader ("pick the section for the situation you are in"), that
  note is the first line of the page, in italics.
- **rests-on** — the files that were read to write it. A page that cites nothing is a page guessing.

`npm run check:docs` scans front matter as well as the body, so a misspelled path in `rests-on` fails
the same check a broken link does. That is the reason the citation is a repository path in backticks
rather than a sentence: a sentence would not be checked.

## The one rule the site has that GitHub does not

A page may say `see [`docs/CONSTRAINTS.md`](../docs/CONSTRAINTS.md)` — a link out of the site,
to the engineering record, which is a real file and which `check:docs` checks. VitePress would call it
a dead link, because it is not a page of the site.

Neither of the tempting repairs is acceptable: deleting the cross-reference removes the evidence for a
limit the page states, and turning the dead-link check off removes the only thing the site build is
for. So the link is rewritten at render time by `.vitepress/repo-links.mjs` into a link to the file on
GitHub, and the Markdown keeps the repository-relative path that `check:docs` understands. Write the
relative path; the rewrite is automatic.

That means the two checks are not redundant, and both run in CI:

- `npm run check:docs` resolves every relative link against the **filesystem**.
- `npm run site:build` resolves every internal link against the **pages the site rendered**.

A link to a page that does not exist passes neither. A link to `docs/CONSTRAINTS.md` must pass the
first and must not fail the second, which is what the rewrite buys.

## Rules for anyone adding a page

1. **Quote the product, do not paraphrase it.** Every key, button label, setting name, port, flag and
   error message in these pages is copied from the source named in the page's header. If you cannot
   find a string in the code, it does not go in the page.
2. **Say what the app cannot do.** A limit that is written down saves a support question. A page that
   only lists what works reads as marketing.
3. **Do not restate architecture.** How the orchestrator relates to a sandbox belongs in
   `../docs/ARCHITECTURE.md`. A user needs to know that sessions cannot see each other's files; they do
   not need the profile composition order.
4. **Link, do not copy.** When the answer lives in the engineering record — the Seatbelt nesting limit,
   the sandbox backend — link to it from here rather than restating a fact that will drift.
5. **`npm run check:docs` must pass.** It walks every Markdown file in the repository, including this
   folder, and fails on a relative link whose target or `#anchor` does not exist. Relative links resolve
   from the file they are written in, so a link from a guide to the engineering record is
   `../../../docs/…`.
6. **`npm run site:build` must pass too.** It is the only check that knows whether a link lands on a
   page the site rendered. Run it before opening a pull request that adds or renames a page; CI runs it
   on every one.
7. **No versions in this file.** `scripts/check-version.mjs` fails the build when any file named
   `README.md` contains a version literal — ours or a third party's. Point at `pi-central --version`,
   `../docs/RELEASING.md` or `../docs/CONSTRAINTS.md` instead.

## Status

Several pages are written in full and read as the voice to match: [install](docs/getting-started/install.md),
[your sandbox](docs/guides/your-sandbox.md), [sessions and workspaces](docs/guides/sessions-and-workspaces.md),
[settings](docs/guides/settings.md), [the index](docs/index.md), [command line](docs/reference/command-line.md),
[glossary](docs/reference/glossary.md), [common problems](docs/troubleshooting/common-problems.md) and
[FAQ](docs/troubleshooting/faq.md). They also demonstrate the rule that matters most: a page about a surface states
the labels that surface renders, not a paraphrase of them.

The rest carry the questions each section must answer and the source files to check before answering them, so the
next writer does not have to rediscover the product to fill a page in. Two of those are the most visible gaps left:
[the session browser](docs/guides/the-session-browser.md) and [the desktop app](docs/guides/desktop-app.md).

The known gaps are listed in the report that accompanies this skeleton, not here: a status page about
the manual would be the first page to go stale.
