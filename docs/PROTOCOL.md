# RPC surface Pi Central depends on

Reference for the Pi RPC API Pi Central consumes. The startup-burst observations were measured against Pi `1.4.0`; the completion mapping below is read from the pinned Pi `1.12.0` documentation and types. Where a claim names a version below, that is the version it was measured or documented against.
Canonical upstream references are Pi's own `rpc.md`, `rpc-commands.md`, `json.md`,
`message-types.md` and `rpc-extension-ui.md`, which ship inside the installed
`@earendil-works/pi-coding-agent` package under its `docs/` directory. They are named without
paths here on purpose: they are **not** files in this repository, and writing them as bare
`docs/...` invited exactly that misreading.

## Invocation

```
pi --mode rpc [--no-session | --session <path|id> | --continue | --session-id <id>]
              [--session-dir <dir>] [--name <name>]
              [--provider <p>] [--model <m>] [--thinking <level>]
              [--tools ...] [--approve|--no-approve]
```

- `@file` prompt arguments are **rejected** in RPC mode; prompts go through the `prompt`
  command.
- Project trust cannot prompt in RPC. Without `--approve`, `--no-approve`, a saved
  decision, or an extension handler, `defaultProjectTrust: "always"` loads project
  resources and `"ask"`/`"never"` skip them.

## Record families

| Direction | Record | Purpose |
|---|---|---|
| stdin | command | prompt, inspect state, configure, manage session |
| stdout | `response` | one command's outcome (`id` echoed) |
| stdout | session event | streaming run/message/tool/queue/compaction/retry activity |
| both | extension UI | dialogs and notifications |

### Startup emits a burst of non-blocking extension UI requests

**Measured by execution** against Pi `1.4.0`; the families are also documented in Pi `1.12.0`. Within the first
seconds of a session, Pi emits about nine `extension_ui_request` records — in one observed run: five `notify`, three
`setStatus`, one `setWidget`.

None is a dialog. Every one carries an `id` (so a naive "has an id → is a dialog" rule would
misfire).

**Both families were documented and closed for Pi `1.4.0` (and remain in Pi `1.12.0`)** — five fire-and-forget
(`notify`, `setStatus`, `setWidget`, `setTitle`, `set_editor_text`) and four dialogs
(`select`, `confirm`, `input`, `editor`). Five plus four is exactly the nine observed in the
startup burst.

**Consequence:** a component that treats an unexpected `extension_ui_request` as blocking
wedges the session on a prompt no human will ever answer — at startup, before the user has
done anything.

### The unknown-method default is "blocking", and that is deliberate

Since both families are enumerable, either could be the allowlist. Pi Central enumerates the
**non-dialogs** (`FIRE_AND_FORGET_UI_METHODS` in `packages/protocol/src/pi.ts`), and the choice
decides how an unrecognized method fails:

| Enumerate | Unknown method | Failure mode |
|---|---|---|
| Dialogs | ignored | Pi waits forever for a response nobody knows to send. **Silent, permanent, unrecoverable** without restarting the session. |
| Non-dialogs (**chosen**) | treated as a dialog | The user sees it and can cancel. **Costs a click; cannot cost the session.** |

The recoverable direction wins. This is the same lesson as C12 and C13 in a different place: a
silent, plausible-looking non-failure is worse than a visible annoyance. Concretely, the UI
renders a Cancel for any method it does not recognize, so an unfamiliar dialog can always be
dismissed.

The supervisor classifies by method, and `state.ts` has tests asserting that
`notify`/`setStatus`/`setWidget` change neither state nor dialog list **and** that an unknown
method does open one.

### Resuming a session: Pi does NOT re-emit the history

**Verified against a real session** (2205 message records, `01a171ff-…`). This is the single
most important behaviour to know when resuming, and it is not obvious from the RPC docs.

