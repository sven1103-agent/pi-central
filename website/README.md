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

Every page declares, at the top, **who it is for**, **which of the four documentation types it is**,
and **which source files it rests on**. That block is not decoration: it is how the next person knows
what a page is allowed to say and what to re-read before changing it. The four types are the ones from
[Diátaxis](https://diataxis.fr/) — tutorial, how-to guide, reference, explanation — and a page that
tries to be two of them at once is split.

## How to read a page's header

```markdown
> **Reader:** someone who has installed Pi Central and wants a task finished.
> **Type:** Tutorial (learning-oriented).
> **Rests on:** `packages/orchestrator/src/server.ts`, `packages/ui/src/App.tsx`.
```

- **Reader** — the person, and what they already know.
- **Type** — the quadrant. It tells you what the page promises: a tutorial teaches by doing, a how-to
  guide solves one problem, a reference lists facts neutrally, an explanation discusses why.
- **Rests on** — the files that were read to write it. A page that cites nothing is a page guessing.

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
6. **No versions in this file.** `scripts/check-version.mjs` fails the build when any file named
   `README.md` contains a version literal — ours or a third party's. Point at `pi-central --version`,
   `../docs/RELEASING.md` or `../docs/CONSTRAINTS.md` instead.

## Status

This is a **skeleton**: every page exists with its title, its reader, its promises and its section
outline, and two pages — [install](docs/getting-started/install.md) and
[sessions and workspaces](docs/guides/sessions-and-workspaces.md) — are written in full as the sample
of the voice. The rest carry the questions each section must answer and the source files to check
before answering them, so the next writer does not have to rediscover the product to fill a page in.

The known gaps are listed in the report that accompanies this skeleton, not here: a status page about
the manual would be the first page to go stale.
