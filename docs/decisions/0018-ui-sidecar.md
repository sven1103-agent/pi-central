# ADR-0018 — A browser sidecar in its own sibling sandbox, driven by a closed verb set

- **Status:** **Withdrawn.** It was implemented and shipped, and then removed: the session browser was
  deleted because its only route into a boxed agent — the `--mcp-config` flag — belongs to a Pi package
  that `@box/pi` does not copy into the box (C23, `docs/POLICY.md`). A browser is now a grant in the
  operator's profile. The record is kept unedited below because its measurements are the reason the
  replacement's trade can be stated: see `docs/CONSTRAINTS.md` (the Box pack section) and
  `website/docs/guides/the-session-browser.md`.
- **Date:** 2026-11-22
- **Opened by:** [#276](https://github.com/sven1103-agent/pi-central/issues/276), after three spikes
- **Related:** [ADR-0002](0002-per-session-sandbox.md), [ADR-0007](0007-filesystem-access-model.md),
  [ADR-0010](0010-agent-credential-identity.md)

## Context

A UI slice cannot be closed by the agent that wrote it. `verified/manual` items wait on a human with a
browser, and `docs/ROADMAP.md` records visual review as **blocked by C1**. The cost is not aesthetic: the
agent that wrote a layout defect cannot see it, so the person reviews work that could have been corrected
before it was ever shown.

Two facts made this look impossible, and both are measured:

1. **A browser cannot live inside a session's sandbox.** Seatbelt does not nest (C1), so a session cannot
   apply any policy — not a tuned one, any. Every in-session attempt failed: `chrome-headless-shell` with
   `SEGV_ACCERR`, the full bundle at `Failed to bind() … SingletonSocket`.
2. **Widening the session to fix it buys the wrong capability.** `--enable=playwright-chrome` is not in
   `FORBIDDEN_ENABLE`, so the one-line patch is to pass it. Read what it grants *to the session*:
   `com.apple.pasteboard.1` (the user's clipboard), `com.apple.tccd`, the window server, and read access to
   `/Applications/Google Chrome.app`. That permanently widens every session's surface — and, measured below,
   it still does not produce a pixel from inside.

## What the spikes established

Three, in order, each able to invalidate the next. All run from a plain terminal, because a session cannot
apply a policy.

| Question | Answer | Where |
|---|---|---|
| Does a browser render **outside** a session, in its own profile? | **Yes** — PNG at 800×400 of a real page | Phase 0, 6/6 |
| Is loopback egress confined to the dev server? | **Yes** — a second loopback port returns `EPERM` | Phase 0 |
| Is Playwright's MCP server a cheaper sidecar? | **No** — 25 tools, no host-side narrowing, no auth | Phase 0B |
| Does it need Playwright at all? | **No** — 183 lines of CDP over `ws`, which already ships | Phase 0C |
| Can the renderer read the host's credentials? | **No**, with a *rendered* fragment — see C15c | Phase 0C |

The composite claim, measured in one run: the renderer produces a pixel **while** confined to one port and
denied the host's credentials. A run showing the confinement but not the pixel would be a policy that works
and a feature that does not.

### Three facts that changed the design, each measured rather than reasoned

- **`--no-sandbox` is mandatory.** Safehouse cannot permit Chromium's nested Seatbelt sandbox (`safehouse
  --help` says so; `chromium-full.sb` explains why). So the renderer runs with Chrome's own sandbox
  **disabled**, and its only confinement is the Safehouse profile. Every deny is load-bearing rather than
  defence in depth. A spike brief that said the opposite would have recorded a FAIL over a flag.
- **The port is the unit of confinement, not the address.** `(remote ip "127.0.0.1:*")` does not parse —
  `sandbox-exec` requires `*` or `localhost`. `localhost:<port>` is the only narrow form, which makes the
  fragment **per session**, since each session has its own dev server on its own port.
- **A hand-written deny list failed open.** A four-name fragment left `~/.gitconfig` readable while reporting
  the other three refused. That is C15c reproduced by hand within an hour of it being read: the unit of a
  path boundary is the directory, not a list of names under it.

## Decision

**The orchestrator spawns a browser sidecar as a sibling sandbox — never a child of a session — and drives it
through a fixed verb set over CDP, with no new shipped dependency.**

1. **A sibling, not a wider sandbox.** The orchestrator is unsandboxed by design (ADR-0002) and already
   spawns `safehouse` per session; it spawns a second, differently scoped one beside it. Seatbelt composes
   siblings; it does not nest. Neither sandbox can read the other.
2. **Five verbs, dispatched host-side.** `capture`, `probe`, `act`, `info`, and — since [#322] — `eval`.
   **No verb may accept a CDP method name or a filesystem path, and only `eval` may accept an expression.**
   `probe` still returns a verdict computed in the sidecar from fixed measurements. This decision originally
   read *"no verb may accept … an arbitrary expression"*, and `eval` is that sentence deliberately reversed;
   amendment 3b records why the reversal was worth the argument it costs.
3. **The tool surface is small by construction, not by filtering.** The agent may choose *which* checks to
   run and never author the assertion. That answers #276's open question 2, and it is the difference between a
   reviewer and a defendant.
3a. **A verb's `url` means "be at this address", not "start over", because there is one page.** Every verb
    used to navigate first, which discarded the page the previous verb had acted on: measured on a page counting
    loads in `sessionStorage` and clicks in memory, `capture` → `act` → `capture` produced **3 loads and 0
    surviving clicks**, and a dialog opened with `act` was absent from the next screenshot
    ([#288](https://github.com/sven1103-agent/pi-central/issues/288)). The page is now navigated to only when its
    address differs, compared host-side on parsed URLs so a trailing slash or a percent-encoding cannot force a
    reload. One fix covers the whole interaction loop: `act` → `capture` shows the clicked state, `act` → `act`
    accumulates, and `probe` → `act` → `probe` measures before and after. **This is the one piece of
    deliberate implicit state in the sidecar**, and it is bounded: one page, one address, for the life of the
    process, and a verb that names a different address still gets it — including a client-side route a click
    changed, which is a different address and therefore a navigation. Rejected: an explicit `navigate: false` or
    a fifth verb, both of which make the caller restate state the sidecar already holds — the fifth additionally
    needing an amendment here for something the existing four can express.
3b. **`eval` exists because a fixed measurement that is wrong cannot be cross-examined.** The four verbs
    could not answer a question about the box model at all, and the issue behind this amendment documents what
    an agent does instead: it wrote a PNG decoder (zlib inflate, scanline unfilter) to approximate
    `getBoundingClientRect()` from screenshots. Four measurements were unreachable — the content column's real
    edge, a resolved colour against its achieved contrast ratio, whether an empty `div` still contributes a
    flex `gap`, and a DOM count that says whether three entries rendered or two. Every one of them is a single
    `getBoundingClientRect()` or `getComputedStyle()` away.

    **The stronger reason is the second-order one.** The issue reports `probe`'s `contrast` check returning
    `"verdict": "broken"` on a page nobody had touched, with a `by` that is undocumented and ambiguous and no
    colour or achieved ratio at all. A battery that is wrong is worse than a battery that is absent: it teaches
    the agent to ignore it, or to believe a claim it has not earned. `eval` makes the battery **falsifiable** —
    an agent that suspects a verdict can measure the same element itself and say so. That is worth more than
    the surface it gives back.

    **What bounds it is shape, not a filter.** The invariant narrows to: *the agent may compose an operation
    inside the registered origin.* It may not name a path, a CDP method, or a second origin, and the process
    that would honour any of those is not in the session. On top of that, bounds that are numbers rather than
    policy: ONE deadline for the whole evaluation, enforced before each round trip as well as passed to the page
    and the transport, a 20 000-character cap on the expression, and a 256 KiB cap on the serialised answer.
    Each of the four failure shapes — threw, no JSON form, too large, never finished — is
    a **distinct stated error**, never an empty value: reading `result.value` for an unserialisable result
    yields `undefined`, and a caller cannot tell "the measurement was zero" from "the measurement was refused".

    **A promise is awaited, and the first version got that wrong in the worst way.** It sent
    `awaitPromise: false` on the argument that "awaiting would let the page decide when the call returns". A
    reviewer measured all three shapes — `(async () => { await t; return {ok:true} })()`, a `requestAnimationFrame`
    promise, and an `async` body awaiting 2000 ms under a 1000 ms bound — returning **`{}` in two or three
    milliseconds**. The third is the proof: it cannot have resolved that fast, so `returnByValue` had serialised
    the *pending* promise to `{}` and the verb had reported that as a result. A rejected promise reported success
    by the same route. That is the defect class this repository treats as a bug, not a limitation: a confident
    wrong answer to a question the caller could not check.

    So the verb now **detects, then awaits**: evaluate for a handle (`returnByValue: false`, so a promise keeps its
    identity and its rejection), ask the handle whether it is promise-like, and settle it with `Runtime.awaitPromise`
    when it is. The page deciding when to return was never the danger — it is the thing being asked for, and it is
    bounded by the same deadline as everything else, which is why that deadline is now enforced before each round
    trip rather than merely passed down: three prompt answers at 45 ms intervals still outran a 60 ms bound,
    measured, because no single call had timed out.

    **Two limits are documented rather than fixed.** `NaN` and `Infinity` arrive as `null`, because that is `JSON.stringify` and not this verb: rewriting them to strings would be surprising in a different way, and a caller who needs to tell them apart can return `{ nan: Number.isNaN(x) }`. A getter that throws reports a generic error rather than the getter's message, because the throw happens inside the page's serialiser where no stack of ours is involved; the expression that provoked it is the one to simplify.

    **A page that did not load is a refusal, not a measurement.** The same reviewer ran a `nohup` dev server that
    never started: `capture` returned a picture of *This site can't be reached*, and `probe` reported
    `verdict: ok` — an error page has no overflow, no low contrast and no overlapping boxes. Two verbs, one
    clean-looking answer about a page the session did not write. A load that does not complete inside 15 s is now
    a refusal naming the origin, because "the server is not answering" is actionable and "the page is fine" is not.

    **What it costs, stated rather than absorbed.** The rejected-alternative argument below says an injected
    instruction *"has nowhere to land"*. It now has somewhere: `eval` is a tool an injected instruction can name.
    The blast radius is the page the session's own dev server serves, in a browser with no identity on that
    origin, no second origin, no path and no network — but the old sentence is no longer true, so the README and
    `docs/UI-SIDECAR-DESIGN-OPTIONS.md` were cut back to the smaller claim. **Rejected: a `measure(selectors[])`
    verb** returning rect plus computed style. It answers three of the four needs and reproduces the defect being
    fixed, one level up: a fixed projection that is wrong is again unfalsifiable, and it re-acquires a
    caller-authored selector for no gain `eval` does not already give. **Rejected: enforcing read-only.** There
    is no cheap way to sandbox JavaScript inside the page it already runs in; a convention plus a timeout is
    proportionate when the blast radius is one session's own renderer.
3c. **Only the verb that NAMES a viewport changes one, and a caption states the size the page has.** [#322]
    reported the overridden viewport apparently outliving a `probe` and could not prove it, because no verb
    reported the current viewport. It did not leak; it was reset. Every verb except `probe` silently set
    1280x800, so `probe(390x844)` → `capture` → `probe(1280x800)` produced a capture of a desktop layout in a
    session that had only ever asked for a phone one — and the caption said "1280x800" unconditionally, so the
    one artifact a reader looks at stated a size nothing had measured. `probe` now sets the viewport and no
    other verb touches it, which makes `probe` → `eval` a measurement of the phone layout; the caption is read
    back from the page (a displayed value that is wrong is a defect, not a cosmetic issue — [PRINCIPLES](../PRINCIPLES.md)
    rule 8).
    Two tests hold it: "a verb that names no viewport does not reset the one a probe asked for" and "the
    capture caption states the page's ACTUAL viewport".
4. **Pi is pointed at the sidecar by `--mcp-config`, at a path outside `~/.pi`.** Measured (Phase 0D):
   `pi --mcp-config <file> mcp list` starts the configured server; the same command without the flag does
   not. That placement is load-bearing, not cosmetic — `~/.pi` is writable from inside every session (C6),
   so a design whose MCP configuration lived there would let the agent point Pi at a server of its choosing.
   The flag also has to precede the subcommand: `pi mcp list --mcp-config …` reports "Unknown option",
   which is how a probe nearly concluded the flag did not exist.
5. **`ws` is the only dependency, and it already ships.** CDP is JSON; it travels over a pipe (decision 12),
   not a WebSocket, because the sidecar's own egress rule blocked its connection to its own browser; `Page.navigate`,
   `Page.captureScreenshot`, `Emulation.setDeviceMetricsOverride` and one `Runtime.evaluate` with a fixed
   expression cover both verbs in 183 lines. **No `playwright`, no Pi extension, no second protocol.**
6. **Egress is pinned to one port, per session.** `(deny network-outbound (remote ip))` then re-allow
   `localhost:<port>`, plus an explicit deny for the mDNSResponder socket, which a `(remote ip)` rule does not
   touch. The port is an **input** to the fragment renderer, never a constant.
7. **The fragment is RENDERED by `renderPolicyFragment`, never written by hand.** The deny set is the one that
   already exists for sessions — host gitconfig as a *prefix*, `~/.npm`, `~/.config/gh`, the `~/.ssh`
   directory — plus the launchd-listener network deny, because `SSH_AUTH_SOCK` reaches the sidecar by default
   (C4a) and the variable is not the control.
8. **The URL policy lives in the sidecar.** Registered dev-server origins only; `file://`, `chrome://` and
   arbitrary `https://` are refused with a structured error. Enforcement is host-side because the agent
   cannot rewrite what it cannot reach.
9. **No path parameters.** The sidecar accepts no filesystem path and returns PNG bytes; it generates the
   filename, so a buggy or compromised sidecar cannot overwrite a file of its choosing.
10. **No identity.** No keychain, no `~/.ssh`, no host git or gh config, no login (ADR-0010).
11. **The sidecar dies with its session, by construction and by supervision.** macOS has no parent-death
    signal, so this is code: the sidecar holds the read end of a pipe from the session and exits on EOF, and
    the orchestrator reaps it. `kill -9` of the orchestrator must leave no live browser and no open port.
12. **Pi reaches the sidecar over loopback HTTP with a bearer token; the browser is driven over a pipe.**
    Amends the stdio design of decisions 1 and 4. A stdio MCP server is spawned by Pi inside the session's
    sandbox, where it failed with `Path does not exist` (a denied stat) and would be a child rather than a
    sibling. So the orchestrator spawns the sidecar and `mcp.json` names `http://127.0.0.1:<port>/mcp` with
    `Authorization: Bearer ${PI_CENTRAL_SIDECAR_TOKEN}`. The token is 24 random bytes, checked on every
    request including `initialize`, and forwarded with `--env-pass` because Safehouse rebuilds the
    environment. The port is **chosen by the kernel**: the sidecar binds port 0 and announces the port it was
    given, and `mcp.json` is written from that announcement. It was originally `47800 + the session's ordinal`,
    which assumed one orchestrator — session ids restart at `s1` on every launch, so a sidecar left over from an
    earlier run held the number a new launch derived for its own `s18`, and that launch lost the bind (reported
    from use as a failed browser on port 47818 with no second window open). Probing the range beforehand does not
    fix it; two fleets probe before either binds. Only the bind cannot be raced. **Consequence: a loopback port is
    reachable from every session (C5), so the token is the access control.** CDP between the sidecar and Chrome
    uses fds 3 and 4, not a WebSocket.
13. **Agents must call the typed function to receive the image.** Measured at Checkpoint B: through
    `tools.mcp({ tool })` and the `tools.mcp__<server>({ tool })` proxy the result is the caption alone;
    through `tools.mcp__pi_central_sidecar__capture` it carries the image block, shown with
    `image(result.content[0])`. The tool description says so. Whether agents follow it unaided is untested.
14. **Pi Central assigns each session its dev-server port; the agent does not discover it.** The sidecar's egress is
    pinned to one port, and a frontend toolchain cannot know it: Vite and Next default to 5173 and 3000 and move
    to the next free port when it is busy, which in a second session is the *other* session's server. So the
    port is `48000 + the session's ordinal`, above the sidecar's own listen range, and the session is told it
    twice: in the appended system prompt, with the number written in (an instruction the agent must expand
    itself is one it gets wrong), and as `PI_CENTRAL_DEV_PORT`. A server that lands elsewhere is unreachable and
    the refusal says why, rather than a wrong screenshot. `PI_CENTRAL_SIDECAR=1` turns this on; an explicit
    `PI_CENTRAL_SIDECAR_PORT` or a per-session port still overrides it. **Considered and deferred:** letting the
    agent register its own port, which widens what a browser can reach on a loopback every session shares; it
    would need the orchestrator to confirm the port is listened on by a process inside *that* session's tree.
    **Two defects found by running it, now handled.** Session ids restart at `s1`, so a session always preferred
    the same port, and a dev server the previous run's agent left behind still held it: the next sidecar probed that
    stale server and reported `verdict: ok` for a page that overflowed by 720px. So the port is the preferred one
    only if nothing is listening on it, otherwise the next free one in the range. And a dev server an agent
    starts with `&` is not in the session's process group, so teardown never reached it: three were still
    listening after the runs had exited. A port Pi Central *assigned* is therefore reaped when its session stops
    (never an explicit or pinned port, which may be someone's own dev server).
15. **The capability is offered where it can work, and off unless asked for.** `PI_CENTRAL_SIDECAR=1` turns it on
    for the installation; the directory picker then shows one checkbox, "Preview its work in a browser", and the choice
    travels with the start request as an opt-IN (`Control.start.sidecar`). The checkbox is rendered only when the
    orchestrator reports `sidecarOffered` on the snapshot — a machine with no configured browser is not offered a
    switch that would do nothing, because an inert control reads as a broken feature rather than an absent one.
    `LiveSession.sidecarOrigin` then shows the reader which address the session can see, and the Inspector renders
    it. **No protocol bump:** both fields are optional and absent means the old behaviour, which is the same rule the
    snapshot's `install` field follows, and `wire-surface.test.ts` moves the version only with the set of kinds.
15a. **The reader's answer is three-valued, and both non-answers matter.** `sidecar` is `true` (give this session a
    browser), `false` (do not, even when the installation defaults to one) or absent (the default decides). It began
    two-valued, and that made the checkbox decorative: the picker always sends the reader's answer, so an unticked box
    sent `false`, the old code read it as "no opt-in", and the default supplied a browser anyway. Measured in the first
    real run — ticking and unticking produced the same session. The snapshot therefore carries `sidecarDefault` as well
    as `sidecarOffered`, because "may I offer this" and "is it on unless you say no" are different questions and the
    checkbox needs both to start in the right state and to say so when it is a default.
15c. **The switch is in the app, and `sidecarOffered` is a capability, not a second switch.** As first written the
    feature could only be enabled with `PI_CENTRAL_SIDECAR=1`, which makes the environment the only path in. That works
    in a terminal and fails in exactly the case this product advertises: a dock PWA or a Finder-launched `.app` inherits
    no shell environment, so the reader could not reach the feature at all and nothing told them why. `sidecarOffered` is
    therefore `existsSync(browser)` — the gate the config doc comment already claimed — and the reader's **default** is a
    preference in Settings. `PI_CENTRAL_SIDECAR=1` sets the same default for a scripted launch; the in-app switch
    overrides it either way. Proven by `config.test.ts` (offered with no env var when a browser exists, not offered when
    it does not) and `sidecar-gate.test.mjs` (precedence in both directions, and absence is not `false`).
15c-i. **The answer is stored in the INSTALLATION, because the orchestrator needs it before any window exists.**
    As first written it was a preference beside `railPrefs` in `localStorage`, on the argument that it is a fact about
    this reader rather than about the machine. The argument was right and the home was wrong, for the reason ADR-0019
    records for twelve other keys: `localStorage` is partitioned per origin and the shell launches with `--port 0`, so
    there was frequently no stored answer at all. That cost more than a lost setting ([#316]): the orchestrator reopens
    the reader's sessions **before the transport listens**, so at the moment a restored session needed its answer the only
    one reachable was the installation default, and a reader who had turned the switch on came back to a fleet with no
    browsers and nothing saying so. The answer now lives at `SIDECAR_PREF_KEY` in `preferences.json`, read at restore by
    `Supervisor#readerSidecarAnswer` and written by the switch through `setPrefs`. **This is not the remembered
    server-side default refused below**, and the distinction is the whole point: there is ONE stored answer, spelled once
    in `@pi-central/protocol` and read by both ends, rather than a page answer and a server answer that can disagree.
    The three values survive intact — `undefined` (no opinion, or an unreadable store) still leaves `PI_CENTRAL_SIDECAR`
    in charge, so a reader who never touched the switch sees no change.
15c-ii. **The key it was stored under was refused by the store, so the switch never persisted.** It was
    `pi-central:session-browser` — a COLON — and `isPrefsKey` accepts `[a-z0-9.-]` only, so every write was dropped
    with a single stderr line. The switch looked like it saved, and `preferences.json` never held it. Moving the answer
    into the installation would have fixed nothing on its own. The key is now `pi-central.session-browser` (inside the
    app's own namespace, so it migrates like every other preference), and the UI reads the old spelling from
    `localStorage` once so a reader who had already chosen does not silently revert to the default ([#316]).
15d. **A `false` that never reached the wire was the checkbox being decorative a second time.** `onOpenDirectory`
    forwarded only `true` — `...(sidecar === true ? { sidecar: true } : {})` — so an unticked box sent *nothing*, which the
    orchestrator reads as "no opinion" and answers with the installation default. The orchestrator had already been
    taught that `false` means "no browser"; this line dropped the `false` first. Found by following one click from the
    dialog to the wire, not by testing either end, which is the lesson: a value can be correct at both ends of a
    path and absent in the middle.
15e. **"The sidecar started" must be falsifiable, and a session with no browser is told so.** Two defects behind one
    report. First, `ready` was a race between the port and `exited` with `Promise.resolve(port)` as one arm, so it resolved
    on a microtask and could never say no: measured, a sidecar with a safehouse path that does not exist still resolved.
    Six tests asserted `sidecarOrigin` off that lie, against a fixture whose safehouse did not exist either, so the whole
    integration surface was passing on a spawn that always failed. `ready` now resolves only on the sidecar's own
    `listening on 127.0.0.1:<port>` line and rejects otherwise; `sidecarOrigin` is set when that announcement arrives, so
    a session never claims a browser it does not have. Second, silence: a session started without a browser was told
    nothing, so it read `mcp-adapter.json` and a stale `mcp-cache.json` entry and reported "the sidecar isn't registered"
    — true and useless. `sidecarPromptArgs` now appends `NO_SIDECAR_INSTRUCTION` when the installation OFFERS the
    capability and the session did not get one, naming the stale cache as the trap it is. A genuine spawn failure becomes
    a session warning, where the other "this will not work" facts live, rather than a log line nobody reads.
15b. **A session's browser is visible in the rail.** `LiveSession.sidecarOrigin` renders as `browser :48005` on the
    row's metrics line: a sidecar is a process and a port per session, and its presence was otherwise observable only if
    an agent happened to call a tool. The port is shown because two sessions on different ports is the mechanism keeping
    them apart, so a reader comparing two rows can see it. In calm density the badge earns a row on its own, on the same
    rule as the context bar — it is present or it is not, and absence renders nothing rather than a placeholder.
16a. **`capture`'s bounds and its caption are derived from the RESULT, not from the request.** Three
    defects behind one report ([#321]): `fullPage: true` returned the viewport, because `captureBeyondViewport`
    alone changes nothing without a `clip`; a `clip` below the fold returned a correctly-sized and completely
    blank image, because the browser composites only what is scrolled into view; and the caption was the literal
    `"captured the viewport at 1280x800"` for every capture, so the one caller that cannot see the image — the
    `mcp({tool})` proxy, which returns the caption and discards the block — could not tell a 1280×300 crop from
    a 1280×2412 page. The caption is now built from the PNG's own IHDR, so it cannot say anything the bytes do
    not, and `fullPage` is a `clip` over `Page.getLayoutMetrics`'s `cssContentSize`. **Every clip sets the
    flag**, measured rather than assumed: a clip is a DOCUMENT coordinate, so a 200 px band at document y=0
    returned pure white once the page had been scrolled to y≈1248 and the real band with the flag set — while
    for a clip inside the current view the two are byte-identical. A clip is intersected with the document
    because the browser pads anything past the end with transparent white, which looks exactly like a render
    that failed, and a clip that lies wholly outside it is a refusal naming the document's size rather than a
    blank success. Rejected: **scrolling the region into view**, which changes which part of the page a document
    coordinate names and so makes the same `y` mean two things. Also fixed here: every non-`probe` verb
    re-applied a hardcoded `{1280,800}`, so a measurement at 640×480 was followed by a picture at 1280×800 —
    `probe` states the size, every other verb inherits it. `clip` and `fullPage` together are refused, because
    either answer would be a guess the caption then reports as fact. The guard that should have caught all of
    this was reading `sidecar-cdp.ts`, a WebSocket driver nothing imported since decision 12 replaced it, so the
    whole file of assertions about `capture` was being applied to dead code; that file is deleted and the guard
    reads `sidecar-cdp-pipe.ts`.
16. **The interpreter is resolved at LAUNCH, and the fallback is a bare `node`.** The sidecar is started as
    `node <entry>` from source, and that interpreter used to be `process.execPath` — the orchestrator's own binary,
    captured when the process started and never re-resolved. Homebrew bumps node by *revision*, which changes the Cellar
    path and removes the old directory, so an orchestrator that outlived a bump handed every new sidecar a path that no
    longer existed: `env: …/Cellar/node/26.13.1_3/bin/node: No such file or directory`, exit 127, reported under a
    warning that blamed the browser executable and the sidecar bundle
    ([#299](https://github.com/sven1103-agent/pi-central/issues/299)). `composeSidecarPolicy` now checks the recorded
    path at launch and falls back to the bare name `node`, which `execvp` resolves through the `PATH` the sidecar is
    already given (the `PATH` `sidecar-policy.ts` composes for its environment, which C15 explains). When neither resolves, the launch is
    refused with a message naming the interpreter and the PATH searched, which becomes the session's warning — rather
    than a child that dies with 127 and says nothing. **The common case is unchanged**: an interpreter that exists is used
    as given, with one `existsSync` and no search. **Rejected: restarting the orchestrator when its own binary
    disappears.** True, and out of scope here — that is a lifecycle question (the family of
    [#264](https://github.com/sven1103-agent/pi-central/issues/264)), and a session must be able to get a browser from a
    running orchestrator either way.

## Consequences

**Positive**

- The agent can see its own UI work, with no human and no new shipped dependency.
- A screenshot becomes the escalation rather than the default: `probe` returns a compact verdict, and an image
  is requested when the verdict is not enough.
- The capability is exactly as wide as the five verbs. Nothing about it is reachable from a session: no origin
  policy the agent can edit, no extension in `~/.pi` to replace.
- It satisfies C1 rather than working around it — the constraint is the reason for the shape.

**Negative, and the honest ones**

- **The renderer's only confinement is one policy file**, because `--no-sandbox` is mandatory. There is no
  defence in depth behind it. If the appended fragment is wrong, the renderer is unbounded at user UID.
- **The parity risk is unmeasured.** 183 lines do the verbs, not Playwright's launch layer: no network-idle
  wait (the harness waits for `Page.loadEventFired` or 8 s), no console-error collection, no proven teardown.
  **Exit condition:** if the CDP client passes ~400 lines, or needs its own launch layer, swap in
  `playwright-core` — a **library** with no tool surface, so the defect that retired the MCP server does not
  transfer — and keep the verbs, the egress and the host-side enforcement unchanged.
- **`--enable=chromium-headless` is not an option with the Chrome app bundle.** Its mach grants are necessary
  but not sufficient; the bundle `file-read` lives in `chromium-full`, so `dyld` aborts with *blocked by
  sandbox*. The surface therefore stays `playwright-chrome` and is narrowed only by the appended deny block —
  which is why the block being rendered rather than hand-written matters more here than anywhere.
- **RSS is unmeasured.** The issue estimated 150–250 MB per sidecar. Per-session is the safe default for
  lifetime and token scoping; if a fleet makes it untenable, the fallback is one process with per-session
  origin scoping inside it, which is weaker.
- **Chrome starts its own updater, and it cannot reach the internet.** Measured. Some launches run
  `GoogleUpdater --install`, which posts to `update.googleapis.com` and then starts `launchctl asuser 501 …
  --net-worker`. Two facts make that safe, both from `spikes/ui-sidecar/harness/escape-probe.mjs` against the
  real composed policy: a process started through `launchctl asuser` is refused on a port outside the policy and
  cannot write outside the profile, exactly like a direct one — so launchd is not an escape; and a request to
  `update.googleapis.com` from inside fails with `curl: (6) Could not resolve host`, while the SAME request from
  outside returns HTTP 404, so the host is reachable from the machine and the failure is the fragment's DNS deny.
  Name resolution is denied separately because a `(remote ip)` deny does not reach unix sockets.
  The updater is not silenced by a flag: it is confined, which is the property that matters if Chrome ever
  starts a helper nobody anticipated.
- **A scratch session has no browser.** No `cwd` means no dev server to reach; the verb reports
  "no browser for this session" rather than spawning something that can reach nothing.

## Alternatives rejected

**Widen the session** (`--enable=playwright-chrome` in `composePolicy`). Rejected on measurement: it grants
the pasteboard, TCC and the window server to every session *permanently*, and still produces no pixel from
inside, because the nesting failure is not a grant.

**Playwright's MCP server as the sidecar.** This was the cheapest-looking option: no broker, no extension, Pi
already speaks MCP. Rejected on measurement — `tools/list` returns 25 tools including `browser_evaluate` and
`browser_run_code_unsafe`; there is no host-side flag to withdraw one; and a client that never *declares*
`browser_evaluate` still *calls* it by naming it in `tools/call` **with no auth header**, and the server
executes. The server is the only enforcement point and it enforces nothing. Not a defect in Playwright: it is
what MCP is without `oauth`, and it generalises — any MCP server Pi Central adds inherits it.

**A Pi extension as the client.** Rejected because the extension would live in `~/.pi/agent/extensions/`,
which is writable from inside a session (C6), and `/reload` exists to pick up changes. An enforcement point
the agent can rewrite is not one. Phase 0C also removed the need for it: Pi is already an MCP client.

**Routing into the existing UI process.** The renderer that draws the dashboard holds a WebSocket that can
issue every control command (ADR-0006). Loading an agent-authored page there would put untrusted content in
the origin that controls every session.

## What a real-machine run established

The harness drives `Supervisor` directly. That is enough to prove the sidecar and not enough to prove the product, and
the gap showed: **five defects sat between two processes and a human, and the harness could see none of them.**

| Defect | What it looked like |
|---|---|
| `dist/ui` was a stale copy, and `ui:build` did not refresh it | a new control simply absent from a correct build |
| `npm run app` served the globally installed package | a plausible app containing none of the working tree's changes |
| the app adopted an orchestrator from a different package | the same, with no error at all |
| the supervisor's stdout was parsed for a URL and otherwise discarded | the diagnostics that explain the sidecar never reached the terminal |
| `shellSourceRoot` required an absolute path, and `npm run app` passes a relative one | both refusals added for the two rows above were dead code |

None was in the sidecar. Every one was a correct value that never reached a place a person could see it, and the cure
each time was the same: print the value. That is now a startup line (`Session browser: offered, browser <path>`), a
Settings row (`Served UI`), and a refusal rather than a warning where a wrong package would otherwise be invisible.

**Met on a real machine:** picker gate, per-session port, sidecar spawn, bearer token, CDP over a pipe, and a PNG
delivered to the model as an image block, with `probe` measuring a deliberate 720 px overflow on a page the session
served itself inside its own sandbox.

**Not yet met:** the ADR's own Verification table (per-row), the merge onto the version this actually ships in, and
anything on a second machine.

## Verification

| Criterion | Class | Where it is proven |
|---|---|---|
| A session renders its dev server with no human action | **verified/manual** | one real run, the PNG inline — Checkpoint B, 5/5 |
| `file://`, `chrome://`, `data:`, `javascript:` refused before the origin is consulted | verified/auto | `sidecar-control.test.ts`, "refused before the origin is even consulted" |
| A registered origin cannot vouch for a longer loopback URL, nor a host whose *text* starts with it | verified/auto | `sidecar-control.test.ts`, both prefix tests |
| A non-loopback host is refused by the loopback check, an unregistered port by the origin check | verified/auto | `sidecar-control.test.ts`, two tests, each naming WHICH check |
| No verb accepts a field that could smuggle a CDP method or a script | verified/auto | `sidecar-control.test.ts`, "the verb set is closed" + the smuggling test (scoped to `capture`, which still refuses an `expression`) |
| Only `eval` accepts an expression, and every other expression the driver sends is a module constant | verified/auto | `invariants.test.ts`, "only the eval verb evaluates caller text" — make `act` take an `expression` and it fails |
| `eval` returns the page's JSON, and an unserialisable result is a stated error | verified/auto | `sidecar-cdp-pipe.test.ts`; revert `"value" in result` to `result !== undefined` and the unserialisable test fails |
| A runaway expression is bounded by the caller's timeout and leaves the page usable | verified/auto | `sidecar-cdp-pipe.test.ts`, the elapsed assertion — restore the 20 s default and it takes 20 s and fails |
| **The live half**: a real Chromium answering `eval` | **verified/manual** | a reviewer drove it end to end against a page on a dev port: DOM reads, a side effect surviving into a second call, a thrown error carrying the page's own stack, a syntax error, `undefined`/`BigInt`/`Symbol`/circular each refused by name, a 300 KiB result refused against the cap with both sizes, and an infinite loop stopped at 1010 ms under a 1000 ms bound. **The same run found two defects this table could not**: every async expression returning `{}`, and a page that never loaded reported `verdict: ok`. Both are fixed and now have their own tests — `sidecar-cdp-pipe.test.ts`, "a promise is AWAITED" and its rejection pair; `sidecar.test.ts`, "a page that never loaded is a REFUSAL" |
| `probe` takes a choice of checks, never an assertion to run | verified/auto | `sidecar-control.test.ts`, and the verb's own doc comment |
| `probe` names the offending selector from JSON alone | **verified/manual** | one overflowed render: the 720px overflow was measured independently |
| Egress is confined to one port | **verified/manual** | a second loopback port returns `EPERM` — `escape-probe.mjs`, in a plain terminal |
| The internet is unreachable from a session | **verified/manual** | inside: `Could not resolve host: update.googleapis.com`; outside: HTTP 404 for the same request |
| The sidecar dies with its session's process | verified/auto | `sidecar-session.test.ts`, on every path that ends a session |
| The sidecar's config, policy and profile are REMOVED when the session stops | verified/auto | `sidecar-session.test.ts`, "removes its sidecar's state" |
| A session that did not ask for a browser gets none, and an unticked box outranks the default | verified/auto | `sidecar-session.test.ts`, the opt-out test |
| A RESTORED session comes back with the browser the READER chose, not the installation default | verified/auto | `open-sessions.test.ts`, "a restored session gets the browser the READER chose" — delete the `sidecar` spread in `restoreOpenSessions` and it fails |
| A reader with no stored answer still gets the installation default, never `false` | verified/auto | `open-sessions.test.ts`, "a reader with NO stored answer" — make `#readerSidecarAnswer` return `?? false` and it fails |
| A stored `off` outranks the installation default on a restore too | verified/auto | `open-sessions.test.ts`, "the switch OFF is obeyed" |
| The switch's key is one the preference store actually keeps | verified/auto | `sidecar-pref-store.test.ts`, "the store ACCEPTS the key" — asserted through `isPrefsKey`, which is what dropped the colon spelling |
| A pre-release answer in `localStorage` is carried over rather than lost | verified/auto | `sidecar-pref-store.test.ts`, "a pre-release answer … is carried over" |
| "No opinion" is stored as ABSENCE, so a later installation default still applies | verified/auto | `sidecar-pref-store.test.ts`, "no opinion is stored as ABSENCE" — replace the removal with a sentinel and it fails |
| A **scratch** session has a browser too — it is a cwd property, not a mode, so the gate does not exclude it | verified/auto | `sidecar-session.test.ts`, the scratch test |
| Closing the sidecar's stdin takes it down; stopping twice is harmless | verified/auto | `sidecar-supervise.test.ts` |
| `--mcp-config` precedes any subcommand | verified/auto | `sidecar-supervise.test.ts`, pinned positionally after the third occurrence |
| The MCP config is `0600`, under the state root, outside `~/.pi` | verified/auto | `sidecar-supervise.test.ts` |
| A wrong, absent, prefixed or other-session token is a 401; a positive control is a 200 | verified/auto | `sidecar-server.test.ts`, real processes |
| The browser is visible in the rail while it runs | verified/auto | `sidecar-gate.test.mjs` |
| A verb does not reload a page the sidecar is already showing, so a click survives into the next `capture` | verified/auto | `sidecar.test.ts`, "act does not reload a page…" (revert it and the sequence reads `navigate, capture, navigate, click, navigate, capture`); `sidecar-cdp-pipe.test.ts`, the parsed-URL comparison |
| `capture`'s caption names the size the PNG actually has, and `fullPage` clips to the document | verified/auto | `sidecar-cdp-pipe.test.ts`, "the size a capture reports is the PNG's…" and "fullPage sends captureBeyondViewport AND a clip…" — restore the shipped `capture` and eight of these fail; `sidecar.test.ts`, "a caption and the image it accompanies always agree" |
| A clip past the viewport or past the document is an image, a trimmed image, or a refusal — never a blank success | verified/auto | `sidecar-cdp-pipe.test.ts`, "every clip asks for captureBeyondViewport…" and "a clip wholly outside the document is a refusal"; measured against a colour-banded page |

The restore assertions observe the **decision** rather than a live sidecar, because a test's temp root is under
`/var/folders`, which `assertPrivateLocation` refuses on purpose — so no sidecar can start in one (C10 on top of C1).
The `spawnSidecar` constructor seam counts the spawns, which is the fact under test: `did the restore ask for a browser?`

CI has no `sandbox-exec` (C10), so everything touching a real policy runs in a plain terminal. The harnesses
stay under `spikes/ui-sidecar/harness/`: a spike is not a test, and production assertions belong beside the
code they constrain.

[#316]: https://github.com/sven1103-agent/pi-central/issues/316
[#321]: https://github.com/sven1103-agent/pi-central/issues/321
[#322]: https://github.com/sven1103-agent/pi-central/issues/322