Pi loads a resumed session's history into the model's **context**, but does not re-emit those
messages as session events. A client built only from the event stream therefore shows an
*empty* transcript for a session with hundreds of messages — which is exactly the case
[US-5](USER-STORIES.md#us-5--continue-a-past-session) exists to serve.

**A client must explicitly fetch the history:**

| Command | What it returns | Use |
|---|---|---|
| `get_messages` | the conversation, as `AgentMessage[]` | the transcript |
| `get_entries` | the full append-only tree, **including pre-compaction history and abandoned branches** | a complete audit view |

`get_messages` is what Pi Central loads on start and resume. Prefer `get_entries` when
pre-compaction history matters.

The supervisor re-emits the fetched messages as a `transcript` event, kept separate from `record`
so the client knows whether to append (live) or replace (history).

### The message shapes a transcript must handle

These are the **actual** shapes found in a real session file, and three of them differ from what
the streaming events suggest:

| Shape | Count in one session | Note |
|---|---|---|
| `{ type: "toolCall" }` | 1121 | **camelCase.** Not `tool_use` or `tool_call` |
| `{ role: "toolResult" }` | 1120 | a separate **message role**, not a content block |
| `content: "a plain string"` | 2 | a user message's content need not be an array |
| `{ type: "image" }` | 3 | base64; **render it** — see the note below |
| `content: []` + `stopReason: "error"` | 10 | a provider failure — must not render as a blank turn |

The tool-call payload is named `arguments`, not `input`.

### Image blocks are rendered, in both places they occur

This round of the table used to say *"skip it rather than render garbage"*, which was right while
the transcript had no way to draw one. It stopped being right the moment a screenshot could reach a
session, because a skipped block is not neutral: an image-only message planned **no entry at all**,
so the turn vanished from the conversation entirely.

Two placements, because the block arrives in two different containers:

| Where | Shape | Placement |
|---|---|---|
| a message's `content` | `{ type: "image", data, mimeType }` | inside the turn, after its prose |
| a `toolResult`'s `content` | same, alongside a `text` part | in the **tool detail**, above the output text |

The second row is the one that matters in practice. Measured across this machine's session store —
885 sessions, **447 image-bearing messages, and every single one is a `toolResult`** produced by
`read` on an image file. A `read` returns
`[{ type: "text", text: "Read image file [image/png]" }, { type: "image", … }]`, and because
`stringifyResult` flattens content to text, the picture has to travel on its own field or it is lost.
A client that handles only the first row would look correct and show nothing.

The bytes are **already on the wire**: `get_messages` carries the base64 in the `transcript` frame
that every client parses on connect. Rendering an image therefore costs no transfer and no extra
request — it costs a DOM node and a decode, which is why the UI bounds both (`loading="lazy"`,
`decoding="async"`, and a 24-entry blob-URL cache).

A third source is neither of those: a path the reader's own prose NAMES (`@img_6.png shows…`). The
client detects it — and completes it, via the `@` picker, which reuses the same `listFiles` cache the file
tree uses — but the bytes come from the ordinary confined `readFile` request — the orchestrator
learns nothing new, and the preview is bounded to three paths per message. Detection is a presentation
decision (what is worth showing) and containment is a trust decision (what may be read), and they are
deliberately in different layers.

### Images on a prompt, and the two limits that bound the frame

`Control.prompt` carries optional `images`, each `{ mediaType, data }`. Three facts about that field are
worth knowing before changing anything about it:

| Fact | Why |
|---|---|
| `mediaType` is checked against a four-format allow-list and the LIST's spelling is forwarded | the value reaches a provider; the client's string must not decide what content is |
| the per-image cap is **decoded** bytes | base64 is 4/3, so a cap on the string length accepts a third more than it announces |
| the **encoded total** is also capped | 4 images at the per-image cap is 16.78 MB, over the transport's 8 MB frame — measured, and it closes the socket with 1009 rather than replying |

That last row is the one that is easy to miss: a limit on each part does not bound the whole. The
orchestrator refuses an over-budget prompt with an `error` event naming the total and the limit, never by
dropping the frame.

A refused image is **all-or-nothing**. Accepting three of four would send a message the reader did not
write, and they would have no way to know which one went missing — the model simply would not mention it.

The wire spelling is `{ mediaType, data }`, not Pi's `{ type, data, mimeType }`: `type` is the
discriminant of every record on this wire, and reusing it inside a payload makes a frame ambiguous to
read and to log. The supervisor maps one to the other where a control becomes Pi's stdin.

A type outside PNG/JPEG/GIF/WebP, or a payload with no data, is **stated** rather than drawn or
silently dropped: *"this view displays PNG, JPEG, GIF and WebP only"* is a different fact from *"this
message had no image"*, and the transcript must not report the second while meaning the first.

Getting any of these wrong fails **silently**: the transcript is merely shorter than it should
be, which is indistinguishable from a quiet session.

### One tool call arrives by two routes — deduplicate by `toolCallId`

A single tool call reaches a client **twice**, and both routes are legitimate:

| Route | Carries | Lacks |
|---|---|---|
| live `tool_execution_start` / `_update` / `_end` | `args`, `durationMs`, live status | — |
| persisted `toolResult` **message** | `content`, `isError`, `toolCallId` | **`args`** |

Measured on a real session: the file held one `bash` and one `write` tool result, and the trace
showed **four** rows — with the two extras sharing a `toolCallId`, which also collides as a React
key. Two consequences worth designing around:

1. **Merge on `toolCallId`, do not append.** Neither route is complete, and which arrives first
   depends on whether history was loaded before or after the call ran.
2. **Recover `args` from the assistant's `toolCall` block**, keyed by the same id. Training a
   trace row to say only "bash" is the least useful thing a trace row can be, and the arguments
   are in the same conversation.

Also: a call can exist with **no result at all**. A real session had 1188 calls and 1187 results —
one interrupted run. Surface it as "no result recorded" rather than omitting it, since "it tried
this and we never saw the outcome" is exactly what someone opens a trace to find.

### A reconnecting client needs the transcript re-FETCHED, never replayed

The `transcript` event fires **once**, when a session starts. A browser reload creates a new client
that receives only a `snapshot`, so a connecting client must be given the conversation.

**Fetch it. Do not cache it.** A cached conversation is stale the moment it is taken, and this is
not hypothetical: an earlier version cached the fetch from session start — which for a session
created moments ago is *empty* — and replayed it on every reconnect. The reconnect therefore
**replaced** a correct transcript with an empty one, and a once-only guard meant it could never
recover. The UI showed "Loading this session's history…" indefinitely, because Pi reported
`messageCount: 11` while the client held nothing.

The cost of being right is one sub-millisecond `get_messages` round trip per live session per
connection.

### A failed read is not an empty conversation

`transcriptError` is a separate event from `transcript`, because the two mean opposite things: an
empty conversation is a fact about the session, and a failed read is a fact about the attempt.
Folded together, the UI asserted that work was in progress when none was.

### `send` takes the closed `Command` union

The `Command` union is binding, not decorative: `rpc.send` accepts it and nothing looser. It was
previously `{ type: string } & Record<string, unknown>`, so a mistyped command compiled cleanly
and failed at runtime as a `success: false` response the caller might not check. Making it
binding immediately revealed **two** commands in active use that the union never listed —
`get_messages` and `get_available_models`.

### Responses are usually sub-millisecond, but the timeout path matters

`get_state` and `get_session_stats` answered in 0–3 ms in practice. The timeout is therefore
rarely exercised against Pi and must be tested against a stand-in (see
`packages/orchestrator/test/rpc.test.ts`, which uses `/bin/cat`). An unknown command is
rejected by Pi with `success: false` and `error: "Unknown command: …"`, so the supervisor's
rejection path is real and not merely defensive.

## Commands used by Pi Central

### Resuming a session whose working directory is gone

Pi behaves differently by mode. Verified in `dist/main.js:558`: if a session's recorded
`cwd` no longer exists, **interactive** mode prompts ("continue in current cwd" / cancel)
while **print, JSON, and RPC** modes print `MissingSessionCwdError` to stderr and
**`process.exit(1)`**.

Pi Central drives Pi in RPC mode, so it gets the exit, not the prompt. **Validate the
recorded cwd before spawning** and offer the choice in the UI. This case is common: a
finished git worktree, an unmounted volume, or a moved checkout all leave a session
pointing at a directory that no longer exists. See
[US-5](USER-STORIES.md#us-5--continue-a-past-session).

Because Pi Central does not retarget a session (ADR-0008), the offered choice is **resume
in the recorded directory** or **cancel** — never "continue in another directory".

Relevant helper: `SessionManager.forkFrom(sourcePath, targetCwd, …)` copies history into
a session whose header carries the new cwd. It is **not** used to move a running session;
Pi Central does not change a session's working directory (ADR-0008). Note also that
`cwdOverride` is **not** available over RPC — it exists only in the interactive TUI
(`dist/modes/interactive/interactive-mode.js`), and the RPC `switch_session` handler passes
no options (`dist/modes/rpc/rpc-mode.js`). Do not plan around it.

### Lifecycle and identity

| Command | Use |
|---|---|
| `get_state` | rail status: `model` (id), its display name (`modelName`), `thinkingLevel`, `isStreaming`, `sessionFile`, `sessionId`, `sessionName`, `messageCount`, `pendingMessageCount` |
| `get_session_stats` | context usage, tokens, cost — the "how full is this session" indicator |
| `set_session_name` | rename from the UI (`--name` sets it at spawn) |

#### When Pi Central asks for stats

Once per **turn** (`turn_end`), once on `compaction_end`, once on `agent_settled`, and once on the first
`get_state` of a session. Not once per run: `agent_settled` alone meant a session given a complex task
reported `ctx —` and no cost until it stopped — the numbers were absent for exactly as long as a run is
expensive. The refresh is a coalescer (`packages/orchestrator/src/stats.ts`), so a burst of records
produces one ask in flight plus at most one follow-up.

`turn_end` rather than `message_end` because Pi aggregates from the messages it has **persisted**, which
happens when a message ends; the turn is the first point at which a whole assistant response and its tool
results are in the count, and asking at `message_end` would mean two asks per turn.

### Prompting

| Command | Use |
|---|---|
| `prompt` | send user input; `data.disposition` is `started` \| `queued` \| `handled` |
| `steer` | redirect mid-run (delivered after current turn's tools) |
| `follow_up` | queue work for after the run finishes |
| `abort` | stop and wait for idle |
| `clear_queue` | Esc semantics: returns queued text for the client editor, then `abort` |

During streaming, `prompt` **requires** `streamingBehavior: "steer" | "followUp"` or it
errors. Extension commands (`/foo`) execute immediately even while streaming.

### Session management

| Command | Use |
|---|---|
| `new_session` | fresh session (`data.cancelled` if an extension vetoed) |
| `switch_session` | load another session **file**; cwd follows the header (C2) |
| `fork` / `clone` | branch from an entry / duplicate the active branch |
| `get_entries` | durable `since` cursor over the append-only tree |
| `get_tree` | full entry tree + `leafId` |
| `get_messages` | conversation for the transcript |
| `get_fork_messages` | user messages eligible for fork |
| `get_last_assistant_text` | cheap "what did it last say" |

### Model and context

| Command | Use |
|---|---|
| `get_available_models` | model picker |
| `set_model` / `cycle_model` | switch model. `set_model` requires **both** `provider` and `modelId`, and can fail: an unconfigured provider returns `No API key for <provider>/<model>` |
| `get_available_thinking_levels` | constrain the level picker per model |
| `set_thinking_level` / `cycle_thinking_level` | thinking controls |
| `compact` | manual compaction |
| `set_auto_compaction` | toggle |
| `set_auto_retry` / `abort_retry` | retry controls |
| `set_steering_mode` / `set_follow_up_mode` | queue semantics |

### Bash and discovery

| Command | Use |
|---|---|
| `bash` / `abort_bash` | run a shell command (streams `bash_execution_update`, `id`-correlated) |
| `get_commands` | discoverable extension commands, prompt templates, skills (issue #326) |
| `export_html` | export a session |

### What `get_commands` does and does not list

It answers with the commands that **execute when sent through `prompt` with a `/` prefix**: extension commands
(`source: "extension"`), prompt templates (`"prompt"`), and skill commands (`"skill"`, named `skill:<name>`). Each entry
carries `name`, `description` (optional), and a nested `sourceInfo` with `path`, `source`, `scope` and `origin`.

Pi's own **terminal** commands are excluded upstream — `/model`, `/tree`, `/settings`, `/compact` and the rest — because
they are "handled only in interactive mode and would not execute if sent via `prompt`". So this verb is not "everything `/`
does in the terminal", and a surface listing it must say so rather than let the reader infer that those commands do not
exist.

One measured caveat: Pi's bundled `/llama` arrives with `sourceInfo.source: "builtin"` and `scope: "temporary"`. "Built-ins
are excluded" is therefore true of the terminal family and not of every command spelled `builtin`.

There is **no argument hint on the wire**. `argument-hint` exists in a prompt template's frontmatter, but Pi does not report
it here, so a picker cannot show a placeholder without parsing the `.md` files itself — which would be a second source of
truth that drifts from Pi's. Pi Central does not do that.

**Mid-run, extension commands cannot run at all.** Both steer and follow-up travel through the queue, and Pi refuses to
queue an extension command (`Extension command "/x" cannot be queued. Use prompt() or execute the command when not
streaming.`). Prompt templates and skill commands are fine: they expand to text before queueing. The composer therefore does
not offer extension commands while a run is in flight, and says how many were withheld.

## Events consumed

| Event | Pi Central reaction |
|---|---|
| `agent_start` | `starting` → `streaming` |
| `turn_start` / `turn_end` | transcript turn boundaries |
| `message_start` / `message_update` / `message_end` | live transcript; deltas then authoritative replace |
| `tool_execution_start` / `_update` / `_end` | tool timeline; correlate by `toolCallId` |
| `agent_end` | run ended — **do not** mark idle (C8) |
| `agent_settled` | `→ idle`; this is the completion gate |
| `turn_end` | refresh context usage, tokens and cost — the only in-run refresh point |
| `queue_update` | show pending steering/follow-up |
| `compaction_start` / `compaction_end` | context pressure indicator |
| `auto_retry_start` / `auto_retry_end` | retry banner |
| `summarization_retry_*` | compaction retry indicator |
| `session_info_changed` | reflect renames |
| `thinking_level_changed` | reflect level changes |
| `entry_appended` | custom entries from extensions |
| `bash_execution_update` | streamed bash output (`id`-correlated) |
| `extension_error` | surface extension faults (RPC-only) |

### Streaming reconstruction

`message_update` is **delta-only** on the wire. Rules:

- Buffer `delta` for live display.
- Replace buffers with authoritative `content` at `text_end` / `thinking_end` /
  `toolcall_end`.
- Replace the whole message with `message_end.message`.
- Use `contentIndex` to address blocks.

## Extension UI subprotocol

The approval surface, and the reason a dashboard is worth building.

**Dialogs** (emit `extension_ui_request`, block for `extension_ui_response`):

| Method | Response field |
|---|---|
| `select` | `value` (or `cancelled`) |
| `confirm` | `confirmed` (or `cancelled`) |
| `input` | `value` (or `cancelled`) |
| `editor` | `value` (or `cancelled`) |

Dialog requests may carry `timeout` (ms); Pi auto-resolves with a default, so the client
does **not** track timeouts.

**Fire-and-forget** (no response): `notify` (`info`/`warning`/`error`), `setStatus`,
`setWidget`, `setTitle`, `set_editor_text`.

### Degraded in RPC (must not be relied on)

`custom()` → `undefined`; `onTerminalInput()` → no-op;
`setTheme()` → `{ success: false }`; `getAllThemes()` → `[]`;
`setWorkingMessage`, `setWorkingVisible`, `setWorkingIndicator`,
`setHiddenThinkingLabel`, `setFooter`, `setHeader`, `addAutocompleteProvider`,
`setEditorComponent`, `setToolsExpanded` → no-ops; `getEditorText()` → `""`;
`getToolsExpanded()` → `false`.

`ctx.mode === "rpc"` and `ctx.hasUI === true` — dialogs and fire-and-forget work. Guard
TUI-only features with `ctx.mode === "tui"`.

## Client library

`RpcClient` (exported from `@earendil-works/pi-coding-agent`) is the typed wrapper:
`start()`, `stop()`, `onEvent()`, `prompt()`, `promptAndWait()`, `waitForIdle()`,
`getState()`, `switchSession()`, `getEntries()`, `getTree()`, `bash()`, … and
`getStderr()` for diagnosing spawn failures.

Options: `cliPath`, `cwd`, `env`, `provider`, `model`, `args`. It spawns
`node <cliPath> --mode rpc …` with `stdio: ["pipe","pipe","pipe"]`.

**For sandboxed sessions, Pi Central should not let `RpcClient` spawn `pi` directly** —
it must spawn `safehouse -- pi …`. Either point `cliPath` at a launcher shim that execs
safehouse, or do the spawn in the supervisor and drive the protocol directly. See
[SANDBOX.md](SANDBOX.md#integration-with-rpcclient).

`RpcClient` requires a runnable CLI. Installed path here:

```
/opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js
```

## Framing rules (C7)

- One JSON object per record, terminated by `LF`.
- Strip an optional preceding `CR`.
- Never use Node `readline` — it also splits on `U+2028` / `U+2029`, which are legal
  inside JSON strings.
- Read stdout continuously; honor stdin backpressure.
- Stdout is protocol-only. Never parse stderr as protocol.

## Shutdown

Close the child's stdin for an orderly shutdown; Pi disposes the runtime before exiting.
Still handle signals and unexpected exits. Pi Central kills the process **group** so
sandboxed grandchildren cannot outlive the supervisor.

## Pi Central protocol v22 — structured notices

Protocol v22 adds the orchestration `notice` event. The event carries a closed `code`, a `severity` (`error`,
`warning`, or `info`), the complete `message`, and optional `sessionId`, `operation`, and `retryable` fields.
Command refusals are sent only to the requesting socket; session updates and session-level failures remain
broadcasts.

The legacy `{ kind: "error", message, sessionId? }` event remains for local connection and
malformed-envelope failures. Protocol
versions are matched exactly: a UI and orchestrator on different versions must reload or restart rather than
mixing notice and legacy-error behavior. See ADR-0032 for the in-app notice contract, its correlation rule, and
the boundary between Pi Central notices and Pi extension notifications.


## Pi Central protocol v23 — completion notifications

Protocol v23 adds the orchestration `completion` event carrying the internal `SessionCompletion` contract
(`completionId`, `sessionId`, `sessionName`, `cwd`, `outcome`, `excerpt`, `finishedAt`). Outcome is one of
`completed`, `truncated`, `aborted` or `failed`; the excerpt is final-answer prose only, whitespace-collapsed and
bounded to 200 UTF-8 bytes with an ellipsis when cut. The event is broadcast to every connected client and is
deliberately NOT a `notice`: it never enters the notice stack and changes no session or transcript state.

Pi 1.12.0 mapping (only the orchestrator's completion adapter reads these fields):

| Pi 1.12.0 record | Meaning for completion |
|---|---|
| `agent_start` | opens a session-level run; clears the previous final answer |
| `message_end` with assistant role | replaces the last assistant answer; `stopReason` is `pending`, `stop`, `length`, `toolUse`, `error`, `aborted` or `deferred` |
| `agent_settled` | the completion gate; carries `aborted` |
| `turn_end`, `agent_end`, `message_start`, `message_update`, `queue_update`, compaction and retries | never emit a completion by themselves |
| `prompt` response `disposition: "handled"` | no run started, so no completion |

Outcome priority at `agent_settled`: `aborted` (record `aborted: true` or last assistant `stopReason: "aborted"`),
then `completed` for `stopReason: "stop"` with non-empty text, then `truncated` for `stopReason: "length"` with
non-empty text, otherwise `failed`. A run emits at most one completion.

The browser/PWA adapter uses the Web Notifications API only while a Pi Central page or installed PWA is running and
connected; a closed browser receives nothing because there is no push service and `sw.js` stays asset-caching only.
On macOS, browser notifications are attributed to the browser or installed PWA the reader allowed, not to Pi Central;
on Linux they go through the browser's notification integration. The bundled Electron main process can optionally
show the same event through Electron's native `Notification`, while the Electron window keeps its web notification
permission denied. Preferences: `pi-central.completion-notifications` and
`pi-central.completion-notifications-background-only` (`"on"`/`"off"`, both default `"on"` except background-only defaults to `"off"`).
