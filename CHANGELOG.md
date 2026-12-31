# Changelog

Notable changes per release. Format follows [Keep a Changelog](https://keepachangelog.com/);
versions follow [Semantic Versioning](https://semver.org/).

This project's early history was a research spike plus a hard look at what the spike got wrong, so
several entries below record **defects that shipped and were fixed** rather than only features.
They are kept because each one is the reason a constraint or an invariant test exists.


## [Unreleased]

<!-- Empty at tag time: a release cannot ship undocumented changes. -->


## [0.23.0] — 2026-12-31

### Added

- Errors appear as individually readable and dismissible toasts above the composer, with repeats counted instead of duplicated; orchestrator refusals carry a structured notice code, severity, operation and retryability (protocol v22).
- Finished tasks emit one separate completion event and show one operating-system notification from a running browser/PWA or the Electron main process, with installation preferences for enabling and background-only delivery (protocol v23).

### Fixed

- Opening a directory or the workspace in the file manager opens that folder rather than selecting it in its parent ([#255]).


## [0.22.0] — 2026-12-24

### Changed

- The prompt composer folds to one row once a conversation starts and unfolds when focused, animating the height change.
- The HUD keeps the last finished turn's step and duration until the next run starts.
- The transcript shows a quiet three-dot working indicator in the assistant bubble while a run is active.


## [0.21.0] — 2026-12-23

### Added

- A signed installer and `pi-central update` install and update a versioned release tree on macOS and Linux, verifying the manifest signature, archive SHA-256 and extracted version before switching `current` — ADR-0031.
- The first-prompt composer offers the session's model and thinking level before the first turn.
- A topbar session tab strip switches among open sessions, keeps stable order and shows each session's state, with a close control that only removes the tab from view.
- The session rail groups idle and stopped scratch sessions under a foldable **Scratch** section, titles them from their first prompt and adds an **Overview** button.
- The session overview sheet searches and groups all sessions by active, project and scratch, with direct **Stop**, **Stop & delete** and **Delete** actions.
- **Stop & delete session** stops a live session and removes its transcript, sidecar and—for scratch sessions—its workspace in one confirmed action (`stopAndDeleteSession`, protocol v21).

### Changed

- The first-prompt composer no longer repeats **New session** and **Open in a directory…**; those remain in the session rail.
- New scratch sessions use a unique workspace suffix after the handle so deleting one cannot collide with a reused session handle.
- Session deletion is labelled **Delete session** and runs the same scratch workspace cleanup from the HUD menu, Session panel, stopped-session view, History and overview.


## [0.20.0] — 2026-12-22

### Added

- Hovering or focusing the HUD's context gauge shows the estimated split of the context into system prompt, tool declarations and conversation, with the token total and window.
- One control-wheel button in the HUD corner opens the session controls menu: Stop, Resume, Retry, Compact context, Forget and Delete transcript, each with its icon and full label, plus New session here for project sessions after a separator.

### Changed

- A wide session HUD above the transcript replaces the margin Session and Status cards: the session name centred on top with the workspace beneath, the live turn sharing the row with status chips and the model/reasoning trigger, and narrow windows or reading focus folding it into a dense form with a Details drawer.
- The session name stays centred when a scratch badge is present, and the live clock icon sits on its row's 24px centre line.
- The context gauge is a deterministic row of twenty whole 5% tiles on a muted positional ramp, with no ctx/% label; cost moves to the Session panel's usage table.
- The HUD omits the redundant idle and working state chips; queued work and states that add information (`needs you`, `failed`, `stopped`, `starting`) remain.
- The brand-green travelling activity bar rides the HUD's top edge while a run is active, with reduced motion parking it visibly.
- The HUD sizes to its content instead of stretching across the column, and the idle state keeps placeholder step, clock, status and trace fields so the row does not shift when a run starts.
- The HUD workspace row no longer repeats New session here; the control menu is its only home.
- The HUD model trigger shows Pi's model display name without its family/provider prefix, carried on the session snapshot so a reload renders it consistently.
- The no-session landing is a focused first-prompt composer; submitting a prompt there starts a scratch session and sends it once the session is idle.
- A failed session shows the reason and Retry, Forget and Delete actions where the conversation would be; a prompt submitted from the landing is sent once a retry makes the session idle.
- Assistant replies sit in their own left-aligned bubble with a brand-green edge and label while the body text stays on the high-contrast reading colour.

### Removed

- The Reload resources control and the Pi extension Pi Central provisioned for it: Pi Central ships no custom Pi extensions, the wire protocol drops `reload`, and the toolset check now advises starting a new session.

### Fixed

- A page reload no longer flips the model label from the raw model id to the catalogue's display name.

### Documentation

- The README and architecture diagram are refreshed for Strands Box, with simpler wording, current Box launch details, and clearer local-asset and egress controls.


## [0.19.1] — 2026-12-21

### Fixed

- The orchestrator announces its URL before reopening the previous sessions and validates a Box profile without blocking, so the desktop app no longer reports "the orchestrator did not start" when a dozen boxed sessions take longer than ten seconds to restore.


## [0.19.0] — 2026-12-21

### Added

- `scripts/ui-review.mjs` writes a Playwright script for one UI state from `scripts/ui-fixture.mjs`, so a change to the interface can be measured and photographed without a dev server.
- An empty window opens one scratch session with a centred, focused first-prompt field and explicit **New session** and **Open in a directory…** actions.
- A shared two-colour loader with inline, default and large forms now accompanies one short phrase in every explicit loading state.
- The empty first prompt shows the small title **How can I help you today?** above the field.

### Changed

- The Live turn card has a fixed height, so nothing on it can move the card at the tail of the transcript; its thinking mark is a slowly pulsing brand-green brain, and a thin brand-green bar along the top edge shows that work is happening whatever the current phase.
- A starting session shows a large loader and preparation phrase instead of a disabled prompt, then focuses the field when idle.
- The shared loader uses the Pi Central logo's brand-green token.
- The prompt field has a clearer border, radius and focus ring, and moves from the centre to the transcript dock when the first turn arrives, with reduced motion respected.
- The activity bars' marks are drawn 24px icons rather than 16px text glyphs, so each item is a recognisable picture of what it opens, and the icons keep their size in reading focus.
- The activity bars are 56px wide with 44px items, so a 24px icon is no longer pressed against the window's edge; reading focus narrows them to 46px.
- Activity-bar tooltips use 15px reading text instead of 10px metadata text ([#275]).
- Session companions sit in the horizontal margins beside the centred transcript — name, workspace and model leading; state, usage and controls trailing — in framed, rounded panels with a larger shared top gutter; they collapse to edge tabs on narrow windows and in reading focus instead of squeezing the conversation.
- Your own prompts render as right-aligned, rounded messenger-style bubbles so they are easier to find when scanning a long transcript.

### Fixed

- The first turn stays at the top of the transcript.
- An in-flight turn shows one Live turn card with a ReAct step index and elapsed timer, a sentence stating what the agent is doing, and a trace mark that opens the Trace panel for that turn; failed or unfinished calls appear as a counted warning badge instead of a banner, and routine tool and thinking rows stay in the Trace panel.
- The UI review conversation fixture passes real messages through the transcript reducer, so the reviewed conversation renders its turns.
- The selected activity-bar item's edge marker is drawn inside the window instead of 1.5px off it, where it was clipped to a quarter of its width.
- Activity-bar controls show only their custom hover label instead of also opening the browser's native tooltip over it, and the keyboard-shortcuts control keeps its chord in that label.
- A test run interrupted with Ctrl-C removes the `.test-box-session-*` fixture directories it created, instead of leaving them untracked in the checkout.


## [0.18.3] — 2026-12-20

### Fixed

- A session that fails while open sessions are restored no longer crashes the orchestrator at startup with `ERR_UNHANDLED_ERROR`; the failure is reported on the session, so the rail shows it as failed.


## [0.18.2] — 2026-12-20

### Fixed

- A Box profile that redirects `PI_CODING_AGENT_DIR` — the reference profile uses `${{ storage.pi }}` — has its session store found, so stopping and deleting a session no longer reports that `…/default/agent/agent/sessions` does not exist.
- The desktop app resolves Strands Box through the login shell and hands its path to the orchestrator, so a Box installed in `~/.local/bin` is used instead of failing profile validation with `spawnSync box ENOENT`.


## [0.18.1] — 2026-12-20

### Added

- A Box session is told which host loopback ports in 3100–3199 have a dev server listening, and the session panel shows the same list, so an agent opens a dev server started on the host in its browser.

### Changed

- A generated Box profile no longer declares `[[agent.ingress]]` ports, which no command inside the box can bind, and keeps the loopback band permits in its policy.


## [0.18.0] — 2026-12-06

### Security

- `ws` is 8.23.1, so a peer's pings can no longer exhaust memory through unbounded automatic pong responses ([#328]).
- `dompurify` is 3.5.1, outside the range of a sanitiser advisory the lockfile had pinned into ([#328]).

### Added

- The prompt field lists the commands a session can run as you type `/`, offering extension commands, prompt templates and skill commands with what each does and where it came from ([#326]).
- Accepting a listed command inserts its name and leaves the caret ready for arguments instead of sending, so a command can be given context in the same message ([#326]).
- A session with no commands says so, and says that slash text is still sent as ordinary text, instead of showing an empty list ([#326]).
- Extension commands are not offered while a run is in flight, because Pi refuses to queue one; the picker states how many it withheld ([#326]).
- A guide to choosing a session's sandbox backend: how to build a Box profile from your Pi settings, link one you already run, and go back to Safehouse ([#335]).
- The session-browser guide states what replaced the removed feature: a loopback port range in a policy rule, and Playwright's MCP server declared in the profile.
- The manual states that Strands Box is the backend that ships, that Agent Safehouse is a macOS-only fallback removed in the next minor, and that Linux runs without being tested end to end.
- The user manual renders as a VitePress site, served by `npm run site:dev` and published to GitHub Pages on changes under `website/`.
- `npm run site:build` runs in CI, so an internal link that resolves to no page fails the build.
- A guide's cross-reference to the engineering record becomes a link to the file on GitHub instead of a dead page.
- The site build copies the brand mark into the served tree, so the logo has one source.

### Changed

- The platform-independence spike finds no measured blocker: the deny set translates, the credential model improves, and the Linux limitation that appeared to rule the sandbox out is a stale documentation line ([#303]).
- Isolation is defined as a three-part backend interface — an argv, a policy whose `forbid` wins regardless of order, and a statement of which file operations that policy covers — and macOS is described as where the only current backend runs, not as a product constraint ([#304]).
- The macOS-only constraint and the README's requirements table name the pair (a supported `pi`, a supported sandbox backend) rather than Safehouse alone, which was the narrower measured reason ([#304]).
- The spike's platform-agnostic checks run on every push, and its Box-dependent checks run in the portability probe workflow, so a claim ADR-0020 rests on cannot go stale unobserved ([#304]).
- The sandbox policy becomes configurable in one direction only: one shipped profile named `solo`, and an installation overlay that may narrow freely while a widening is refused rather than merged ([#314]).
- `pi` is measured to start inside a Strands Box on Linux, so the "doesn't run on Linux" limitation is stale in fact and not only in date ([#305]).
- A started box refuses a unix-socket connection by mount view rather than by rule, so the one deny with no rule-shaped counterpart is enforced anyway ([#306]).
- A sandbox backend is an interface — an argv, an order-independent policy, a stated coverage of file operations, and a named owner of the policy — and a backend that accepts a deny it cannot enforce is refused at admission ([#308]).
- Every workflow reads `github.token` rather than `secrets.GITHUB_TOKEN`, so the claim that no workflow references a stored secret is true of the files as well as of the policy ([#308]).
- A second backend is implemented behind the interface, and Box accepts the profile it renders, including the fingerprint that a deny belongs in the filesystem list and not in the policy ([#310]).
- The deny set ships as a named profile, solo, rather than as a literal, and an installation overlay that would widen it is refused at load instead of merged ([#314]).
- `check-config` and the Inspector report the configured Box profile, its validation result, and Box’s limits ([#312]).
- The profile-portability check reads the shipped profile data instead of a restatement of it, so the rule it asserts is about the set that ships ([#314]).
- The keychain and its lock-prompt machinery are deleted: a session is denied the keychain files and granted no mach-lookup, and a test fails if a `!security` command-key or the grant returns ([#309]).
- One shipped profile serves BOTH sandboxed processes of a session, with a rule saying which it binds, so the sidecar no longer carries a hand-written deny list beside the shared one ([#309], [#311]).
- `capabilities.ts` keeps its not-provisioned versus provisioned-but-unreachable distinction for four findings, and loses the fifth with its subject ([#311]).
- Sandboxed sessions can launch under an operator-owned Strands Box profile after Box validates it, with no fallback to another backend ([#310]).
- Pi Central JSON policy profiles use `PI_CENTRAL_POLICY_PROFILE`, leaving `PI_CENTRAL_BOX_PROFILE` for named Box profiles ([#314]).
- First-run setup creates or links an existing Box profile, checks it without asking for a project folder, and starts a scratch session without a restart or profile environment variables ([#310]).
- First-run setup is a choice of three parallel paths — set one up, link one you have, or keep Safehouse — with each path’s controls appearing under it and one action at the foot ([#310]).
- A generated Box profile is offered even when a profile already exists, written under a free name so yours is never replaced ([#310]).
- The generated Box profile lists every provider your Pi settings declare, and you choose which ones it includes ([#310]).
- **Set up Box for me** opens the complete profile review without first showing a loading screen ([#310]).
- Provider checkboxes update immediately without moving the review or losing focus ([#310]).
- The review sits at the same height as the screen that leads to it, so the first-run setup no longer jumps ([#310]).
- Unticking every provider keeps the choices on screen and prevents saving until one is selected ([#310]).
- The profile review is shorter: a model, one line per provider, and the rest behind **Technical details** ([#310]).
- **Technical details** groups paths that can only be denied read-only by folder, instead of one line per file ([#310]).
- The review no longer calls a keychain-backed provider ready, and says where its key actually is ([#310]).
- Install and the settings guide describe the first-run backend choice and the Strands Box pane from the labels the app actually renders, instead of Safehouse alone ([#335]).
- The FAQ answers what a Linux run is worth, and the command line reference says which flag applies to which backend.
- The README introduces the product and hands the rest to the manual instead of restating it, and no longer claims a browser of its own.
- The engine's startup banner, the startup line about a session browser, and the `PI_CENTRAL_BROWSER`, `PI_CENTRAL_SIDECAR`, `PI_CENTRAL_SIDECAR_PORT` and `PI_CENTRAL_BOX_SIDECAR` variables are gone with the feature.
- The engineering record describes the tree it ships with: `POLICY.md` no longer documents an opt-in for a removed feature, and ADR-0018 is marked Withdrawn rather than Proposed.

### Removed

- The session browser: its process, its five verbs, its per-session port and token, and every control for it. A browser is now a grant in your Box profile rather than a feature of Pi Central ([#335]).

### Fixed

- Box resolves the host Pi installation instead of the checkout’s Pi when Pi Central is started by an npm script ([#310]).
- Box sessions do not receive browser flags until the operator enables browser support for a compatible profile ([#310]).
- History reads transcripts from the named Box profile’s actual storage and shows the configured directory instead of the Safehouse default ([#310]).
- A start on a port that is already in use explains the second server instead of crashing with an unhandled socket error ([#114]).
- Startup says what it is waiting for, and an empty session list is only shown once the first snapshot has been read ([#285]).
- A programmatically focused heading, dialog or region paints no focus ring, so setup no longer opens with a blue frame around its title ([#285]).
- The greeting stays up for two seconds, centred, and fades into the app instead of flashing past ([#285]).
- The provider projection is refreshed from your Pi settings before each launch, so a new provider reaches a boxed session without regenerating the profile ([#310]).
- Settings reports what the projection refreshed and names any provider your profile does not route ([#310]).
- Box setup can be left while a profile is checked or reviewed, without leaving a new install undecided ([#310]).
- An installation that chose Box can still switch back to Safehouse, so a broken profile is never a lock-out ([#310]).
- The keyboard reference's backslash key row renders as a key cap instead of breaking the table, as the backslash had escaped its own closing tag.
- The sandbox guide states that a program in a box cannot bind a network port, so a dev server has to run outside it, and the session panel reports the limit beside the others.
- The session-browser guide's Playwright example says what a bare `[mcp.playwright]` table does **not** grant, points at a reference profile that carries the browser's filesystem and Mach grants, and states that only a headless browser can start under Box.

## [0.17.0] — 2026-11-30

### Security

- The dashboard's WebSocket refuses a handshake from any origin but the dashboard itself, so a page the reader visits can no longer drive `prompt`, `readFile` or `delete` through `ws://127.0.0.1:8787/ws`.

### Added

- A session browser can evaluate an expression of the agent's own in the loaded page and return its JSON, so the box model and computed style are measurable rather than guessed from a screenshot ([#322]).
- An expression that throws, returns something with no JSON form, exceeds the result cap or runs past its timeout is reported as a distinct error instead of an empty value ([#322]).
- An expression that returns a promise is awaited and its settled value returned, instead of the pending promise being serialised to an empty object and reported as a result ([#322]).
- A promise that rejects is reported as a failure, not as success ([#322]).
- The evaluation bound covers the whole verb, so a caller asking for 60 ms is not made to wait through three round trips ([#322]).

### Fixed

- A context larger than the session's model window is stated as an overrun — `ctx 100% over by 37%` — instead of a bar capped at 100 beside a number that was not ([#270]).
- The header meter, the rail row and the Session panel bound the figure in one place, so a gauge and the number beside it cannot disagree ([#270]).
- `capture` with `fullPage` returns the whole document rather than the viewport ([#321]).
- A capture's caption names the size the PNG actually has, so a cropped image can no longer be reported as a full one ([#321]).
- A `clip` past the fold returns the region or a refusal naming the document's size, never a blank image with a success caption ([#321]).
- `capture` keeps the viewport `probe` set instead of resetting it to a hardcoded size ([#321]).
- `info` refuses an argument it does not define, rather than accepting any ([#322]).
- A page that never finished loading is refused by name instead of being captured and reported `verdict: ok` on the browser's own error screen ([#322]).

## [0.16.4] — 2026-11-29

### Fixed

- A session restored after a restart comes back with the browser the reader chose, instead of without one unless the installation default happened to be on ([#316]).
- The session-browser switch is stored by the installation rather than by one browser origin, so the orchestrator can read it before any window connects — and it survives a change of port ([#316]).
- The switch's stored key is one the preference store keeps, so turning it on or off is remembered rather than dropped on write ([#316]).
- An answer stored by the release before this one is carried over instead of reverting the reader to the installation default ([#316]).

## [0.16.3] — 2026-11-25

### Changed

- The README shows a loop of the real dashboard instead of a screenshot that predated the activity bars, and a still of Zen mode beside it ([#7]).

### Fixed

- A session browser starts after a Node upgrade removed the interpreter the orchestrator was started with, and when nothing can be found the warning names the interpreter instead of the browser ([#299]).

## [0.16.2] — 2026-11-24

### Fixed

- A session browser that fails to start says why — the exit status and the process's own last words — and the advice is chosen from the cause instead of promising a log that does not hold it ([#296]).
- A port refusal is one stated line rather than a stack trace, so the cause survives into the message that reports it ([#296]).
- A session browser's port is assigned by the operating system instead of derived from the session number, so a sidecar left over from an earlier launch can no longer take the port a new session needs ([#296]).

## [0.16.1] — 2026-11-24

### Added

- The reader's preferences are kept by the installation and read over the socket, so they survive a restart, an update and a change of port ([#285]).
- ADR-0019 records the decision, and why a fixed port, a bounded retry list, a cross-origin copy and a custom protocol were all refused ([#285]).
- Settings says where preferences are kept, and states when they cannot be ([#285]).

### Changed

- The README sells the session browser: a diagram of the sandbox, the MCP wiring, and why Playwright's MCP server was refused ([#293]).

### Fixed

- `act` clicks a page the sidecar keeps, so the next `capture` or `probe` shows the state after the click ([#288]).
- The chosen set of models survives quitting and relaunching the desktop app, and an update ([#285]).
- The roster, the rail, the panel, the transcript's measure, the trace and the chooser directory survive too ([#285]).
- A value stored by the release before this one is carried into the installation instead of being lost on the first launch after the upgrade ([#285]).
- A preference that cannot be saved is reported once, rather than silently dropped or reported once per key ([#285]).
- A corrupt or unreadable preferences file is reported as a failure, so the reader is not shown defaults as though they had chosen them ([#285]).

## [0.16.0] — 2026-11-22

### Added

- A session can drive its own browser in a sibling sandbox and screenshot a page it served, so the model can see the UI it built ([#276]).
- Settings gains a **Session browser** switch, and the directory picker offers a session a browser; the Inspector shows the address it can see ([#276]).
- A session's browser appears in the rail as `browser :<port>`, and a session without one is told so rather than left hunting a stale MCP cache entry ([#276]).
- ADR-0018 records the sidecar as a sibling sandbox driven by four host-side verbs ([#276]).
- The published package ships the sidecar as its own bundle, so an installed copy can start one ([#276]).
- A served UI older than the build in the checkout says so at startup, naming the rebuild ([#276]).

### Changed

- The app shows the orchestrator's startup lines in the terminal instead of discarding all but its URL ([#276]).

### Fixed

- A session can no longer be handed a Chromium feature: `playwright-chrome` composed cleanly before ([#276]).
- The sidecar's renderer is denied `~/.npmrc` and the gh caches, which the base profile granted ([#276]).
- The Inspector's command string now matches the argv that actually runs ([#276]).
- `npm run ui:build` also refreshes the copy the app serves, so a fresh build is the one on screen ([#276]).
- Stopping a session removes its browser's config, policy and profile, not only the process ([#276]).
- A session reports its browser only once it is listening, and a failed one is a warning rather than a log line ([#276]).
- Running from a checkout refuses to launch a different installed package, and refuses to adopt an unidentified running orchestrator naming the pid to stop ([#276]).

## [0.15.0] — 2026-11-22

### Added

- A followed transcript holds its newest line above the window's foot, and the reader can put it back at the foot ([#279]).
- Following the tail glides instead of teleporting, capped at one prose line per frame ([#279]).
- The transcript's scrollbar is replaced by a fade at each end, so the reading column has one width ([#279]).
- ADR-0017 records the anchor and the scroll, and defers the coalescing of streaming text to its own slice ([#279]).

### Fixed

- The session's details are laid out by the width they actually have, so the peek panel no longer clips its own content on the left ([#281]).
- A focused control inside the peek panel no longer leaves a horizontal offset behind it ([#281]).
- The session band spans the conversation instead of stopping at the details column's width ([#281]).
- No child of the session details is wider than the box it is given, so the block no longer paints past the row's right edge into the panel ([#281]).
- The prose and the composer end on the same right edge again, and the reading column keeps its width when a transcript grows past one screen ([#281]).
- The transcript stays centred in the reading row in every state, with the session's details occupying the trailing margin ([#281]).
- Hovering the session list's control previews the roster, and the preview can be used: it follows the pointer onto the list and a press pins it open ([#281]).

## [0.14.0] — 2026-11-22

### Added

- The session list's width, density and visibility are the reader's, remembered across restarts, with a resize handle and a Session list section in Settings ([#275]).
- Idle and Stopped fold from the whole heading, with a disclosure mark large enough to see, keeping the count and opening themselves when a session arrives in them ([#275]).
- ADR-0016 records the decision: the list’s visibility is a reader preference and the 1024px breakpoint is only a floor ([#275]).
- Reading focus (`⌘⇧.`) gives the conversation the window: the fleet counts, the session band and the composer's hint row step aside, and the panel keeps everything they stated ([#275]).
- The conversation is centred on its own lane rather than on the pair it forms with the session header, so hiding the list no longer leaves it off centre ([#275]).

### Fixed

- The session header stays on screen between 1080px and the width where the lane and the header both fit, instead of being drawn past the right edge ([#275]).
- A long transcript scrolls again, and the composer stays below it instead of being pushed behind the text ([#275]).
- Reading focus keeps the session header while the panel is closed, so the session's controls are never unreachable ([#275]).
- In reading focus the session's details keep their own column beside the conversation, narrowed to a tab that opens on hover, focus or click ([#275]).
- The details tab states the session's state and its context pressure, and Escape closes the panel instead of stopping the run beneath it ([#275]).
- The details panel no longer opens empty when the Session panel already states the same facts ([#275]).
- The details panel opens at its own width instead of collapsing to the width of its tab ([#275]).
- The details keep their layout inside that panel, instead of rendering as unformatted text ([#275]).

### Changed

- In reading focus the session's details rest as a named tab on the conversation's edge, peek on hover or focus, and latch on click for that session ([#275]).
- A row's metrics line is shown only when it can change a decision: a nearly-full context, queued work, or a failure ([#275]).
- An activity bar item shows its name on hover and on keyboard focus, so the glyphs no longer have to be remembered ([#275]).
- Zen mode is the reading-focus mode by its popular name, and `⌥⇧Z` toggles it beside `⌘⇧.` ([#275]).
- Option chords match the physical key against every letter it could carry, so a binding on an Option letter fires on macOS on a non-US keyboard without asking the browser for the layout ([#275]).
- The session list can be hidden above the breakpoint, and the left bar's `☰` brings it back as a column rather than as a modal ([#275]).
- The left bar separates page navigation from the session list's toggle, so `Sessions` never rearranges the page it navigates to ([#275]).
- The session list's toggle shows the list from any page instead of changing a preference that page cannot display ([#275]).
- A running session can re-read its extensions, skills, prompt templates, MCP servers and context files without being stopped, and asks before abandoning a run in flight ([#274]).
- Pi Central says whether a session's toolset has changed since it last read its resources, or that it cannot tell ([#274]).
- A followed transcript holds its newest line above the window's foot, and the reader can put it back at the foot ([#279]).
- Following the tail glides instead of teleporting, capped at one prose line per frame ([#279]).
- The transcript's scrollbar is replaced by a fade at each end, so the reading column has one width ([#279]).
- ADR-0017 records the anchor and the scroll, and defers the coalescing of streaming text to its own slice ([#279]).

## [0.13.0] — 2026-11-21

### Added

- A live session can be compacted on request from the session header, the composer or the session panel, whether or not Pi's automatic threshold has been reached, and the control says what a compaction costs while it runs ([#263]).
- The model picker offers the models a reader chose, with the full catalogue one labelled control away and a filter over it ([#265]).

### Fixed

- A reboot raises one keychain prompt for the whole launch rather than one per restored session, cancelling is a supported answer, and a locked keychain is stated in Settings and on each affected session ([#269]).

## [0.12.0] — 2026-11-15

### Added

- ADR-0014 proposes one bounded OS action: reveal a resolved path in Finder, so a PDF, an archive or a video is reachable without a renderer per format ([#254]).
- `⌘.` stops the focused session and `⌘⌫` deletes its transcript, each confirming at the second press ([#253]).
- The Stopped heading selects its whole group, so finished sessions are cleared in one confirmation ([#253]).
- `⌘F` forgets the focused session: the row leaves the list, the transcript stays ([#253]).
- `⌘K` opens every keyboard shortcut, reachable from the app bar's `?` control ([#253]).
- A file the viewer cannot draw can be shown in Finder, from the tree, for every format — including a PDF, an archive or a video ([#255]).
- The workspace itself can be shown in Finder from the file panel's header, so a folder holding only dotfiles — or nothing at all — is not a dead end ([#255]).

### Fixed

- The keys sheet and both destructive confirmations take focus once on open, instead of on every shell re-render ([#253]).
- A shortcut on a key the reader's layout types with Shift now fires, so `⌘1`/`⌘2` work on AZERTY ([#253]).
- The keys sheet is bounded by the window and scrolls its list, so its `Close` button is reachable ([#253]).

## [0.11.1] — 2026-11-11

A hotfix for one behaviour: **a session's context usage and cost were blank for the whole of a new
session's first run, and appeared only when it stopped to ask something.**

The dashboard was not wrong about the numbers, it never asked for them. `contextPercent`, `tokens`
and `cost` were refreshed only on `agent_settled` — the end of an entire run (C8) — so a session given
a complex task reported `ctx —`, no rail bar and no cost for every minute of it, including the minutes
it was spending money. `compaction_end` was the one exception, added because a compaction must show the
drop it just produced; the same argument was never applied to the ordinary case.

So the cadence is now once per turn. **`turn_end` is the right point rather than `message_end`:** Pi
aggregates from the messages it has persisted, which happens as each message ends, so the turn is the
first moment a whole assistant response and its tool results are in the count — and asking at
`message_end` would mean two asks per turn, because the assistant turn ends immediately after it.

One consequence had to be handled rather than hoped for. A per-turn ask can overlap a compaction and a
settle, and a Pi that answers slowly would otherwise collect one 20 s-deadline promise per turn. The
refresh is now a coalescer: one `get_session_stats` in flight per session, with asks that arrive during
it merged into a single follow-up — merged rather than dropped, because a turn that finished mid-flight
has already made the in-flight answer stale.

Two smaller things this touched. Pi's payload is narrowed once, so `null` — the honest "Pi has not
measured this yet", and the state right after a compaction — stays `null` rather than becoming a
fabricated `0%` meter; a genuine `0` is still reported as `0`, which is the other half of the same rule.

And two guards were wrong in ways that only a release exposes. `released-immutable.test.mjs` named
`## [0.1.0]` whenever a new issue reference was added, because it split sections on any `##` and so
let the oldest release's body run to the end of the file and swallow the shared reference block. The
version gate refused to run at all on a machine that had built the desktop shell — `npm run install-app`
writes a `dist-app/package.json` with the version baked in at build time, so bumping the version
reported a disagreement about an artifact nobody ships. Both were found by cutting this release.

### Fixed

- Context usage, tokens and cost are read once per turn, instead of only when a run settles, so a long first run is no longer reported as unmeasured ([#251]).
- The immutability guard names the released section that actually changed, instead of always the oldest one ([#251]).
- The version gate skips the app's build output, so a machine that has run `npm run install-app` can cut a release ([#251]).


## [0.11.0] — 2026-11-10

A window you open from the dock, and navigation that says which job each control has.

The desktop shell arrives as a **launcher**: it starts the package you installed with npm and shows that
package's UI, so there is still one artifact, one version and one place that decides what runs
([ADR-0013](docs/decisions/0013-application-shell.md)). It brings a dock icon, an application menu, and
`⌘Q` that asks before stopping your sessions — and it keeps them running when you quit.

The interface then lost its nine-control topbar. Navigation moved to the two window edges: the left bar
chooses a page (Sessions, History, Settings) and the right bar offers views of the **open context**
(Session, Files, Trace), appearing only where that context exists. A page owns its own furniture, so
History no longer shows a list of live sessions or a panel about one.

**One protocol change: `PROTOCOL_VERSION` 8 → 9.** One new control (`install`) and one new event
(`installFacts`), because a returning window asks for this installation's facts instead of walking the
whole session store. A 0.10.0 UI works against this orchestrator and simply re-checks silently.

Seventy-seven changes across twelve issues, in four groups below. One thing is a **limit rather than a
feature**, and it is stated rather than hidden: there is no downloadable `.app`. Both routes that once
avoided notarization are gone — Homebrew closed the last one on 2026-09-01 — so the desktop shell is for
people who have the checkout, and everyone else gets the same dock icon by adding the web app to their
dock.

### The desktop shell

- A launcher that starts the installed package and shows its UI, carrying no product code of its own ([#214]).
- It resolves `node`, `pi` and `safehouse` through your login shell, so a Finder launch sees what a terminal sees, and refuses with a named reason when one is missing ([#214], [#218]).
- A `pi` that is a shell alias resolves to the real binary, and the app says the alias was skipped ([#218]).
- The orchestrator is always started on an ephemeral port, with `HOME` and the process basics forwarded, so a leftover process cannot stop a new window and a session can run at all ([#214]).
- The window can display only the loopback document it was opened for: navigation, redirects, `<webview>`, new windows, and every web permission are refused ([#215]).
- Its window options and assembled bundle are audited before it opens, so a weakened `contextIsolation`, `sandbox` or `nodeIntegration` fails loudly ([#215]).
- A child that exits before reporting a URL shows what it printed, and `Try again` re-runs the launch instead of reloading a dead page ([#215]).
- Diagnostics go to `~/Library/Logs/Pi Central/main.log`, and the menu reveals it, so a Finder launch is diagnosable without a terminal ([#218]).

### Sessions that outlive the window

- Closing the window hides it; the dock icon reopens it with the orchestrator still running ([#216]).
- `⌘Q` asks first when sessions are live, offering to leave them running detached, and the next launch adopts a still-running orchestrator rather than starting a second over the same files ([#216]).
- An orchestrator is adopted only when its PID's start time and its port agree, so a stale record or a recycled PID starts a fresh one ([#216]).
- A probe that is not allowed to read a process's start time is no longer read as "the process is gone" ([#216]).
- Quitting no longer stops every session as a side effect, and the orchestrator survives its output pipe closing ([#216]).
- `npm run verify:lifecycle` checks the quit-and-reattach sequence against a real orchestrator ([#216]).

### Updates, and the app that applies them

- The app can apply a Pi Central update itself — stop, install, verify the version, respawn, reload — from a menu action only; checking installs nothing ([#217]).
- An install that lands a different version fails instead of reporting success, and a child that cannot be stopped abandons the update rather than replacing files it is executing ([#217]).
- The update journal recovers from a crash mid-update, and a failed install respawns the previous version with npm's own output in a copyable panel ([#217]).
- An update is refused, naming the right command, when Pi Central is managed by Homebrew, a version manager, a linked working copy, or an unwritable prefix — and the `npm` used is the one beside the Node it launches ([#217]).
- `npm run install-app` builds `~/Applications/Pi Central.app`, ad-hoc or self-signed, on a machine with no Developer ID, and refuses a `.dmg`, notarization, publishing or an auto-updater ([#218]).
- A self-signed identity is used when one exists, so macOS privacy grants survive a rebuild ([#218]).
- The build refuses a bundle that carries product code, and refuses to overwrite a bundle it did not create — it can no longer delete a Safari web app that shares the path ([#218]).
- An install stages and renames, so a failed copy leaves the previous installation intact ([#218]).
- `npm run app` is a separate app with its own state, so a development run cannot adopt or delete the installed one's record ([#218]).
- The app carries Pi Central's own icon in the dock, ⌘-Tab, the About panel, Finder and Launchpad, built from the brand mark; a build without one is refused ([#239]).
- The app logs which package it serves, and says when a checkout is running against a different installed one ([#244]).

### Navigation, and the page that owns it

- Navigation moved to two vertical bars on the window's edges: app pages on the left, the open context's views on the right ([#241]).
- The topbar keeps only the mark, the fleet counts and the connection, instead of nine unrelated controls ([#241]).
- A page owns its furniture: the session rail and the session panel appear on the Sessions page, not beside History ([#241]).
- The panel's show/hide control is a glyph above a rule in the context bar, instead of a word in the topbar, and the product name is no longer drawn beside the mark ([#241]).
- The History page is centred on the reading measure ([#241]).
- Roster rows are rounded on their trailing corners, their context gauge is one length with the `ctx` label in a column, and a warning no longer outranks the session's name ([#241]).
- The fleet counters are separated in the text, so `9 sessions3 scratch` reads `9 sessions · 3 scratch` ([#241]).
- A window that returns to view asks whether it is stale, so a stale page reloads instead of being quit and reopened — and unsent text or attachments hold that reload back ([#213]).
- `install` states this installation's facts on its own, so the re-check costs one file read; a window whose orchestrator predates it re-checks silently ([#220]).

### Documentation

- `docs/APP-SHELL.md` states the certificate steps, the Gatekeeper position and how to uninstall ([#218]).
- The docs no longer offer a Homebrew cask as a way to run an un-notarized app; Homebrew closed that route on 2026-09-01 ([#246]).
- ADR-0013 states the shell as a launcher rather than a second artifact, replacing the "no Electron" line in `docs/STACK.md` ([#212]).


[#212]: https://github.com/sven1103-agent/pi-central/issues/212
[#213]: https://github.com/sven1103-agent/pi-central/issues/213
[#214]: https://github.com/sven1103-agent/pi-central/issues/214
[#215]: https://github.com/sven1103-agent/pi-central/issues/215
[#216]: https://github.com/sven1103-agent/pi-central/issues/216
[#217]: https://github.com/sven1103-agent/pi-central/issues/217
[#218]: https://github.com/sven1103-agent/pi-central/issues/218
[#220]: https://github.com/sven1103-agent/pi-central/issues/220
[#239]: https://github.com/sven1103-agent/pi-central/issues/239
[#241]: https://github.com/sven1103-agent/pi-central/issues/241
[#244]: https://github.com/sven1103-agent/pi-central/issues/244
[#246]: https://github.com/sven1103-agent/pi-central/issues/246

<!-- Empty at tag time: `scripts/check-version.mjs --release` refuses to release while this holds entries, so a release cannot silently ship undocumented changes. An HTML comment is exempt from that check, which is why this note is here rather than a paragraph. -->

## [0.10.0] — 2026-11-06

The directory picker becomes something you navigate, and the rail stops putting back what you removed.
Both halves started as a report from use: *"Opening a session in a target directory is hard"* (and then,
of the first fix, *"still very small"*), and a forgotten row that kept returning. The second is why the
release notes name a state — `failed` — that looks like a detail and was the whole bug.

**One protocol change: `PROTOCOL_VERSION` 7 → 8.** The directory chooser is one new control
(`listPlaces`) and three new events (`places`, `placeListing`, `placeError`). A 0.9.0 UI against this
orchestrator keeps working and simply does not offer the chooser; a UI that offers it against an older
orchestrator would answer `bad control: unknown kind 'listPlaces'`, so the pane is withheld instead.

### Added

- CI inventories the shipped release tree, scans it with Grype, and publishes a report, SARIF and a README badge ([#206]).
- On `main` the scan fails on fixable findings at or above High, and never on findings with no fix ([#206]).
- The badge is published from a job that can write to the repository, so the first run on `main` no longer fails with a 403 ([#206]).
- The directory sheet is a two-pane file dialog: one rail of used-before directories and places, a filterable listing beside it, and the full dialog height available to the listing ([#76]).
- A folder row carries an icon, its name, when it changed, and a chevron saying it descends ([#76]).
- The listing is sorted by clicking a Name or Modified column header, and clicking it again reverses the order ([#76]).
- A folder's age is written out — `4 min`, `2 d`, `9 Jul` — instead of an abbreviation that could be minutes or months ([#76]).
- The listing can be filtered and shows or hides dotfolders ([#76]).
- The picker opens on your home folder by default, and on the directory you last started a session in ([#76]).
- A used-before directory is a row in the rail with its session count, so a destination reads differently from a place ([#76]).
- A typed path completes against directories inside the folder being typed and against recent ones ([#76]).
- A typed `~` path is expanded at submit, and the expanded path is shown before anything starts ([#76]).
- A place that is not on this machine is named, rather than hidden ([#76]).
- The dialog has one Open button, at the bottom right, and it commits the folder selected above ([#76]).
- The path that will be opened is stated above the button, so the typed field and the browser never disagree ([#76]).
- The path field no longer takes focus when the sheet opens, so browsing is obviously the first gesture ([#76]).

### Fixed

- The picker reopened in a folder that was only ever browsed, and remembered it on every click ([#76]).
- A path hint rendered as `git~/` instead of `~/git`, an artefact of a right-to-left truncation trick ([#76]).
- The sheet's list of used directories is capped and scrolls, so the browser is not squeezed to a few visible rows ([#76]).
- The sheet fits a short window: its buttons are reachable instead of falling below the viewport ([#76]).
- The trail's root reads as a label rather than as a button that does nothing ([#76]).
- A session removed from the rail stays removed, through later events and through a reload ([#204]).
- A removed failed session is not re-added by the next event, and a removed row is not drawn back by the rail's own join ([#204]).

[#76]: https://github.com/sven1103-agent/pi-central/issues/76
[#204]: https://github.com/sven1103-agent/pi-central/issues/204
[#206]: https://github.com/sven1103-agent/pi-central/issues/206

## [0.9.0] — 2026-11-05

The rail becomes the place the fleet is run from, and History becomes a place you can work in. Everything here
started as something reported from use: a stopped session could not be resumed, a deleted session stayed on the
rail, and a directory that was merely unreadable was reported as gone.

**One protocol change: `PROTOCOL_VERSION` 5 → 7.** Deleting a transcript is the only irreversible action in the
program, so it is a control of its own (`deleteSession`, identified by path) and a `deleted` event of its own —
the roster is `localStorage` and cannot infer a removal from "here is the store now". Both are new KINDS, which
is why the wire version moved; a 0.8.0 UI still works against a 0.9.0 orchestrator, and the controls it cannot
offer are withheld rather than appearing to work.

### Added

- The directory sheet lists directories used before, one click each, derived from session history ([#149]).
- A project session offers "New session here", which starts an empty session in the same directory ([#149]).
- The sheet's recent list says "unreadable" rather than "missing" when a directory exists but cannot be read ([#196]).
- An unnamed session is labelled by its first prompt, so the rail shows the task instead of a handle ([#149]).
- A stopped session can be deleted from the rail and from History, behind a confirmation that names its directory ([#150]).
- History puts search, sort and a bulk delete in one action bar; the delete is disabled until rows are selected ([#150]).
- A selection can be cleared in one step, and its count is shown in the action bar ([#150]).
- A running session can be stopped from its rail row, so a refused deletion names a session you can reach ([#150]).
- The deletion refusal names the session, its directory and its state instead of only a handle ([#150]).
- History pages 25 rows at a time and sorts by newest, oldest, size or name ([#150]).
- The History pager appears at the top of the list as well as the bottom, and the session count states how many exist ([#150]).
- Deleting removes the session's transcript and its subagent sidecar; a sidecar that cannot be removed is reported ([#150]).

### Changed

- Each rail section is ordered by most recent activity, so the row that just changed is at the top ([#68]).
- Every rail row draws the context-usage bar, so pressure is compared across sessions by eye ([#13]).

### Fixed

- Forgetting the session you are looking at returns to the empty-state placeholder, never to another session ([#89]).
- A selected stopped session renders as a styled record instead of centred, unstyled prose ([#89]).
- Deleting a transcript also forgets the session, so the rail row stays gone and the placeholder shows ([#89]).
- Resuming a session that was stopped before its first message starts it fresh, instead of reporting no such session ([#89]).
- A session's controls are 32px outlined icon buttons at the top right of the session header ([#89]).
- The Forget control draws a list with a minus, not an eye with a slash, so "take it off the rail" reads as itself ([#89]).
- The selected rail row is marked by a bar on its right edge, so its contents keep full contrast ([#89]).
- Clicking a History session that is already running focuses it, instead of leaving the view on another session ([#150]).
- A resumed session is focused when it arrives, and an unrelated new session can no longer claim that focus ([#150]).
- Selecting a stopped session shows it, with a Resume control, instead of a dead end ([#89]).
- Rows that were named after their directory — several sessions all reading `data-manager` — now show the prompt or a unique short id ([#89]).
- History says a directory is unreadable when it exists but cannot be read, instead of calling it gone ([#196]).
- Discovery and resume share one directory classification, so the History chip and the refusal dialog agree ([#196]).
- The context-pressure threshold is one shared constant instead of three separate `80`s ([#13]).
- Both context gauges are sized from one token, so widening one widens the other ([#13]).

[#13]: https://github.com/sven1103-agent/pi-central/issues/13
[#68]: https://github.com/sven1103-agent/pi-central/issues/68
[#89]: https://github.com/sven1103-agent/pi-central/issues/89
[#149]: https://github.com/sven1103-agent/pi-central/issues/149
[#150]: https://github.com/sven1103-agent/pi-central/issues/150
[#196]: https://github.com/sven1103-agent/pi-central/issues/196

## [0.8.0] — 2026-11-01

The release that makes updating stop costing you work. Two things every update used to break — the UI you were
looking at, and the sessions you had open — now survive it.

**No protocol change. `PROTOCOL_VERSION` stays at 5**, so a 0.7.0 UI and a 0.8.0 orchestrator still talk to each
other. That is a deliberate consequence of how the first fix is built: `InstallFacts.ui` is an *optional* field, and
the convention recorded on it is that an added optional field is not a wire change. The one bump-adjacent move is
`FileEntry.mtimeMs`, optional for the same reason.

The two defects were reported together and are independent. Neither was a caching bug, which is what both looked
like:

**The installed app never reloaded itself.** Clicking a dock icon *focuses* an installed window; it does not reload
it. So after `npm install` and a restart, the page still held the previous bundle, and the service-worker cache —
which `0.6.1` fixed and which is provably not the cause here — was blamed again. When the protocol had changed the
skew check fired correctly and advised "reload the UI", an action a standalone window has no affordance for.

**Sessions died with the process.** The supervisor held them in memory, so stopping to update emptied the rail. The
roster kept the *rows* (0.5.0), which is why the symptom was a list of stopped sessions rather than no list at all.

### Fixed

- An installed Pi Central reloads itself when its window is older than the served bundle ([#184]).
- `InstallFacts.ui` reports the fingerprinted entry chunk the orchestrator serves ([#184]).
- The stale-window comparison is silent when either side has nothing to report ([#184]).
- The reload is one-shot per target identity; a second verdict is a banner, not a loop ([#184]).
- A protocol skew takes the same path instead of a dismissible error strip ([#184]).
- Open sessions are reopened at the next start, in their recorded directories and modes ([#185]).
- `open-sessions.json` records each open session, written eagerly and removed only on an explicit stop ([#185]).
- Restore reuses the existing `resume` path, so a missing directory is refused and no cwd is retargeted
  (C2, ADR-0008) ([#185]).
- A session file that is gone is dropped from the list; a directory that is gone is kept ([#185]).
- Only the long-running server remembers sessions; the one-shot CLI opts out ([#185]).
- Sessions are keyed by canonical path, so one conversation cannot be listed twice (ADR-0004) ([#185]).
- A process that never started no longer makes shutdown wait forever ([#185]).
- Files created during a session appear in the tree and the `@` picker within five seconds ([#189]).
- Each listing carries entry mtimes, so a re-read that found nothing new does not re-render ([#189]).

[#184]: https://github.com/sven1103-agent/pi-central/issues/184
[#185]: https://github.com/sven1103-agent/pi-central/issues/185
[#189]: https://github.com/sven1103-agent/pi-central/issues/189

## [0.7.0] — 2026-11-01

Images, where the conversation puts them. A picture a tool read, a screenshot you paste, and a file your own prompt
names by path now all appear in the transcript — each in the place that matches what it is.

**One protocol change: `PROTOCOL_VERSION` 4 → 5.** Nothing new crosses the wire for *rendering* — the bytes were already
arriving in the `transcript` frame every client parses on connect, so drawing them costs a DOM node and a decode rather
than a transfer. What is new is sending: `Control.prompt` now carries optional `images`, and `ModelOption` carries
`input` so the composer only offers a paste where the model accepts one.

Pi Central ships as **one package with one version**, so a UI and an orchestrator cannot normally disagree — `npm install
pi-central@0.7.0` gives you both at 5, and upgrading is a single act. The handshake matters only in the development
layout, where an orchestrator from one checkout can serve a UI built from another; that pair refuses to connect rather
than letting a paste disappear silently.

The measured premise, from this machine's own session store: **447 image-bearing messages across 885 sessions, and
every single one is a tool result** — a `read` of a PNG. None was a paste. So the placement that had to work first was
the tool detail, not the composer; a UI that handled only pasted images would have looked correct and shown nothing.
Separately, **181 of 5 912 user prompts name an image file by path** (`@img_6.png shows…`), which rendered as literal
text until now.

### Added

- A stopped session can be deleted from the rail and from History, behind a confirmation that names its directory ([#150]).
- Deleting removes the session's transcript and its subagent sidecar; a sidecar that cannot be removed is reported ([#150]).


- **Images are shown in the transcript, where they belong in the conversation.** A tool that reads a
  picture (`read` on a PNG) now shows it above its output in the tool detail, and an image in a message
  is drawn inside the turn it belongs to. Before this the blocks were dropped on purpose, which was right
  while nothing could draw one and wrong once a screenshot could reach a session: an image-only message
  planned **no entry at all**, so the turn disappeared. Measured across 885 sessions on this machine, 447
  messages carry an image and **all of them are tool results** — so the tool path, not the composer, is
  the one that had to work.
- No extra transfer: Pi's `get_messages` already carries the base64 in the `transcript` frame every
  client parses on connect. What changed is that the block survives the parse.
- **Paste or drop an image into the composer, and send it with the prompt.** ⌘V on a pasted screenshot works with no
  permission prompt, on `127.0.0.1` (a secure context), and matches Pi's own `ctrl+v` binding so muscle memory carries
  over. Dropping a file on the composer works too, and it claims the drop before the browser navigates away and loses
  the draft. A screenshot with no words is a complete prompt — the image is the content — so `Enter` sends it without
  forcing filler text.
- **Images are downscaled in the browser before they leave it.** Downscaling is the only end that can do it: the
  orchestrator receives base64 and cannot re-encode without a decoder it should not grow. The target is Pi's own
  `inputLimits` default of 1568px on the longest edge, so nothing is lost that a model would have used — the difference
  is bytes, not information. A PNG stays PNG so transparency survives; everything else becomes JPEG.
- **Two limits, both stated before sending.** 3 MB per image decoded, and **6 MB encoded in total** for one prompt. The
  second exists because of a measurement: one image at the per-image cap encodes to 4.19 MB, comfortably inside the
  transport's 8 MB frame — and **four of them is 16.78 MB**, so `ws` closes the socket with 1009 and the client gets no
  reply at all. The composer would have emptied itself into a dead connection with no message. A limit on each part does
  not bound the whole.
- **The paste affordance only appears where the choice is real.** `ModelOption` now carries Pi's `input` list, so a model
  that reports `["text"]` does not offer an attachment the provider would reject. An ABSENT list means unknown rather
  than text-only — Pi omitting the field is not a claim — because `unknown → allowed` costs one provider error while
  `unknown → hidden` is a feature that silently does not exist.

- **An `@` in the composer completes file paths, including into subdirectories.** Typing `@` opens a picker of the session's
  files; choosing a directory keeps it open one level down, so `@assets/shot.png` is three keystrokes and two arrows rather
  than a path typed from memory. Accepting a file inserts it followed by a space; `Esc` dismisses the picker for that one
  mention without touching the draft. The listing is the SAME cache the file tree uses, so a directory already expanded in
  the panel costs one lookup rather than a second request.
- **The `@` picker floats above the composer instead of pushing it.** The first version rendered it in the composer's flex
  column, so opening it grew the composer by ~216px: the transcript shrank, everything below the field moved down, and —
  because it sat between the field and the chrome row — the `Enter to send` hint and the auto-follow toggle were pushed
  past the bottom edge of the window. A review named both as blockers. It now uses the same
  `position: absolute; bottom: calc(100% + 8px)` anchor the queue sheet already used, which is the convention that was
  already here. The trade is stated in the code: a floating panel covers the last few lines above it rather than shrinking
  the transcript, and that is better because `scrollTop` does not move — closing it returns the reader to exactly where
  they were.
- **The list scrolls itself to keep the selected row visible.** It is capped at six rows, and nothing tied the selection to
  the scroll — so arrowing past the sixth row moved the highlight to a row outside the box. The picker looked frozen while
  Down kept being pressed, and "what will Enter accept?" had no visible answer. The offset is computed in `mentions.ts` and
  assigned to the list's own `scrollTop`, deliberately NOT via `scrollIntoView`: that scrolls every scrollable ancestor,
  which here is the transcript, so a keystroke in a helper would jump the whole reading area. The row's position is
  measured in the LIST's coordinate space rather than taken from `offsetTop`, which is relative to the nearest positioned
  ancestor — the absolute panel, including its header. That offset cancelled going down and did not going up, which is why
  the first attempt appeared to work in one direction only.
- The `n images sent` note under the composer is gone. The chips vanishing already says the attachments left, and the message
  appears in the transcript with its images one line below — three confirmations for one fact, in permanent screen space. A
  REFUSAL still uses that strip, because a refusal is the one outcome the reader cannot see anywhere else.
- **A prompt sent while idle carried its images into the wrong argument.** The transport built the supervisor call with a
  positional spread — `...(behavior ? [behavior] : []), ...(images.length ? [images] : [])` — which is only correct when
  every earlier optional argument is present. On an idle session (the normal case) `behavior` is absent, so the images array
  shifted left into the `behavior` parameter, nothing reached Pi's `images`, and an empty message was sent: the transcript
  showed an empty Assistant box and the prompt looked like it had not been sent at all. The UI reported success because the
  frame did leave. Found by using it, not by CI — the test fake had been recording a shape that kept the broken call
  plausible, and now records real argument positions.
- The picker is capped at six rows with an internal scroll (eight made it taller than the field it belongs to), carries a
  border and shadow so it reads as a panel rather than the field growing a grey tail, and its header names the directory
  (`in docs`) instead of showing a bare `.`.
- `node_modules/`, `.git/` and `.svn/` are never offered. `.github/` and `.idea/` deliberately still are: the test for
  inclusion is "would a person ever type `@` and mean this", and a blanket hide-dotfiles rule would take the useful ones.
- **Directories are offered before images, which reverses the obvious order.** Measured against this repository's own root: a
  bare `@` offered eight images and not one directory, because the root holds dozens of `img_*.png` screenshots and the cap
  is eight — so `assets/` was unreachable in exactly the case the picker exists for. Images are the reason to FINISH a path,
  not the reason to start one.

### Changed
- A message whose only content is an image now produces a turn. Its blob URL is identified by
  `(session, message, block)` rather than by the planned entry, because the transcript re-plans on every
  streaming record — a URL rebuilt per render would be revoked and recreated dozens of times a second for
  an image that is not changing.
- **An image a message NAMES by path is previewed in that message.** 181 of the 5 912 user messages in this machine's
  store point at a screenshot — `@img_6.png shows the latest screenshot…` — and until now that rendered as literal text
  while the picture appeared only if the agent happened to `read` it later, inside a collapsed activity group. The
  reference and the referent were in different places with a disclosure between them. Detection is conservative (four
  extensions, relative paths only, no URLs, no `..`, at most three per message) and the bytes come from the
  orchestrator's existing confined `readFile`, so no new trust surface was added. A referenced image is capped at 12vh
  and expands on click: it is an annotation of a sentence, not content, and at turn size one `@` mention of a 4000px
  screenshot would push the next two turns off the screen.
- **A turn's images are budgeted, not just capped.** The first image of a message gets 40vh and every one after it 18vh,
  which turns five pasted screenshots from 2.2 screens into about 1.1. The flat 40vh per image was wrong in a way only
  arithmetic shows.
- `Turn` in the transcript is memoized by an explicit comparison. Its props included a freshly allocated
  entry object, so `memo` had never once short-circuited; that was invisible for headings and text, and
  is not invisible for images.
- An image type outside PNG/JPEG/GIF/WebP, or a payload with no data, is **stated** rather than omitted.
  "This view cannot draw a TIFF" and "this message held no picture" are different facts, and the transcript
  does not report the second while meaning the first.

### Fixed
- **A turn was left half-visible when an image arrived, until the agent started working.** Following ran in a
  per-render effect, and a render is not when an image gets its height: React writes the DOM, the browser lays out an
  `<img>` that is still decoding — zero height — and the follow scrolled to an end that was about to move down by 12vh.
  Nothing ran again until the first streaming delta, which is why the pane jumped to the bottom only once the assistant
  replied. A `ResizeObserver` on the transcript lane now follows any height that arrives after paint, which covers the
  same class for lazy images, expanding disclosures and asynchronously highlighted code.

### Protocol 4 → 5
- **`Control.prompt` carries optional `images`, and `ModelOption` carries `input`.** Both are ADDED FIELDS rather than new
  wire kinds, which means `packages/protocol/test/wire-surface.test.ts` does **not** fail for either — that test
  fingerprints kinds, not bodies. The bump is therefore not optional: a v5 UI against a v4 orchestrator would offer the
  paste affordance and every paste would arrive as a prompt with no image, with the model answering "I don't see any
  image" and no error anywhere.
- The wire spelling is `{ mediaType, data }` rather than Pi's `{ type, data, mimeType }`, because `type` is the
  discriminant of every record on this wire and reusing it inside a payload makes a log ambiguous. The supervisor maps
  one to the other at the single point where a control becomes Pi's stdin.

### Tooling
- `scripts/render-session-html.mjs` renders a real session's transcript to one self-contained HTML file, for review
  without an orchestrator, a browser automation harness, or a sandbox escape. It exists because the agent that wrote
  the image support could not run the product (C1 stops an orchestrator inside a sandbox, and a headless browser hits
  the same wall), which left the change with passing tests and nobody having seen it. `node
  scripts/render-session-html.mjs` picks the newest session containing an image; `--out` chooses the file.

## [0.6.1] — 2026-11-01

A PWA fix. If you installed Pi Central to the dock before this version, **it will need one clean start** to pick it
up — see below.

### Fixed

- **An installed Pi Central kept loading the old version after an upgrade.** The service worker cached every
  same-origin request that was not the app document, including `manifest.webmanifest` and the icons — all of which the
  server deliberately serves `no-cache` because they are not fingerprinted. It now caches only `/assets/`, the one kind
  of path whose name changes with its content, as an allow-list rather than a deny-list.
- The worker's cache is renamed, so an existing installation drops the stale entries on the next launch instead of
  carrying them forward. Editing the worker alone could not do this: the cleanup only removes caches whose name has
  changed.

**If your dock app still shows an old version after upgrading**, unregister the worker once from its devtools console
and reload:

```js
const regs = await navigator.serviceWorker.getRegistrations();
await Promise.all(regs.map((r) => r.unregister()));
const keys = await caches.keys();
await Promise.all(keys.filter((k) => k.startsWith("pi-central-")).map((k) => caches.delete(k)));
location.reload();
```

Quit and relaunch the dock app afterwards. This is needed only once, and only for installations created before 0.6.1 —
a cache written by the old worker cannot be repaired from the server side, because the old worker is what answers the
request for the new one.

## [0.6.0] — 2026-11-01

A workspace rework, driven by a series of screenshot reviews. The structure was right; the proportions and
the repeated chrome were not.

**No protocol change**, so a UI and an orchestrator from 0.5.0 still work together — but the workspace is
substantially different, and the notes below are worth reading even if you only ever use one session.

### Changed

- **One workspace header.** Session identity, a context meter (amber past 80%), cost, and the model pickers —
  where there were three full-width strips and a `Usage` disclosure that broke the row it lived in.
- **A session header that belongs to the transcript.** It docks beside the prose on a wide window and becomes
  a compact row when the container is narrow. A container query, not a viewport one: an open panel leaves a
  wide window holding a narrow transcript.
- **The transcript is centred, as one lane**, at a default measure of 80ch. Centring was tried before and
  reverted for five defects; the cause was centring each CHILD, so a tool marker and a paragraph landed on
  different centres. The lane is now one box that everything fills.
- **The composer is the transcript's foot**, sharing that lane and its left edge, with no band of its own.
  `auto-follow` is a switch in its chrome row, Enter sends, and the field is a fixed three lines that scrolls
  rather than growing into the conversation. The Steer/Follow-up strip is gone: the destination is the key
  (`Enter` steers, `Alt+Enter` queues for after the run).
- **Queued prompts are a bounded rail plus a sheet.** The rail shows at most one row per kind, so the dock's
  height no longer depends on the count; the sheet (`Alt+Q`) has the room. Steering and follow-up are told
  apart three ways — a `now`/`then` gutter, order with a ruled divider, and a solid vs dashed edge — because
  colour is never the only carrier.
- **A run of internal work is one activity group.** Thinking and tool calls between two spans of prose collapse
  into one disclosure with a ledger inside, instead of a bar per step under a repeated `Assistant` heading.
- **The trace is a panel tab**, not a strip between the transcript and the composer. Rows carry an index and an
  identifier that survives truncation; the detail pane has a fixed height the reader can drag, so traversing
  calls no longer resizes it; and the list is ordered by a control rather than by position.
- **The rail ranks instead of listing facts.** Selection is distinguishable from hover, New session is no
  longer the brightest surface in the window, and rows carry only what changes a decision.
- The README leads with what it does and who it is for, states its requirements, and puts Quick start above
  the explanation. The architecture diagram is now an SVG that follows the reader's theme and shows the
  sandboxes as separate frames; the nine principles moved to [docs/PRINCIPLES.md](docs/PRINCIPLES.md).

### Fixed

- The model picker no longer shows a standing note about when a change applies — it was true and unhelpful, and
  it sat in the header permanently for any streaming session.
- Choosing a model the first time shows the whole list instead of one placeholder entry. A native `<select>`
  builds its popup at mousedown and never re-renders it, so fetching then produced an empty list and the
  catalogue landed in the closed control; the picker now asks first and opens once there is something to show.
- A window narrower than the rail's breakpoint had no way to reach the session list at all. The workspace track
  could not shrink below its content, so the transcript was pushed off-screen and the narrow rules never
  applied; the rail is a drawer now, and the track is `minmax(0, 1fr)`.
- `Jump to latest` was drawn above the band reserved for it, so it floated over the last paragraph and the text
  wrapped around it.
- The composer's selected segment used `var(--accent-ink)`, a token nothing declared — about 2.4:1. Anything
  that sets a colour to an undefined token is now a test failure.
- A partially known queue discarded its known messages: the flag was all-or-nothing, so one message out of
  three rendered nothing.

## [0.5.0] — 2026-10-31

Increment 4, and the first release with a session roster that survives a restart.

**One protocol change.** `PROTOCOL_VERSION` 3 → 4. A UI and an orchestrator on different versions now refuse
cleanly instead of misbehaving, so **reload the page after upgrading** — an older UI will not offer actions the
newer orchestrator has, and vice versa.

### Added

- Retry a failed session from the rail ([#11]).
- The session roster survives a restart, an update, or a crash, and a stopped session resumes when you send to it ([#89]).
- Rename a session by double-clicking its name in the header ([#78], [#79]).
- Every install carries a provenance attestation, and the README says how to check it ([#157], [#158]).
- `npm audit signatures` in the install path, and `npx` marked as the unverifiable route ([#157], [#158]).

### Changed

- Tool output is inline in the transcript, with one bar per call ([#131]).
- A long transcript no longer slows switching or streaming; revisiting a session is instant ([#151]).

### Fixed

- The session you start or resume becomes the active one ([#144]).
- Thinking blocks say when they are still thinking, and show a one-line gist ([#143], [#146]).
- A tool call reads louder than the reasoning about it ([#144]).
- Settings: two panes, a preview that shows the setting, and a reset to defaults ([#142]).
- Following survives a session switch, and a restore only applies when you had scrolled away ([#141]).
- Resume works beyond the newest 500 sessions ([#153]).
- Session names follow one rule, so a restart does not rename them ([#89]).
- History shows a rename immediately, including for sessions over 256 KB ([#164]).
- The active provider is shown beside the model, not hidden in the dropdown ([#163]).

## [0.4.1] — 2026-10-29

A hotfix for one behaviour: **returning to a session you were following left you at the top of the
transcript.** Three mechanisms had to be corrected, and they were found in sequence rather than at once:

1. `decideOnSessionChange` restored a stale offset *and* the follow flag, so the offset won.
2. The scroll listener wrote the session's position on **mount**, when the pane has content but no position
   yet — overwriting the real offset with `scrollTop: 0`.
3. That same mount measurement set `pinnedRef = false`, overriding the decision to follow **before the follow
   effect ran**. This is the one the reporter confirmed fixes it.

The first two are defensible on their own mechanism and may be defence-in-depth rather than load-bearing;
the third is the one with a confirmed effect. Saying so is more useful than claiming all three were
necessary.

## [0.4.0] — 2026-10-29

Developer-loop fixes and the last of Increment 2.

### Fixed

- `~/.ssh` is denied wholesale, not by key name ([#46], [#47]).
- Images display: `img-src 'self'` does not cover `blob:` ([#111]), and `<img>` was rendered before it had a source ([#108]).
- The CSP comment claiming a blob URL counts as `'self'` was false, and is gone ([#111]).
- The dev loop can say which build is running ([#114]).
- The transcript and composer are held to one line without centring it ([#92], [#132], [#133]).
- A binary file refusal names the file's size ([#9]).
- The README said the package was not published; it has been on npm since 0.2.0 ([#127]).

### Changed

- A one-time warning when a session points at Pi Central's own installation ([#25]).
- The dev proxy no longer prints a stack trace for a normal disconnect ([#114]).

## [0.3.0] — 2026-10-27

Increment 2, mostly the transcript after being used in anger.

### Added

- Tool output opens inline in the transcript, with one bar per call ([#131], [#136], [#137], [#139]).
- The transcript can be told never to scroll itself, and following survives a session switch ([#86], [#141]).
- Reading position is kept per session, and sending a prompt re-arms following ([#86], [#141]).
- Your own prompts are distinguishable from the agent's prose at a glance ([#88]).
- The right panel is collapsed by default, and the panel width is yours ([#75]).

### Changed

- A colour-and-legibility sweep from looking at a screenshot ([#74]).
- The trace's nested scroll regions are marked as such ([#73]).

### Fixed

- The model picker painted over the `Thinking` label ([#96]).
- The `auto-follow` / `markers` toggles were unreadable in their inactive state ([#98], [#100]).
- The copy-path button said "Copy copy path changelog.md" ([#72]).
- The file viewer no longer forces long lines into a horizontal scrollbar ([#73]).
- A release design note claimed a registry guarantee that does not exist ([#66]).

### Removed

- The centred transcript measure from [#92], reverted after five downstream defects ([#132], [#133]).

## [0.2.0] — 2026-10-26

The first release you could install, and a product identity.

### Added

- Pi Central is a package, not only a checkout ([#52], ADR-0011).
- A release workflow with one version source, a tag, a GitHub Release and a provenance-attested publish ([#53]).
- Releases are staged, and a maintainer approves them ([#65]).
- A Settings surface: which build is running, and where it keeps things ([#58]).
- A read-only file tree confined to the session's working directory ([#8], ADR-0007).
- The transcript's text size and line length are the reader's to set ([#134]).
- A favicon, a topbar mark and a README banner ([#115]); the app installs to the dock as a standalone window ([#119]).
- A screenshot of the real dashboard in the README, with alt text describing what it shows ([#7]).
- Safari's Add to Dock uses the logo, not a screenshot — it ignores manifest icons ([#124]).
- Images open in the file browser: PNG, JPEG, GIF, WebP and SVG ([#106]).
- The orchestrator serves the built UI, so one process and one URL.
- The model picker ([#1]) and the thinking-level picker ([#2]), the latter constrained by the model.
- `steer`, follow-up, and Esc that returns what it cleared ([#3]).
- Fenced code is syntax-highlighted, lazily ([#4]).
- Compaction and retry banners ([#5]).
- A resume flow for a historical session, in its own recorded directory.

### Changed

- The right pane became a panel with modes and a resizable edge.
- The rail orders by attention, and history lives in its own pane.
- The first publish is a manual bootstrap, and it is guarded ([#61]).

### Fixed

- Clicking a session in the rail did nothing ([#40]).
- The model picker truncated from the end, losing the identifying part of the name ([#42]).
- The quarantine legend described a hatch that no longer existed ([#43]).
- Agent commits were never signed ([#27]).
- The protocol version was not bumped when the wire changed ([#8], follow-up).

### Security

- The agent credential store is checked for usability at session start ([#28]).
- Sessions are sandboxed through a composed Safehouse profile, and the boundary is tested ([#46]).
- The Content-Security-Policy is sent as an HTTP header as well as a `<meta>` tag.
- The static handler refuses any request target resolving outside the served root, and allows `GET`/`HEAD`
  only, with `X-Content-Type-Options: nosniff` on every response.

## [0.1.0] — first iteration

The spike that answered whether this was worth building.

- A session orchestrator: discovery by parsing Pi's session files directly, and per-session Safehouse profiles.
- Agent credential identity: agents act as themselves, with an agent-owned keychain and git config (ADR-0010).
- A WebSocket transport over loopback, refusing to start inside a sandbox (C1).
- A UI: an attention-ordered session rail, live transcript reconstruction, and an approval dock.
- An untrusted-rendering pipeline: `markdown-it({ html: false })` → DOMPurify → React (ADR-0006).
- Documentation as a first-class artifact: constraints C1–C15, ADRs, and protocol notes.

### Fixed

- Denying `~/.pi/agent/auth.json` made every sandboxed session exit `1`, because Pi opens it at startup.
- The keychain grant derived from the agent tree rather than from the provider configuration.
- A resumed session rendered an empty transcript.
- One tool call produced two trace rows, colliding as React keys.
- A cached transcript was replayed on reconnect, overwriting a correct one with a stale copy.
- Tool calls were appended after the conversation instead of interleaved.
- A page size was shown as a session total, a process handle as Pi's session id, and a permission error as a
  missing directory.

### Known limitations

- No file navigation; `steer`, follow-up and Esc-clears-and-returns were added above.
- No syntax highlighting and no compaction or retry banners.
- macOS only — Safehouse has no Linux backend (C10).
- No screenshot of the running UI, because the author's environment cannot launch one (C1).

[#1]: https://github.com/sven1103-agent/pi-central/issues/1
[#2]: https://github.com/sven1103-agent/pi-central/issues/2
[#3]: https://github.com/sven1103-agent/pi-central/issues/3
[#4]: https://github.com/sven1103-agent/pi-central/issues/4
[#5]: https://github.com/sven1103-agent/pi-central/issues/5
[#7]: https://github.com/sven1103-agent/pi-central/issues/7
[#8]: https://github.com/sven1103-agent/pi-central/issues/8
[#9]: https://github.com/sven1103-agent/pi-central/issues/9
[#11]: https://github.com/sven1103-agent/pi-central/issues/11
[#25]: https://github.com/sven1103-agent/pi-central/issues/25
[#27]: https://github.com/sven1103-agent/pi-central/issues/27
[#28]: https://github.com/sven1103-agent/pi-central/issues/28
[#40]: https://github.com/sven1103-agent/pi-central/issues/40
[#42]: https://github.com/sven1103-agent/pi-central/issues/42
[#43]: https://github.com/sven1103-agent/pi-central/issues/43
[#46]: https://github.com/sven1103-agent/pi-central/issues/46
[#47]: https://github.com/sven1103-agent/pi-central/pull/47
[#52]: https://github.com/sven1103-agent/pi-central/issues/52
[#53]: https://github.com/sven1103-agent/pi-central/issues/53
[#58]: https://github.com/sven1103-agent/pi-central/issues/58
[#61]: https://github.com/sven1103-agent/pi-central/issues/61
[#65]: https://github.com/sven1103-agent/pi-central/issues/65
[#66]: https://github.com/sven1103-agent/pi-central/issues/66
[#72]: https://github.com/sven1103-agent/pi-central/issues/72
[#73]: https://github.com/sven1103-agent/pi-central/issues/73
[#74]: https://github.com/sven1103-agent/pi-central/issues/74
[#75]: https://github.com/sven1103-agent/pi-central/issues/75
[#78]: https://github.com/sven1103-agent/pi-central/issues/78
[#79]: https://github.com/sven1103-agent/pi-central/issues/79
[#86]: https://github.com/sven1103-agent/pi-central/issues/86
[#88]: https://github.com/sven1103-agent/pi-central/issues/88
[#89]: https://github.com/sven1103-agent/pi-central/issues/89
[#92]: https://github.com/sven1103-agent/pi-central/issues/92
[#96]: https://github.com/sven1103-agent/pi-central/issues/96
[#98]: https://github.com/sven1103-agent/pi-central/issues/98
[#100]: https://github.com/sven1103-agent/pi-central/issues/100
[#106]: https://github.com/sven1103-agent/pi-central/issues/106
[#108]: https://github.com/sven1103-agent/pi-central/issues/108
[#111]: https://github.com/sven1103-agent/pi-central/issues/111
[#114]: https://github.com/sven1103-agent/pi-central/issues/114
[#115]: https://github.com/sven1103-agent/pi-central/issues/115
[#119]: https://github.com/sven1103-agent/pi-central/issues/119
[#124]: https://github.com/sven1103-agent/pi-central/issues/124
[#127]: https://github.com/sven1103-agent/pi-central/pull/127
[#131]: https://github.com/sven1103-agent/pi-central/issues/131
[#132]: https://github.com/sven1103-agent/pi-central/issues/132
[#133]: https://github.com/sven1103-agent/pi-central/pull/133
[#134]: https://github.com/sven1103-agent/pi-central/issues/134
[#136]: https://github.com/sven1103-agent/pi-central/issues/136
[#137]: https://github.com/sven1103-agent/pi-central/pull/137
[#139]: https://github.com/sven1103-agent/pi-central/pull/139
[#141]: https://github.com/sven1103-agent/pi-central/pull/141
[#142]: https://github.com/sven1103-agent/pi-central/issues/142
[#143]: https://github.com/sven1103-agent/pi-central/pull/143
[#144]: https://github.com/sven1103-agent/pi-central/issues/144
[#146]: https://github.com/sven1103-agent/pi-central/pull/146
[#151]: https://github.com/sven1103-agent/pi-central/issues/151
[#153]: https://github.com/sven1103-agent/pi-central/pull/153
[#157]: https://github.com/sven1103-agent/pi-central/pull/157
[#158]: https://github.com/sven1103-agent/pi-central/pull/158
[#163]: https://github.com/sven1103-agent/pi-central/issues/163
[#164]: https://github.com/sven1103-agent/pi-central/issues/164
[#251]: https://github.com/sven1103-agent/pi-central/issues/251
[#253]: https://github.com/sven1103-agent/pi-central/issues/253
[#254]: https://github.com/sven1103-agent/pi-central/issues/254
[#255]: https://github.com/sven1103-agent/pi-central/issues/255
[#263]: https://github.com/sven1103-agent/pi-central/issues/263
[#265]: https://github.com/sven1103-agent/pi-central/issues/265
[#269]: https://github.com/sven1103-agent/pi-central/issues/269
[#276]: https://github.com/sven1103-agent/pi-central/issues/276
[#288]: https://github.com/sven1103-agent/pi-central/issues/288
[#293]: https://github.com/sven1103-agent/pi-central/pull/293
[#296]: https://github.com/sven1103-agent/pi-central/pull/296
[#274]: https://github.com/sven1103-agent/pi-central/issues/274
[#275]: https://github.com/sven1103-agent/pi-central/issues/275
[#281]: https://github.com/sven1103-agent/pi-central/issues/281
[#285]: https://github.com/sven1103-agent/pi-central/issues/285
[#279]: https://github.com/sven1103-agent/pi-central/issues/279
[#299]: https://github.com/sven1103-agent/pi-central/issues/299
[#303]: https://github.com/sven1103-agent/pi-central/issues/303
[#304]: https://github.com/sven1103-agent/pi-central/issues/304
[#305]: https://github.com/sven1103-agent/pi-central/issues/305
[#306]: https://github.com/sven1103-agent/pi-central/issues/306
[#308]: https://github.com/sven1103-agent/pi-central/issues/308
[#309]: https://github.com/sven1103-agent/pi-central/issues/309
[#310]: https://github.com/sven1103-agent/pi-central/issues/310
[#311]: https://github.com/sven1103-agent/pi-central/issues/311
[#312]: https://github.com/sven1103-agent/pi-central/issues/312
[#314]: https://github.com/sven1103-agent/pi-central/issues/314
[#316]: https://github.com/sven1103-agent/pi-central/issues/316
[#270]: https://github.com/sven1103-agent/pi-central/issues/270
[#326]: https://github.com/sven1103-agent/pi-central/issues/326
[#321]: https://github.com/sven1103-agent/pi-central/issues/321
[#322]: https://github.com/sven1103-agent/pi-central/issues/322
[#328]: https://github.com/sven1103-agent/pi-central/issues/328
[#335]: https://github.com/sven1103-agent/pi-central/issues/335
