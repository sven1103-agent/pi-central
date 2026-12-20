# AGENTS.md

## The changelog is a summary, not a transcript

**One line per change, and the issue number it addresses.**

```markdown
### Fixed

- Open sessions are reopened at the next start, in their recorded directories and modes ([#185]).
- A process that never started no longer makes shutdown wait forever ([#185]).
```

Then one reference block at the end of the file:

```markdown
[#185]: https://github.com/sven1103-agent/pi-central/issues/185
```

### The rules, precisely

1. **One line per change.** Not one paragraph per change, and not one section per thought. If a
   change needs two lines, consider whether it is two changes.
2. **Reference the issue** with `([#N])` when one exists, placed on the bullet's **first** line —
   `scripts/changelog-links.test.mjs` only scans lines that start with `- `, so a reference on a
   continuation line reads as an undefined number and fails the check.
3. **No rationale, no history, no measurements, no falsification lists.** The changelog answers
   *"what changed between these versions"*. It does not answer *"why is it like this"*.
4. **No bare `#N`.** Always `[#N]` plus a definition, and the definition must point at the **kind**
   of object the number actually is (`/issues/` for an issue, `/pull/` for a PR). GitHub serves
   `/issues/N` for a pull request too, so a wrong kind still clicks through.
5. **Reference-style links, never inline.** Inline URLs pushed entries to 325 characters.

### Where the reasoning goes instead

Everything the changelog is not allowed to contain is still worth writing down — just elsewhere:

| What | Where |
| --- | --- |
| Why the change is shaped this way | the **commit message** |
| A decision with lasting architectural weight | a new **ADR** in `docs/decisions/` |
| A hard limit discovered by breaking it | **`docs/CONSTRAINTS.md`** |
| How a defect escaped and what now prevents it | the **test's own header comment** |

The commit message is the natural home for a paragraph like *"the worker applied the inverse of the
server's rule…"*. 

---

## Also worth knowing before you start

- **Read `docs/CONSTRAINTS.md` first** — the file, not a range of its numbers, because constraints are
  still being added. Most "obvious" designs are ruled out there, and the constraint usually explains
  why in one paragraph.
- **`npm run verify` must pass** (typecheck + tests + doc references + version agreement + the docs
  site build). Adding a `[#N]` definition without a reference, or a reference without a definition,
  fails it.
- **A new test must be able to fail.** This repository's norm is to state the falsification: revert
  the fix, watch the named test fail. A test that passes either way is not evidence.
- **Do not write comments that restate the code.** The existing comments explain decisions and
  measured failures; match that density, and put a paragraph-long explanation in the commit message
  rather than above a ten-line function.
- **Never state the current version in prose**, and never a version in a README. `npm run
  check:version` enforces it — point at `docs/RELEASING.md` instead.
- **One writer per working directory.** Do not run Pi Central from a checkout an agent is editing;
  see [docs/DOGFOODING.md](docs/DOGFOODING.md).
- **A UI change is not verified by a test alone**, and a screenshot you did not take is not evidence.
  See [Looking at the UI](#looking-at-the-ui).

---

## Looking at the UI

A box cannot bind a port, so `npm run ui:dev`, `npm run server` and `scripts/serve-follow-harness.mjs`
belong to the operator ([C25](docs/CONSTRAINTS.md#c25--a-dev-server-cannot-run-inside-a-box-so-it-runs-on-the-host-and-the-browser-opens-it),
[ADR-0024](docs/decisions/0024-a-dev-server-runs-on-the-host.md)). Use Playwright against the built UI
instead: serve `packages/ui/dist` to the browser directly and fake the socket.

```sh
cd packages/ui && node ../../node_modules/vite/bin/vite.js build   # ~2s, no network
node scripts/ui-review.mjs streaming --width 1440 --height 900      # writes .review/streaming-1440x900.js
```

(`npm run ui:review -- streaming` is the same command where npm is on `PATH`.)

Then pass `.review/streaming-1440x900.js` to the Playwright tool **by filename**. It serves the build,
plays one fixture state, screenshots to `img-ui-<state>-<width>.png`, and returns measurements.

States are in `scripts/ui-fixture.mjs`: `empty`, `conversation`, `streaming`, `approval`, `failed`,
`longnames`. Add one there rather than editing a generated script, and keep it minimal — the file's header
says what each field reaches. `scripts/ui-fixture.test.mjs` fails if a fixture's `kind` or protocol
version stops matching the wire, so a stale fixture cannot silently review a different page.

Blocked, and each costs a turn to rediscover:

- `file://` in the browser; also `npm` on `PATH`; also `/tmp` (shell and node, `EPERM`). `$TMPDIR` and
  the working directory are writable, and `img*.png` and `.review/` are gitignored.
- A build made where `git` is unreachable stamps itself `dev`; Settings → About says so.

### Reading the result

1. **Measurements first.** The script returns boxes, `scrollWidth > clientWidth` overflows, and the
   shell's text. Those are falsifiable; a screenshot is not.
2. **The accessibility tree** for names, roles, focus: `page.locator("body").ariaSnapshot()`. A clickable
   `<div>` with no name passes every visual review.
3. **`pageerror` and console errors are results.** A CSP or React error is often the real defect behind
   "the layout is off".
4. **Contrast is already computed** from the stylesheet's tokens: `packages/ui/test/contrast.test.mjs`.
5. **The image only when a judgement is needed.** If your model rejects images (`read` of a PNG answers
   "image omitted"), use a classifier whose `input` includes `"image"`
   (`models.getAvailableOfType("classifier")`) and ask a typed question — "is the right panel's text
   clipped by the window edge", not "does this look good". One or two questions per screenshot.
6. **Then a test.** `packages/ui/test/*.test.mjs` assert against `styles.css` and the DOM. Strip comments
   before matching text, and state the falsification: revert the fix, watch the named test fail.

Reach controls by accessible name, and check that name in the source: the panel toggle is the glyph in
the right-hand bar named `Show the session panel` (`PanelToggle.tsx` is unmounted), and Settings' panes
are buttons with `aria-current`, not tabs.

### Renderers that already exist

| Script | Needs | Renders |
| --- | --- | --- |
| `scripts/render-session-html.mjs` | a session file, and `--out` pointing somewhere writable | the real `TranscriptView` over real history, as one file |
| `scripts/render-calm-preview.mjs` | a plain terminal (it writes `/tmp`) | ADR-0017's anchor and stream |
| `scripts/serve-follow-harness.mjs` | a port, so the operator | the follow scroll under simulated streaming |

### When only a live orchestrator will do

Layout, states, empty and error surfaces, contrast and focus order need nothing from the operator. A real
transcript, a live tool stream or the host-dev-port probe do — then ask for a URL and say why, and let the
operator start the server **on the host**, from whichever checkout they choose:

```sh
npm run ui:build && npm run server         # one process, one URL; prints PI_CENTRAL_URL=…
```

Fetch it with the browser, never with `curl`: the agent's browser reaches host loopback, the agent's own
HTTP clients do not (C25).

### Before you claim it works

```sh
node --test "packages/ui/test/**/*.test.ts" "packages/ui/test/**/*.test.mjs"
node node_modules/typescript/bin/tsc --noEmit -p packages/ui/tsconfig.json
```

Both are green in a clean checkout; a failure after your change is yours.

---

## Version control and GitHub
- Make a PR body concise. Reference the issue if one exists. State the motivation shortly, key changes and list relevant observations

---
