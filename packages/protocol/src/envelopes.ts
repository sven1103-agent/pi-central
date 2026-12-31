/**
 * The orchestrator ↔ UI contract.
 *
 * Control and events travel on the same socket but have different trust levels
 * (docs/ARCHITECTURE.md): control is user intent (trusted), events carry model output
 * (untrusted). They are therefore distinguished **structurally**, by envelope type, not by
 * convention. A client cannot smuggle control by shaping an event payload.
 *
 * This package defines the shapes. The transport that carries them is Phase 2.
 */
import type { PiRecord } from "./pi.ts";

export type LiveState =
  | "registered"
  | "starting"
  | "idle"
  | "streaming"
  | "awaiting-approval"
  | "stopped"
  | "failed";

/**
 * A session Pi Central has discovered on disk. Untrusted in content, trusted in shape.
 *
 * Optional fields admit `undefined` explicitly. These values come from a JSON record, where
 * "the key is absent" and "the key is null/undefined" are the same thing for display
 * purposes; narrowing them would force conditional construction everywhere for no gain.
 */
export interface HistoricalSession {
  path: string;
  id: string;
  cwd: string;
  name?: string | undefined;
  created: string;
  modifiedMs: number;
  bytes: number;
  messageCount: number;
  firstMessage: string;
  /**
   * Whether the recorded cwd still exists. Validated at discovery time for display, and
   * again before every resume (D-4), because a directory can vanish between the two.
   *
   * **This is kept, and `cwdMissing` is what disambiguates it** (issue #196). `false` here means "could not
   * `stat` it", which is two different situations that used to be reported as one: the directory is gone, or
   * it is there but unreadable (`EPERM`/`EACCES`, an unmounted volume, macOS denying `~/Downloads`). The
   * boolean stays because every existing consumer asks "can I resume this", and `false` is the right answer
   * to that either way — the *reason* is what the reader needs, and that is the optional field.
   */
  cwdExists: boolean;
  /**
   * Why `cwdExists` is false, when it is.
   *
   * `"missing"` when the path is not there (`ENOENT`, `ENOTDIR`); `"unreadable"` when it exists but this
   * process may not look (`EPERM`, `EACCES`), with the OS code in `cwdError`.
   *
   * Absent when the directory is present, and — deliberately — absent for a page produced by an orchestrator
   * that predates this field, which the UI renders as the old, vaguer wording rather than guessing.
   */
  cwdMissing?: "missing" | "unreadable" | undefined;
  /** The OS code behind `cwdMissing`, e.g. `EPERM`. Never invented: absent when there was no error. */
  cwdError?: string | undefined;
  /** True when this session lives in the app-owned default workspace (US-3). */
  scratch: boolean;
}

export type BoxProfileValidation = {
  status: "accepted" | "refused";
  message: string;
};

export interface BoxProfileFacts {
  name: string;
  path: string;
  state: "missing" | "present" | "unavailable";
  canReveal: boolean;
  message?: string;
}

/**
 * What the last provider-projection refresh did, for the Settings surface.
 *
 * The profile is the operator's and is never touched; the projection files under Pi Central's state root
 * are its own and ARE refreshed from `~/.pi/agent` before each launch. This is the report that makes that
 * dependency legible instead of invisible — the reason a new provider appears in a box without the
 * operator regenerating anything, and the reason a provider with no route is worth a sentence.
 */
export interface BoxProjectionFacts {
  /** When it last ran, ISO-8601. */
  readonly refreshedAt: string;
  /** True when the two files' content actually changed. */
  readonly changed: boolean;
  /** How many providers the box can now see. */
  readonly providerCount: number;
  /**
   * Providers in the box that the OPERATOR's profile has no `[egress]` route for.
   *
   * Reported rather than repaired: adding a route is governance (ADR-0021), so the remedy is opening the
   * profile, and naming the providers is what makes that remedy discoverable.
   */
  readonly unrouted: readonly string[];
  /** Providers the profile routes whose credential variable is not set in the server's environment. */
  readonly missingCredentials: readonly string[];
  /** True when the profile file could not be read, so "no routes" would be a guess. */
  readonly routesUnknown: boolean;
  /** Why the refresh could not run, when it did not. */
  readonly problem?: string;
}

export interface BoxProfilePreview {
  files: readonly string[];
  /**
   * What stops this profile being written, when something does.
   *
   * A sentence, not a refusal: the review is a screen the reader edits, so an answer that described nothing would
   * take the controls away and leave the consequence of a mistake with no way back. Reported from use as a lock-out.
   */
  problem?: string;
  /** The folder Box actually resolved the profile in, when the caller did not name one. */
  cwd?: string;
  model?: string;
  providers: readonly {
    name: string;
    host?: string;
    modelCount: number;
    route: "active" | "inactive" | "unavailable";
    credential?: string;
    /**
     * Why this provider cannot be switched on by choosing it, when that is the case.
     *
     * The first reason a provider is in the list at all is that the host has it; the second is whether choosing
     * it can work. They are different facts and the reader needs both: "openrouter — add OPENROUTER_API_KEY" is
     * actionable, while a disabled row with no sentence is the thing this surface is being fixed to stop doing.
     */
    reason?: string;
  }[];
  /**
   * Every provider the host has, whether or not it is in this profile.
   *
   * The choice is among these, so they have to arrive with the preview rather than be guessed by the screen.
   * `selected` mirrors `providers`, which is what keeps the two lists from disagreeing after a re-preview.
   */
  available: readonly {
    name: string;
    host?: string;
    modelCount: number;
    credential?: string;
    /** Set when choosing this provider would still leave it unusable, and says what to do about it. */
    blocked?: string;
  }[];
  notes: readonly string[];
  /**
   * Paths the baseline denies for writing, grouped by the folder `deny_write` would have named.
   *
   * Data rather than a sentence, because the screen can render this as a list. The generated policy states the same
   * thing and cannot: `deny_write` takes folders only, and these folders do not exist on this machine, so each path
   * falls back to a read-only deny and the reader is told which ones fell back and why.
   */
  unwritable?: readonly { folder: string; paths: readonly string[] }[];
}

export type SandboxChoice = { kind: "safehouse" } | { kind: "box"; profile: string; boxHome?: string };

export interface SandboxSelectionFacts {
  source: "default" | "saved" | "environment";
  active: SandboxChoice;
  saved?: SandboxChoice;
  required: boolean;
  restartRequired: boolean;
  canKeepSafehouse: boolean;
  box?: {
    /** Facts about the profile Pi Central was configured with (the default name). */
    starter: BoxProfileFacts;
    canCreateStarter: boolean;
    /**
     * The name a starter would be written to, when Pi Central can offer to generate one now.
     *
     * A NAME rather than a boolean, because the interest is whether generation is possible, not whether one
     * particular file is absent. It used to be gated on the default name being missing, so a reader who already
     * had a `pi-central` profile — the one reader most likely to want a fresh generated one — was the one reader
     * never offered it. Absent means "not offered now".
     */
    starterName?: string;
    profiles: readonly BoxProfileFacts[];
    message?: string;
  };
}

/**
 * `cwd` is optional everywhere it appears, and absent means "check it in Pi Central's own folder".
 *
 * The folder is not a decision the reader makes: `box profile show` has no directory-independent answer,
 * so a check needs one, and asking the reader to pick one produced a step they could not explain.
 */
export type BoxProfileOperation =
  | { action: "preview"; cwd?: string; providers?: string[] }
  | { action: "validate"; cwd?: string }
  | { action: "create"; ticket: string }
  | { action: "reveal" }
  /**
   * `name` asks for the starter to be written under that name instead of the configured one.
   *
   * Optional rather than required because it is a NARROWING of the existing operation, not a new one: absent
   * means "the profile Pi Central was configured with", which is what every previous sender meant. A new
   * required field on an existing kind is the one thing `wire-surface.test.ts` cannot see and a reviewer has to
   * catch, so the field is optional by design.
   */
  | { action: "previewSelection"; cwd?: string; name?: string; providers?: string[] }
  | { action: "createSelection"; ticket: string }
  | { action: "useExisting"; profile: string; cwd?: string }
  | { action: "locateProfile"; path: string }
  | { action: "useProfilePath"; path: string; cwd?: string }
  | { action: "keepSafehouse" };

export type BoxProfileOutcome =
  | { status: "preview"; ticket: string; cwd: string; preview: BoxProfilePreview }
  | { status: "validated"; cwd: string; created: boolean; validation: BoxProfileValidation }
  | { status: "located"; profile: BoxProfileFacts }
  | { status: "revealed" }
  | { status: "savedSelection" }
  | { status: "error"; message: string };

/** A session Pi Central is supervising. This is the only source of truth for "running" (C3). */
export interface LiveSession {
  id: string;
  name: string;
  cwd: string;
  state: LiveState;
  mode: "sandboxed" | "direct";
  /** Human-readable description of the isolation actually in force. */
  isolation: string;
  /** Present only when the session was launched under an operator-owned Strands Box profile. */
  box?: {
    profile: string;
    validation: BoxProfileValidation;
    limits: readonly string[];
    /**
     * The host loopback band a dev server may run in, and which of its ports are listening right now.
     *
     * A probe taken by the orchestrator, shown for information: the agent's browser reaches a server started
     * on the host in this band, and a session told none is listening asks the operator to start one.
     */
    hostDevPorts?: { readonly from: number; readonly to: number; readonly listening: readonly number[] };
  };
  /** The exact command line, for display. Never executed verbatim from here. */
  command: string;
  scratch: boolean;
  model?: string | undefined;
  /**
   * Pi's display name for the current model, from `get_state` (`model.name`), e.g. "GPT-5".
   *
   * Carried on the session snapshot beside `model` (the raw id) so the HUD can show a readable name
   * from the first frame; without it the label would flip from the raw id to the catalogue name when
   * `listModels` arrives. Absent when Pi reports no name or an older orchestrator is connected.
   */
  modelName?: string | undefined;
  provider?: string | undefined;
  thinkingLevel?: string | undefined;
  sessionFile?: string | undefined;
  /**
   * Pi's OWN session id, a uuid, from `get_state`.
   *
   * Distinct from `id`, and the distinction is not cosmetic: `id` is Pi Central's short handle
   * (`s1`) that addresses the process, while this identifies the transcript. Showing `s1` under
   * the label "Session id" states something false — Pi's id is `01a171ff-…` — and the uuid is
   * what a person needs in order to find the session file or correlate it with `pi --session`.
   */
  sessionId?: string | undefined;
  /**
   * The error from the attempt BEFORE a retry (issue #11).
   *
   * `error` describes the current state, so a retry clears it — but clearing it would erase the evidence of
   * the first failure, and a reader retrying a spawn problem needs to compare attempts. Kept separate rather
   * than appended to `error`, because the two answer different questions: "is it broken now" and "how did it
   * break last time".
   */
  previousError?: string | undefined;
  /**
   * Whether the existing conversation has been fetched from Pi.
   *
   * Guards a single load: the UI reducer APPENDS every message it receives, so loading twice
   * would duplicate the whole transcript. Exposed so that property is directly testable.
   */
  transcriptLoaded?: boolean | undefined;
  /**
   * Whether a context compaction is in flight for this session (issue #263).
   *
   * A fact about the COMPACTION, not about the run: `agent_end` does not end it (C8), and the
   * session may be idle before the command is accepted and streaming after it while a retry
   * follows. It is exposed so the control that started it can say "Compacting…" and be
   * disabled rather than sending a second command — the orchestrator refuses that second
   * command anyway, but a control that invites a refusal is not a control.
   *
   * Absent means "no compaction", the same convention as every other optional field here; an
   * older orchestrator simply never sends it.
   */
  compacting?: boolean | undefined;
  messageCount: number;
  pending: number;
  contextPercent: number | null;
  /** The context token count Pi reports, when a model/window is known. Absent or null means unmeasured. */
  contextTokens?: number | null | undefined;
  /** The model's context window in tokens, when Pi reports one. */
  contextWindow?: number | null | undefined;
  tokensTotal: number | null;
  cost: number | null;
  dialogs: PendingDialog[];
  error?: string | undefined;
  warnings: string[];
  startedAt: number;
}

/**
 * What Pi Central can say about a session's toolset (issue #274).
 *
 * The three `freshness` values and the two lists exist so that "I checked and it is current",
 * "I checked and it changed", and "I could not check" cannot be rendered as one another. See the
 * `toolset` event for why `unknown` is an answer rather than a failure.
 */
export interface ToolsetStatus {
  /**
   * `changed` / `unchanged` / `unknown`.
   *
   * `unchanged` is a claim about {@link watched} ONLY — never about the session's whole resource set.
   */
  freshness: "changed" | "unchanged" | "unknown";
  /**
   * The moment the session last loaded its resources: its start.
   *
   * `undefined` when Pi Central has not seen that moment for this session (a session restored by an
   * earlier orchestrator, say). Without it `changed` cannot be computed and the answer is `unknown`,
   * never a guess at "fresh".
   */
  resourcesLoadedAt?: number | undefined;
  /** The locations that were checked, at most one per kind. */
  watched: ToolsetLocation[];
  /**
   * Locations that exist and decide what the session has, but that this check cannot see:
   * an `extensions` list in an agent `settings.json`, MCP servers from an installed package.
   *
   * Sent so a surface can say what the freshness does not cover, rather than implying that
   * "unchanged" means "current".
   */
  unwatched: string[];
  /**
   * The directories that exist and could NOT be read, with the OS error.
   *
   * An unreadable directory is why `freshness` is `unknown`: a check that could not look has not
   * found anything, and reporting that as "unchanged" is the fabricated-clean-result failure C14
   * describes for a transcript.
   */
  unreadable: { path: string; code?: string | undefined }[];
}

/**
 * The estimated split of a session's context into system prompt, tool declarations, and conversation.
 *
 * Pi reports only one total token figure over RPC. The split is derived from the same projected messages
 * Pi uses to estimate context, with the same chars/4 heuristic, then scaled to Pi's reported total so the
 * parts sum to the total the reader sees. It is therefore an ESTIMATE and is labelled as such in the UI.
 */
export interface ContextComposition {
  /** Estimated tokens in the replayed system prompt, excluding tool declarations. */
  systemPrompt: number;
  /** Estimated tokens in the active tool declarations. */
  tools: number;
  /** Estimated tokens in the conversation/context messages. */
  conversation: number;
  /** The context total these parts were scaled to. */
  total: number;
  /** Always true: the split is an estimate, because Pi exposes only the total. */
  estimated: true;
}

/** One location whose contents decide part of a session's resources (issue #274). */
export interface ToolsetLocation {
  /** `agent` / `project` — which side of the trust boundary the location is on. */
  scope: "agent" | "project";
  /** What it holds: extensions, skills, prompts, themes, or an MCP configuration file. */
  kind: "extensions" | "skills" | "prompts" | "themes" | "mcp";
  /** Absolute path, so a reader can go and look. */
  path: string;
  /** Newest modification time at the top level of that location, or `undefined` when it is absent. */
  mtimeMs?: number | undefined;
}

export interface PendingDialog {
  id: string;
  method: string;
  title?: string | undefined;
  message?: string | undefined;
  options?: string[] | undefined;
  placeholder?: string | undefined;
  prefill?: string | undefined;
  receivedAt: number;
}

/**
 * One command a session can be asked to run, as Pi reports it in `get_commands` (issue #326).
 *
 * ## What this list is, and what it deliberately is not
 *
 * Pi EXCLUDES its built-in terminal commands from `get_commands`, because they "are handled only in interactive mode
 * and would not execute if sent via `prompt`" (rpc-commands.md). So the set below is exactly the set that DOES execute
 * when sent through `prompt` with a `/` prefix: extension commands, prompt templates, and skill commands. `/model`,
 * `/tree`, `/settings` and the rest of the terminal-only surface are not in it and cannot be — a surface that lists
 * commands must say so, or it teaches the wrong model of what is there.
 *
 * One caveat measured against a real agent directory rather than read from the docs: Pi's own bundled `/llama` command
 * arrives with `sourceInfo.source: "builtin"` and `scope: "temporary"`. So "built-ins are excluded" is true of the
 * TERMINAL commands and not of everything spelled builtin — which is why the wording a surface shows names the missing
 * family rather than claiming a clean rule.
 *
 * ## `source` rather than a display word
 *
 * KEPT AS PI SPELLS IT. `extension` / `prompt` / `skill` is what Pi's own answer carries, and the display wording ("prompt
 * template", "skill") is the UI's job — mapping it here would put a second vocabulary on the wire and make a future Pi
 * value unrepresentable.
 */
export interface CommandOption {
  /** The name WITHOUT its leading slash, exactly as `prompt` must receive it after the slash. */
  name: string;
  /**
   * What the command does, for the picker's second column.
   *
   * Absent for an extension command registered without one, which is legal in Pi. Absence is therefore a fact about the
   * command, not a reason to hide it — a command a reader can run and cannot describe still belongs in the list.
   */
  description?: string | undefined;
  /** What kind of command this is, in Pi's own vocabulary. */
  source: "extension" | "prompt" | "skill";
  /**
   * Which side of the trust boundary it came from: the reader's own agent directory, or the project being worked in.
   *
   * Carried because a project prompt template is a trust decision — Pi loads project resources only after the project is
   * trusted — and a reader choosing among commands is entitled to see that this one came from the repository rather than
   * from their own configuration. `undefined` when Pi did not report it, which is unknown rather than "user".
   */
  scope?: "user" | "project" | "temporary" | undefined;
  /**
   * How Pi discovered it, e.g. `"auto"`, `"builtin"`, or `"npm:pi-subagents"` for a package.
   *
   * Displayed rather than interpreted: the picker groups by this, so forty commands from one package read as one group
   * rather than as forty unrelated rows. A value this version does not recognise is shown verbatim — it is a label, and
   * inventing a nicer one would describe a source we know nothing about.
   */
  origin?: string | undefined;
  /**
   * The absolute path of the resource that registered it, when Pi reports one.
   *
   * Not rendered in the list (a path is 60 characters in a row that also holds a description) but carried so a later
   * surface can answer "where is this from" without a second round trip.
   */
  path?: string | undefined;
}

/** A model Pi can offer for a session. A subset of Pi's `Model`, chosen for display. */
export interface ModelOption {
  provider: string;
  id: string;
  /** The human name, when Pi reports one. Falls back to `id` for display. */
  name?: string | undefined;
  /**
   * The model's accepted input modalities, as Pi reports them (`input: ["text", "image"]`).
   *
   * Carried because the alternative is guessing. A paste affordance offered on a text-only model fails at the provider
   * with an error the reader cannot act on, and this codebase's own rule is that a control appears only when the choice
   * is real (see `Composer.tsx` on the mode selector that was removed for the same reason).
   *
   * Absent means **unknown**, not "text only". Pi may not report it for every model, and treating absent as "no image
   * support" would hide the feature on a model that has it — so an absent value leaves the decision to the reader, and a
   * stated `["text"]` is what actually suppresses the control.
   */
  input?: ("text" | "image")[] | undefined;
  /**
   * Whether the model supports extended thinking.
   *
   * Displayed rather than acted on here: the authoritative constraint is
   * `get_available_thinking_levels` for the model (issue #2), because `reasoning: false` does not
   * by itself say WHICH levels are available.
   */
  reasoning?: boolean | undefined;
}

/** Commands the UI may send. A closed union — the UI cannot name an arbitrary operation. */
export type Control =
  | { kind: "boxProfile"; requestId: string; operation: BoxProfileOperation }
  | { kind: "list" }
  | {
      kind: "start";
      cwd?: string;
      name?: string;
      mode?: "sandboxed" | "direct";
    }
  /**
   * Re-spawn a session that FAILED, in the directory it already had (issue #11).
   *
   * A dedicated control rather than "stop then start", because those two are not the same request: the
   * reader is asking for *this* session to try again, not for a new one, and a client-side sequence would
   * leave the failed row in the rail beside its replacement. `previousError` is carried so the second
   * attempt does not erase the evidence of the first.
   *
   * Only a `failed` session can be retried. A running one is refused rather than restarted: a silent
   * restart is how a crash loop hides itself.
   */
  | { kind: "retry"; sessionId: string }
  /**
   * Send a prompt, with optional images.
   *
   * ## Why images travel on the prompt rather than as their own control
   *
   * An image is not a separate act — it is part of the message. Pi's RPC already models it that way
   * (`prompt` takes `images: ImageContent[]`), and a separate `attachImage` control would create a
   * window in which an uploaded image exists but belongs to no message: something to clean up on
   * abort, to expire, and to reconcile against a session that died mid-attach. There is no such
   * window here, because there is nothing to reconcile.
   *
   * ## Shape, and why it is not Pi's shape
   *
   * Pi wants `{ type: "image", data, mimeType }`. This is `{ mediaType, data }` — the same two facts
   * with a different spelling, chosen because `type` is already the discriminant of every record on
   * this wire and reusing it inside a payload makes the framing ambiguous to read and to log. The
   * supervisor maps one to the other at the single point where a command becomes Pi's stdin.
   *
   * `mediaType` is validated by the ORCHESTRATOR and never trusted from the client: an allow-list of
   * four types, a size cap, and a base64 shape check. The browser is not the authority on a limit —
   * the same argument `files.ts` makes for its 8 MB read cap.
   *
   * The message may be EMPTY when images are present. A screenshot with no words is a complete
   * instruction ("what is this?"), and Pi accepts an empty message with images because the image
   * itself is content. Without this, the composer would have to invent filler text.
   */
  | {
      kind: "prompt";
      sessionId: string;
      message: string;
      behavior?: "steer" | "followUp";
      images?: PromptImage[] | undefined;
    }
  /**
   * Empty Pi's message queue, optionally stopping the run.
   *
   * `andStop` is a flag rather than two controls because the two are always one gesture: Esc
   * stops the run *and* returns the queue to the composer. Splitting them would let a caller
   * abort while silently discarding what the user typed, which is the bug this exists to fix.
   *
   * The cleared texts come back in a `queue` event, so "what was removed" is reported rather
   * than guessed — the composer restores exactly that text, not a reconstruction of it.
   */
  | { kind: "clearQueue"; sessionId: string; andStop: boolean }
  | { kind: "abort"; sessionId: string }
  | { kind: "stop"; sessionId: string }
  | { kind: "rename"; sessionId: string; name: string }
  /**
   * Delete a session's transcript from disk (issue #150).
   *
   * The ONLY irreversible operation on the wire, so it is a distinct control rather than a flag on `stop`: stopping
   * still leaves the file, and conflating them would let a mistake be unrecoverable. Identified by PATH, not by
   * `sessionId`, because a session that is not running has no handle — and History lists sessions this process never
   * spawned.
   */
  | { kind: "deleteSession"; path: string }
  /**
   * Stop a live session and delete it in one operation.
   *
   * A separate control rather than two client-side sends: the reader asked to delete the session, and a stop that
   * fails must prevent deletion rather than leave a second gesture for them to discover. The orchestrator stops the
   * process (if any), waits for it to exit, and only then removes the transcript, sidecar and safely identified
   * scratch workspace. A stopped session can use this control too; it simply performs the deletion without a stop.
   */
  | { kind: "stopAndDeleteSession"; path: string }
  /** Change the model. Carries provider AND id because `set_model` requires both (PROTOCOL.md). */
  | { kind: "setModel"; sessionId: string; provider: string; modelId: string }
  /** Ask for the session's available models. Answered with `models` or `modelsError`. */
  | { kind: "listModels"; sessionId: string }
  /**
   * Ask which commands this session can be asked to run (issue #326). Answered with `commands` or `commandsError`.
   *
   * ## Why a verb and not a field on `LiveSession`
   *
   * The same reason `listModels` is one, plus a second that is specific to this list: it changes when Pi reads
   * resources or a session's configuration changes. Folding it into every session update would resend ~60 rows on
   * every Pi record, and the client can ask again when it needs a fresh list.
   *
   * ## Why it carries no filter
   *
   * Pi answers with the whole set it will run. Narrowing it on the wire (by source, by a prefix) would put a filter in
   * the orchestrator that the reader cannot see and Pi did not agree to; the composer filters a list it already holds,
   * which is a keystroke rather than a round trip.
   */
  | { kind: "listCommands"; sessionId: string }
  /** Change the thinking level. Only levels `listThinkingLevels` reported should be offered. */
  | { kind: "setThinkingLevel"; sessionId: string; level: string }
  /**
   * Compact this session's context now (issue #263).
   *
   * ## Why this is not `abort` and not a stop
   *
   * Compaction is work Pi does TO the context: the transcript keeps its messages, the session
   * stays live, and a retry or a queued turn can follow it. `agent_end` still does not settle
   * the session (C8), and this control must not change that.
   *
   * ## Why it takes no instructions
   *
   * Pi's `compact` accepts `customInstructions`, and this deliberately does not expose them: a
   * text field whose value changes a summary is a settings surface, and this slice is one
   * button. The wire shape stays open for a later control with a stated reason, rather than
   * smuggling a free string through this one now.
   *
   * A session with no live process is REFUSED with a stated reason rather than silently
   * ignored, and a second press while a compaction is outstanding is refused the same way —
   * both travel as the ordinary `error` event, which is the surface `setModel`'s refusal uses.
   *
   * ## `set_auto_compaction` is deliberately NOT here
   *
   * Pi offers the toggle, and this slice leaves it unexposed: an auto-compaction switch is a settings surface (where
   * does it live, what is its default, what happens to a run that is already compacting when it is turned off?) and
   * opening one to ship a button would be a different slice wearing this one's control. Recorded in the code so a
   * later reader sees a decision rather than an omission.
   */
  | { kind: "compact"; sessionId: string }
  /**
   * Report what is known about this session's toolset, and whether it is stale (issue #274).
   *
   * On demand rather than a field on `LiveSession`, for the reason `listModels` is: it is answered
   * by reading the filesystem, and a session update is broadcast on every record. Answered with
   * `toolset` or `toolsetError` — never with a silently empty answer, because "nothing to report"
   * and "the check failed" must not look alike (C14's family).
   */
  | { kind: "toolset"; sessionId: string }
  /**
   * Ask for the estimated context composition (system prompt / tools / conversation) of a session.
   * Answered with `contextComposition` or `contextCompositionError`.
   */
  | { kind: "contextComposition"; sessionId: string }
  /** Ask which thinking levels the CURRENT model supports. */
  | { kind: "listThinkingLevels"; sessionId: string }
  | { kind: "answerDialog"; sessionId: string; dialogId: string; answer: { value: string } | { confirmed: boolean } | { cancelled: true } }
  /**
   * List a session's working directory (issue #8).
   *
   * Paths are **relative to the session's cwd** and never absolute. That is not a convenience: the
   * orchestrator resolves each relative path and verifies the result is inside the cwd, so an
   * absolute path would mean the client and the boundary disagreed about what was being asked for.
   * The orchestrator refuses one outright rather than interpreting it (`files.ts`).
   *
   * `sessionId` rather than a bare path, because the confinement is per session: the root is that
   * session's cwd, so "which directory" is answered by "which session".
   */
  | { kind: "listFiles"; sessionId: string; path: string; includeHidden?: boolean }
  /** Read one text file, confined the same way. Answered with `file` or `fileError`. */
  | { kind: "readFile"; sessionId: string; path: string }
  /**
   * Select one path in the platform file manager (issue #255, ADR-0014).
   *
   * ## Why this is a separate kind and not a flag on `readFile`
   *
   * The two share a boundary — `sessionId` → `cwd`, then `resolveWithin` — and they differ in what they
   * are allowed to DO. `readFile` returns bytes; this asks the operating system to act on a path. A flag
   * would make one handler's authority depend on a boolean, which is the shape where the cheaper case
   * eventually inherits the wider authority. That argument is already written for `listPlaces` and it
   * applies identically here.
   *
   * Answered with no event on success (see `PROTOCOL_VERSION` v10 and ADR-0014 rule 6: a launch is not a
   * reveal, so there is no success to report) and with `osActionError` on a refusal.
   */
  | { kind: "reveal"; sessionId: string; path: string }
  /**
   * List the directories inside one of the chooser's places (issue #76, ADR-0012).
   *
   * ## Why this is a separate control from `listFiles`, and not a flag on it
   *
   * `listFiles` is scoped to a SESSION and confined to its `cwd`; that confinement is the whole of #8's
   * safety story. This asks a different question with a different boundary: "which directories are here"
   * for a path that no session owns yet, restricted to a fixed set of roots instead. Folding the two into
   * one control would mean one handler whose confinement depends on a flag — the shape where the weaker
   * check eventually wins.
   *
   * `path` is ABSOLUTE, which `listFiles` refuses, because there is no single root to be relative to. The
   * orchestrator resolves it and refuses anything outside the places (`places.ts`). `undefined` asks for the
   * places themselves, which is the first thing the sheet needs and is not a directory listing.
   */
  | { kind: "listPlaces"; path?: string | undefined; includeHidden?: boolean }
  /**
   * State the facts about this installation (issue #220).
   *
   * ## Why this exists beside `list`, which also carries them
   *
   * A page that returns to view must re-check whether it is stale (issue #213), and it used to do that by
   * sending `list` — which re-runs `discover()` over the whole session store. Measured on this machine: a
   * median of 329 ms of filesystem work per focus event, on 886 sessions, growing with the store.
   *
   * That work is not needed to answer the question being asked. The served UI identity comes from reading
   * `index.html` on disk, the protocol version is a constant, and the version comes from a package walk that
   * is already cached per process. So the question gets its own narrow control, and the UI's re-check asks
   * this instead of asking for everything.
   *
   * It is deliberately NOT a `list` flag: `list` is what refreshes history and the rail, and a flag would
   * make one handler's behaviour depend on a boolean — the shape where the cheaper path eventually answers
   * a question it was not asked.
   */
  | { kind: "install" }
  /**
   * Read the reader's preferences, as this installation's orchestrator holds them (issue #285).
   *
   * ## Why preferences are no longer the page's private business
   *
   * They were in `localStorage`, which a browser partitions **per origin** — and the desktop shell launches the
   * orchestrator with `--port 0`, so the origin is `http://127.0.0.1:51234` on Monday and `…:61802` on Tuesday.
   * Every preference was written to the right place and read back from an origin that had never seen it, so the
   * reader's chosen models, roster, rail and reading settings were lost on every launch, silently, with nothing
   * failing anywhere.
   *
   * The orchestrator has the property the origin lacks: it is the same *installation* whatever port it happens to
   * bind (ADR-0013 §4 keeps the port out of the shell's hands, so that cannot be fixed from the other end). Its
   * state root already exists for open sessions (#185), so preferences live beside them and follow the install.
   *
   * Sent rather than pushed: the whole map is small, and a client asks once when it connects.
   */
  | { kind: "getPrefs" }
  /**
   * Write the reader's preferences (issue #285).
   *
   * ## Why whole-value, not per-key
   *
   * A `setPrefs` carrying one key would make every write a chance for two surfaces to hold different halves of one
   * value — the panel is written from a drag, the roster from a broadcast, and a merge on the server would then have
   * to decide which of two versions of the SAME key wins. The map is a few kilobytes, a write is one file, and the
   * client already holds the whole map (see the `prefs` event), so the round trip that avoids is worth more than
   * the bytes it costs.
   *
   * `prefs` is REPLACED, not merged. A merge would make a deletion inexpressible: a key the client dropped would
   * come back from the server forever.
   *
   * ## What the orchestrator does with the values
   *
   * It does not read them, and that is deliberate: the validation each preference needs lives with the thing that
   * understands it (`model-scope.ts` knows what a model reference is; `prefs-store.ts` does not). What the
   * orchestrator enforces is only what stops a store from being damaged — the key shape, the per-value size, the
   * total size, and that a value is a string. Anything else is stored and returned verbatim, so a value written by a
   * newer build survives a downgrade and is judged by the code that understands it.
   */
  | { kind: "setPrefs"; prefs: Record<string, string> }
  | { kind: "resume"; path: string; mode?: "sandboxed" | "direct" };
/**
 * One image travelling on a prompt, from the UI to Pi.
 *
 * ## The type is the orchestrator's decision, not the browser's
 *
 * `mediaType` arrives from the client and is CHECKED where the bytes are forwarded, against an allow-list of the four
 * formats the transcript can also draw (PNG, JPEG, GIF, WebP). Three reasons it is not simply passed through:
 *
 *   1. Pi hands `mimeType` to a provider, and a `text/html` in that slot is a claim about content that the browser chose.
 *   2. The transcript renders a pasted image by the same allow-list, so an accepted-but-undrawable type would send
 *      something the sender cannot then see — an asymmetry that reads as a bug.
 *   3. SVG is excluded on purpose. It is the one image format that can carry script, and the file viewer already made
 *      that call; accepting one here would be a second, weaker decision about the same bytes.
 *
 * ## Size, and where the limit lives
 *
 * `MAX_PROMPT_IMAGE_BYTES` lives in the orchestrator beside the check that enforces it, not here, for the reason
 * `bytes.ts` records: the client must never decide what is acceptable, and a second copy of a number is a second thing
 * to keep in step. What the UI needs is not the number but the CONSEQUENCE, so the orchestrator answers a refusal with
 * a stated reason rather than a dropped frame.
 *
 * That distinction is load-bearing here in a way it is not for a file read. The transport's frame limit is 8 MB, and
 * base64 inflates by a third — so an image above roughly 6 MB raw does not merely fail a check, it exceeds the frame
 * and the socket closes with no reply at all. The UI therefore downscales before sending and refuses early, and the
 * orchestrator refuses anything that still arrives too large. Two limits, both stated, instead of one silent close.
 */
export interface PromptImage {
  /** `image/png`, `image/jpeg`, `image/gif` or `image/webp`. Anything else is refused, not coerced. */
  mediaType: string;
  /** Base64 payload, no `data:` prefix. */
  data: string;
}

/**
 * The agent keychain, as the launch left it (issue #269).
 *
 * The states are the probe's own (`keychain.ts`), not a boolean: `absent` and `locked` have different repairs,
 * and `unknown` exists so a broken probe cannot be presented as a healthy keychain.
 */
export interface AgentKeychainFacts {
  /** The keychain's path, so the reader can tell it from their login keychain's own prompt. */
  path: string;
  /** `unlocked` / `locked` / `absent` / `unknown`, from the probe's exit status rather than a guess. */
  state: "unlocked" | "locked" | "absent" | "unknown";
  /** One sentence: what produced that state. */
  detail: string;
  /** False when nothing was asked, because no provider key is resolved by a command (C13). */
  needed: boolean;
}

/**
 * Facts about the running installation, for the Settings surface (issue #58).
 *
 * These are things the browser cannot discover for itself — the orchestrator is a local process that
 * already knows them, and three of the four were previously printed ONLY to the terminal at startup,
 * so a user who closed that terminal could not answer "where are my sessions on disk?".
 */
export interface InstallFacts {
  /**
   * The orchestrator's own version, read from the `package.json` it was shipped in (ADR-0011).
   *
   * Never a constant in either codebase: it must report the artifact that is actually running, or
   * "is this the build with the fix?" cannot be answered from the process being asked.
   */
  version: string;
  /** Named Box profile status; absent on installations without Box setup support. */
  boxProfile?: BoxProfileFacts;
  sandboxSelection?: SandboxSelectionFacts;
  /** Where Pi's session files are discovered from. */
  sessionsRoot: string;
  /** The app-owned workspace used when a session is started without a directory (US-1). */
  workspaceRoot: string;
  /** The agent's credential/identity root. */
  agentRoot: string;
  /** True when Pi Central manages that root itself, rather than using an external one. */
  agentRootManaged: boolean;
  /**
   * The agent keychain's lock state, as the launch found it (issue #269).
   *
   * Optional, and — following the convention `ui` and `install` already set — **a new optional field is
   * deliberately not a protocol-version change**: an older orchestrator omits it and the surface renders
   * nothing rather than inventing a state.
   *
   * Why it travels at all: a locked keychain is invisible until a model call fails, which is exactly how the
   * reported "prompted indefinitely, one password is not enough" looked like a UI bug. After a reboot the
   * reader should be able to look at ONE place and see that the keychain is the reason sessions cannot think
   * (C13). `undefined` means the orchestrator does not report lock state, or has not asked yet — never "fine".
   */
  keychain?: AgentKeychainFacts | undefined;
  /** The last projection refresh; absent on installations that do not use a Box profile. */
  boxProjection?: BoxProjectionFacts | undefined;
  /**
   * The wire version the orchestrator speaks.
   *
   * Also carried on `hello`, and duplicated here deliberately: `hello` is consumed once by the
   * connection and never stored, while this surface must render the pair (orchestrator vs UI) from
   * the authoritative snapshot — including after a reconnect. Recovering it from `hello` would mean a
   * second piece of connection state kept in parallel with `store.ts`, which is exactly the split
   * this codebase avoids: everything the UI shows comes from an event (`store.ts`).
   */
  protocol: number;
  /**
   * The identity of the UI bundle this orchestrator is SERVING (issue #184).
   *
   * Optional, and **a new optional field is deliberately NOT a protocol-version change** — the same
   * convention `install` itself follows. An older orchestrator simply does not send it, and the UI
   * treats absence as "not reported", never as "different".
   *
   * What it is for: a page that outlives an update. An installed PWA window is focused rather than
   * reloaded when its dock icon is clicked, so the bundle in memory can be older than the one the
   * restarted orchestrator now serves. The page cannot discover that by looking at itself — its own
   * stamp is the old one, and everything it can *query* answers fresh. The orchestrator is the only
   * side that knows which bundle is on disk NOW, so it says so, and the UI compares that against the
   * identity it was loaded from. `undefined` when no UI is served (`--no-ui`).
   */
  ui?: ServedUiIdentity | undefined;
}

/**
 * Which bundle the orchestrator would serve to a fresh load.
 *
 * `entry` is the fingerprinted entry chunk named in `index.html` (`assets/index-<hash>.js`): its
 * name changes with its content, so two different builds can never share it. A page can read its
 * OWN entry from the document it was loaded from and compare — equal means the page is current,
 * different means it is stale, and neither answer can be produced by asking the page itself.
 */
export interface ServedUiIdentity {
  /** The fingerprinted entry-bundle path, e.g. `assets/index-D8opqHSQ.js`. */
  entry: string;
  /** When the served `index.html` was written (its mtime), ISO-formatted. */
  builtAt: string;
}

/**
 * A page of history plus the true total it was drawn from.
 *
 * Kept as a pair so a caller cannot accidentally present the page size as the total. The two
 * travel together for the same reason `{ sessions, total }` does in `registry.ts`.
 */
export interface HistoryPage {
  sessions: HistoricalSession[];
  /** Total session files on disk, which may exceed `sessions.length`. */
  total: number;
}

export type NoticeSeverity = "error" | "warning" | "info";

/** Closed set of notice causes, so a client can act without matching message prose. */
export type NoticeCode =
  | "bad-control"
  | "too-many-clients"
  | "discovery-failed"
  | "sandbox-choice-required"
  | "start-failed"
  | "no-such-session"
  | "resume-failed"
  | "retry-failed"
  | "image-refused"
  | "delete-blocked"
  | "delete-stop-failed"
  | "delete-still-running"
  | "delete-failed"
  | "delete-cleanup"
  | "operation-failed"
  | "internal-error"
  | "session-failed";

/**
 * How one session-level run ended, for completion consumers.
 *
 * Closed set: failed, aborted and truncated outcomes exist so clients do not mistake them for a successful
 * completion; OS delivery in this slice is only for `completed`.
 */
export type CompletionOutcome = "completed" | "truncated" | "aborted" | "failed";

/**
 * One finished agent task, detached from Pi's record names (ADR-0032 §5).
 *
 * Only the completion adapter reads Pi's `agent_settled`/`message_end` fields; the rest of the product consumes
 * this immutable value. `excerpt` is final-answer prose only, whitespace-collapsed and bounded to 200 UTF-8 bytes
 * (with an ellipsis when truncated).
 */
export interface SessionCompletion {
  completionId: string;
  sessionId: string;
  sessionName: string;
  cwd: string;
  outcome: CompletionOutcome;
  excerpt: string;
  finishedAt: number;
}

/** Events the UI may receive. `record` is untrusted and must be sanitized before render. */
export type Event =
  | { kind: "boxProfile"; requestId: string; outcome: BoxProfileOutcome }
  | { kind: "boxProfileFacts"; facts: BoxProfileFacts }
  /** `cwd` is where the profile was checked, which is the reader's folder only when they named one. */
  | { kind: "boxSetupReady"; profilePath: string; cwd: string; message?: string }
  | { kind: "sandboxSelection"; facts: SandboxSelectionFacts }
  | {
      kind: "snapshot";
      live: LiveSession[];
      history: HistoricalSession[];
      /**
       * Facts about the running installation (issue #58).
       *
       * Optional, and **a new optional field is deliberately NOT a protocol-version change**: a
       * receiver ignores a field it does not know, so an older UI meeting a newer orchestrator is
       * unaffected, and a newer UI meeting an older orchestrator renders "not reported" (the UI
       * handles the absent case rather than assuming it). `wire-surface.test.ts` fingerprints KINDS,
       * and this is the gap it documents — which is why the absent case is a tested state here
       * rather than an afterthought. The alternative, sending three new events, would have been a
       * breaking change to fix a cosmetic one.
       */
      install?: InstallFacts | undefined;
      /** True history total, as distinct from the length of `history`. */
      historyTotal: number;
      /**
       * The orchestrator's `$HOME`, for abbreviating paths in the UI.
       *
       * The browser cannot discover this: it is a local single-user tool talking to a process
       * that already knows the answer. Without it every path renders in full, so the rail loses
       * the `~/…` form that makes rows scannable.
       */
      home: string;
      /**
       * Where the orchestrator's own installation lives, if it could identify it (issue #25).
       *
       * Sent so the UI can warn LIVE, while a directory is being typed into the sheet — before any
       * session exists to carry the warning. `undefined` means the orchestrator could not identify
       * its own root, which is reported as unknown rather than as safe.
       */
      installationRoot?: string | undefined;
    }
  | { kind: "session"; session: LiveSession }
  | { kind: "record"; sessionId: string; record: PiRecord }
  /**
   * The models Pi can offer for a session, in response to `listModels`.
   *
   * A REQUEST-shaped event rather than part of `LiveSession`, and that is a deliberate choice:
   * the catalogue is hundreds of entries (426 measured across three providers), so folding it
   * into every session update would resend the whole list on each state refresh. It changes only
   * when the provider configuration does, so it is fetched on demand.
   *
   * `error` is present instead of `models` when Pi could not answer — never an empty list, which
   * would render as "this session has no models" when the truth is "the question failed".
   */
  | { kind: "models"; sessionId: string; models: ModelOption[] }
  | { kind: "modelsError"; sessionId: string; message: string }
  /**
   * The thinking levels the CURRENT model supports, in response to `listThinkingLevels`.
   *
   * Per-model rather than global: a model without extended thinking has fewer levels, so a list
   * fetched for one model can offer a level the next model cannot use.
   */
  | { kind: "thinkingLevels"; sessionId: string; levels: string[] }
  | { kind: "thinkingLevelsError"; sessionId: string; message: string }
  /**
   * The commands Pi reports for a session, in answer to `listCommands` (issue #326).
   *
   * Reported in Pi's own order — extensions first, then prompt templates, then skills — because that ordering is the one
   * Pi's terminal editor uses and a reader arriving from there should find the same shape. The picker groups by source of
   * origin within it and does not re-sort the whole list.
   *
   * An EMPTY list is a real answer: a session with no extensions, no prompt templates and no skills has no commands, and
   * that renders as an empty state naming the reason. It is not the same event as `commandsError`, which says the question
   * could not be answered at all (C14's family — the distinction `models`/`modelsError` already draws).
   */
  | { kind: "commands"; sessionId: string; commands: CommandOption[] }
  | { kind: "commandsError"; sessionId: string; message: string }
  /**
   * What Pi Central can honestly say about a session's toolset (issue #274), in answer to `toolset`.
   *
   * ## Why it is three-valued
   *
   * The acceptance criterion is that Pi Central "can state that a session's toolset is stale, or
   * states plainly that it cannot tell — it must not imply freshness it has not checked". Those are
   * different claims, so they are different values:
   *
   *   - `changed` — every watched location answered, and at least one is newer than the moment the
   *     session last loaded its resources. The session is missing something (or has something it
   *     should not);
   *   - `unchanged` — every watched location answered and none is newer. A claim about the watched
   *     locations only, which is why `watched` travels with it;
   *   - `unknown` — a location exists and could not be read, or the session's own resource set could
   *     not be listed. `unreadable` names what failed.
   *
   * `unchanged` is NOT "your session is current": extensions can be enabled from a path in someone
   * else's `settings.json`, MCP servers can arrive from an installed package, and neither is under
   * a directory this check can see. `unwatched` states that limit on the payload rather than
   * leaving it to documentation, so a surface cannot render "up to date" over a check that never
   * covered the question.
   */
  | { kind: "toolset"; sessionId: string; status: ToolsetStatus }
  /** The toolset could not be established at all. Distinct from `unknown` freshness, which is an answer. */
  | { kind: "toolsetError"; sessionId: string; message: string }
  /**
   * The estimated context composition, in answer to `contextComposition`.
   *
   * The parts are a heuristic split scaled to Pi's reported total; they are not separate measurements.
   */
  | { kind: "contextComposition"; sessionId: string; composition: ContextComposition }
  /** The composition could not be computed (no live session, or Pi could not read its messages). */
  | { kind: "contextCompositionError"; sessionId: string; message: string }
  /**
   * A session's EXISTING conversation, fetched when it starts or resumes.
   *
   * Separate from `record` on purpose. `record` is the live stream and is appended to; this is
   * the authoritative past and REPLACES what the client holds. Encoding both in one event would
   * make "append or replace?" undecidable from the payload, and a reconnect would then either
   * duplicate the conversation or lose the newest turn.
   */
  | { kind: "transcript"; sessionId: string; messages: unknown[] }
  /**
   * The conversation could not be read.
   *
   * A distinct event rather than an empty `transcript`, because the two mean opposite things: an
   * empty conversation is a fact about the session, and a failed read is a fact about the attempt.
   * Collapsing them made the UI show "Loading this session's history…" forever, which is a claim
   * that something is still in progress when nothing is.
   */
  | { kind: "transcriptError"; sessionId: string; message: string }
  | { kind: "history"; history: HistoricalSession[]; total: number }
  /**
   * A transcript was deleted from disk (issue #150), so every surface must drop it.
   *
   * A distinct event rather than inferring from the `history` + `snapshot` pair that follows a delete. Those two say
   * "here is the store now" and "here are the live sessions", and a client cannot tell a deleted session from one that
   * simply scrolled out of the discovered page — the roster is `localStorage` and keeps its own list, so it needs to be
   * TOLD what was removed. Reported as: *"when deleting a transcript, it is not removed from the rail"*.
   *
   * `path` is the session file, which is the durable identity every surface keys on (ADR-0004).
   */
  | { kind: "deleted"; path: string }
  /**
   * The session's CURRENT message queue, in full.
   *
   * A whole-list event rather than a delta, for the same reason `transcript` replaces rather than
   * appends: Pi already reports the entire queue on every `queue_update`, so a delta encoding
   * would mean reconstructing state the source hands over complete. It is also what makes
   * `clearQueue` reportable — the emptied queue arrives as `{ steering: [], followUp: [] }`
   * *and* the cleared texts are read from the same structure, so "nothing is queued" and "this is
   * what was queued" cannot disagree.
   *
   * `LiveSession.pending` remains the count (it is what the rail shows); this is the texts. The
   * two can legitimately differ after a reconnect, which is why the composer falls back to the
   * count rather than inventing text it never received.
   */
  | { kind: "queue"; sessionId: string; steering: string[]; followUp: string[] }
  /**
   * What `clearQueue` removed, so the composer can give it back (issue #3).
   *
   * Deliberately NOT the `queue` event with the cleared contents: Pi empties its queue as part of
   * clearing it, so the emptied `queue` arrives first and these texts would overwrite it — the
   * queue would then appear to still hold the messages just removed. The cleared texts belong to
   * the composer's draft, which is a different place, so they are a different event.
   */
  | { kind: "queueCleared"; sessionId: string; steering: string[]; followUp: string[] }
  /**
   * A directory listing, in response to `listFiles` (issue #8).
   *
   * `path` is echoed so the client can tell WHICH request this answers after a rapid series of
   * expansions — without it, a slow listing for one directory could be rendered under another's
   * heading, which is the class of bug that shows stale content as current.
   */
  | { kind: "files"; sessionId: string; path: string; entries: FileEntry[]; truncated: boolean }
  /**
   * A file's contents, in response to `readFile`.
   *
   * Text, and **untrusted**: it is displayed inert, never rendered as markup (ADR-0006).
   */
  /**
   * A file's contents, as either text or an image (issue #106).
   *
   * A discriminated union rather than optional fields, so a client that only knows about `text` fails
   * to compile rather than rendering an empty pane for an image.
   *
   * An image carries **base64** data and a type the ORCHESTRATOR decided from the bytes. Base64 rather
   * than a binary frame: this envelope is JSON, and the alternative is a second message shape for the
   * same request. The 33% inflation is bounded by the 8 MB image cap.
   */
  | {
      kind: "file";
      sessionId: string;
      path: string;
      bytes: number;
      content: { kind: "text"; text: string } | { kind: "image"; type: string; base64: string };
    }
  /**
   * A file request was refused.
   *
   * A distinct event from an empty listing, for the same reason `transcriptError` is distinct from
   * an empty transcript: "this directory is empty" and "this directory could not be read" are
   * opposite facts, and collapsing them made the UI assert something false. `reason` is a closed set
   * so the client must handle each case rather than print prose the orchestrator chose.
   *
   * `request` says WHICH question failed. Without it the client would have to guess from whichever
   * cache happened to be pending, and two requests for the same path (a listing and a read) would
   * make that guess a coin flip — with the failure then recorded against the wrong one.
   */
  | { kind: "fileError"; sessionId: string; path: string; request: "list" | "read"; reason: FileErrorReason; code?: string | undefined; message: string }
  /**
   * An OS action was refused (issue #255, ADR-0014).
   *
   * ## Why a new kind rather than `fileError`
   *
   * `fileError` carries `request: "list" | "read"`, and the client routes by that field into a cache:
   * `list` → `filesFailed`, `read` → `fileFailed`. A reveal refusal belongs to **no cache** — it is a
   * statement about an attempt, not about what is known — so reusing `fileError` would either add a third
   * cache that does not exist or write the refusal into the wrong one, which is the exact defect `request`
   * was introduced to prevent.
   *
   * `action` names which OS action was refused. It is one value today and is a field rather than an
   * implicit "reveal" because ADR-0014 makes a second action a new decision with its own event shape; a
   * client that already switches on `action` will not silently misread it.
   */
  | {
      kind: "osActionError";
      action: OsActionKind;
      sessionId: string;
      path: string;
      reason: OsActionFailureReason;
      code?: string | undefined;
      message: string;
    }
  /**
   * A structured notice: a failure or warning the client can present without parsing prose.
   *
   * `error` remains below for local connection and malformed-envelope failures. New orchestrator
   * refusals travel here so severity, a closed code and the operation can be read directly; peers
   * must use the same protocol version.
   */
  | {
      kind: "notice";
      code: NoticeCode;
      severity: NoticeSeverity;
      message: string;
      sessionId?: string | undefined;
      operation?: string | undefined;
      retryable?: boolean | undefined;
    }
  | { kind: "error"; message: string; sessionId?: string | undefined }
  /**
   * The roots the directory chooser offers, in display order (issue #76, ADR-0012).
   *
   * A ROOT THAT DOES NOT EXIST IS SENT, with `exists: false`. Hiding it would read as "Pi Central does not
   * know where your code is" — a different and worse claim than "this machine has no `~/Projects`", which is
   * what is true and is what the row says.
   */
  | { kind: "places"; places: PlaceInfo[]; home: string }
  /**
   * The directories inside one place path, in response to `listPlaces`.
   *
   * `path` is echoed so the client can tell WHICH request this answers — the same reason `files` carries it,
   * and the same bug it prevents: a slow listing rendered under another directory's heading.
   */
  | { kind: "placeListing"; path: string; listing: PlaceListingInfo }
  /**
   * A place request was refused.
   *
   * A distinct event from an empty `placeListing`, for the reason `transcriptError` is distinct from an empty
   * transcript: "this directory has no subdirectories" and "this directory could not be read" are opposite
   * facts, and rendering one as the other sends the reader to the wrong fix.
   */
  | { kind: "placeError"; path: string | undefined; reason: FileErrorReason; code?: string | undefined; message: string }
  /**
   * Facts about this installation, in answer to `install` (issue #220).
   *
   * Carries the SAME `InstallFacts` a snapshot does, from the same code path, so the two cannot disagree about
   * which bundle is being served or which protocol both halves speak.
   *
   * **It carries no session data, and it must stay that narrow.** C14 makes a snapshot authoritative and
   * replacing; this event replaces nothing, because a client that folds it into its state would otherwise be
   * able to lose a transcript to a message about the version of a folder. What it is for is the comparison the
   * page cannot make alone: its own bundle against the one on disk now.
   */
  | { kind: "installFacts"; install: InstallFacts }
  /**
   * The reader's preferences, as this installation holds them (issue #285).
   *
   * A whole-map event, and deliberately NOT part of `snapshot`. A snapshot is authoritative about LIVE STATE and
   * REPLACES it wholesale (C14); folding preferences in would make a message about sessions also an author of the
   * reader's settings, and a snapshot arriving after a delete could then rewrite them. Two kinds of state, two
   * carriers.
   *
   * It is also the honest answer to a question with three possible outcomes:
   *
   *   - the event, when the store answered. An EMPTY map is a real answer ("nothing has been stored yet") and is
   *     how a first run is expressed.
   *   - `prefsError` (`unsupported`), against an orchestrator that predates this kind. The page then keeps using
   *     `localStorage` — the behaviour before this existed — rather than pretending it has somewhere better.
   *   - `prefsError` (anything else), when the store could not be read. Distinct from an empty map for the reason
   *     C14 gives about a transcript: "you have no preferences" and "I could not look" are opposite facts.
   */
  | { kind: "prefs"; prefs: Record<string, string> }
  /** Preferences could not be read, or this peer has no such feature. See the `prefs` event. */
  | { kind: "prefsError"; reason: PrefsErrorReason; message: string }
  /**
   * One agent task finished (v23).
   *
   * Deliberately a separate event from `notice`: an in-app notice is a failure or warning the reader must
   * see, while completion drives the operating-system notification adapter and never enters the notice stack.
   * The internal `SessionCompletion` contract is the only shape a client consumes; Pi's own completion
   * records stop at the orchestrator adapter.
   */
  | { kind: "completion"; completion: SessionCompletion };

/**
 * The OS actions a client may ask for (ADR-0014).
 *
 * One member on purpose. ADR-0014 decides `reveal` and refuses `open` with a reason, so a second arm here
 * is a new record rather than a new case: the union is where that has to be argued.
 */
export type OsActionKind = "reveal";

/**
 * Why an OS action was refused. Mirrors `OsActionFailure` in the orchestrator's `os-actions.ts`.
 *
 * `FileErrorReason` plus the platform: every refusal a path can produce keeps its existing reason and
 * meaning, because the action reuses `resolveWithin` rather than implementing its own confinement.
 */
export type OsActionFailureReason = FileErrorReason | "unsupported-platform";

/** One entry in a directory listing. Metadata only: a listing never reads file contents. */
export interface FileEntry {
  name: string;
  kind: "file" | "directory" | "symlink" | "other";
  /**
   * For a symlink, what it points at (`stat`, following the link), or `missing` when it dangles.
   *
   * `kind` stays `symlink` — the entry *is* a link, and calling it a directory would hide that
   * following it may leave the root. This only tells the UI whether the link can be entered.
   */
  linkTarget?: "file" | "directory" | "other" | "missing" | undefined;
  /** Size in bytes, for regular files only. */
  size?: number | undefined;
  /**
   * Modification time in ms, for regular files and directories.
   *
   * Carried so the client can tell that a directory it already holds has MOVED, without a second
   * read to find out (see `staleDirectories`). The alternative — polling every loaded directory on a
   * timer and comparing entry names — cannot see a file edited in place, and costs the read anyway.
   *
   * Optional, and adding it is deliberately NOT a protocol-version change: a receiver that ignores
   * it still gets a correct (if staler) tree, and an orchestrator that omits it still gets re-reads
   * on age alone. Millisecond resolution because two writes inside one second are exactly the case a
   * reader notices (a file created, then immediately appended to).
   */
  mtimeMs?: number | undefined;
  hidden: boolean;
  /** `lstat` failed: the entry exists but its type could not be established. */
  unreadable?: boolean | undefined;
}

/**
 * Why a file request was refused. Mirrors `FileFailure` in the orchestrator's `files.ts`.
 *
 * A closed union rather than a string, so the client cannot silently ignore a new reason: adding one
 * here is a compile error at every handler that switches on it.
 */
export type FileErrorReason =
  | "absolute-path"
  | "escapes-cwd"
  /** Not a usable path: a NUL byte, or a non-string. Malformed input, not a boundary violation. */
  | "invalid-path"
  | "not-a-directory"
  | "is-directory"
  | "too-large"
  | "binary"
  | "not-found"
  | "permission"
  | "unreadable";

/**
 * Why the reader's preferences could not be read (issue #285).
 *
 * Three causes with three different repairs, which is why they are three values rather than one message:
 *
 *   - `unsupported` — the peer predates the feature. Nothing is broken; the page keeps its per-origin store.
 *   - `unreadable` — the file is there and could not be read. A permissions problem, or a volume that is not mounted.
 *   - `corrupt` — the file is there, readable, and not a preferences document. The orchestrator reports this rather
 *     than answering with an empty map, because an empty map means "you have never chosen anything" and that would be
 *     a false statement about the reader's own settings.
 */
export type PrefsErrorReason = "unsupported" | "unreadable" | "corrupt";

/** One root the directory chooser offers (issue #76). */
export interface PlaceInfo {
  /** Stable across machines; what the client round-trips. */
  id: string;
  /** A root's own name — `Home`, `git` — never a path. */
  label: string;
  /** The absolute path, for display and for the first request. */
  path: string;
  /** False when the directory is not on this machine. Sent anyway; see the `places` event. */
  exists: boolean;
}

/**
 * One directory in a place listing. NO files (ADR-0012) — but enough metadata to find one quickly.
 *
 * `mtimeMs` and `isEmpty` were added after a screenshot review: a list of bare names gives no way to find "the project
 * I made yesterday" among forty, and no way to sort by anything but the alphabet. They are still metadata ABOUT
 * directories, which is what ADR-0012 permits; what it forbids is file contents.
 */
export interface PlaceEntryInfo {
  name: string;
  /** Absolute, so a click needs no re-derivation on the client. */
  path: string;
  /** When the directory last changed, in ms. Sortable, and renderable as a relative age. */
  mtimeMs: number;
  /** True when the directory holds nothing — so a reader does not descend into a dead end. */
  isEmpty: boolean;
}

/** A place listing as it travels (issue #76). */
export interface PlaceListingInfo {
  /** The directory as resolved by the orchestrator, which is what a session would be started in. */
  path: string;
  /** How this path reads as `~/git/project`, for the sheet's crumb. */
  abbreviated: string;
  /** The name of the directory itself, for the crumb's last segment. */
  name: string;
  /**
   * The parent to ascend to, or `undefined` at a root.
   *
   * Computed by the orchestrator rather than by the client string-slicing a path: only the side that knows the
   * places can say whether going up would leave them, and a client that guessed would offer an "up" that the
   * next request refuses.
   */
  parent?: string | undefined;
  entries: PlaceEntryInfo[];
  /** True when the directory held more subdirectories than the cap. */
  truncated: boolean;
}

/**
 * The wire version, checked by BOTH sides on `hello`.
 *
 * **Bump this whenever a Control or Event kind is added, removed, or renamed.** That is the whole
 * point of the handshake: adding a kind is a protocol change, and it is exactly the case where
 * nobody remembers to bump, because nothing local fails — the author's UI and orchestrator are the
 * same commit. The failure appears later, on someone else's machine, as an unrelated-looking
 * `unknown kind` from a connection that reported itself compatible.
 *
 * That is not hypothetical: issue #8 added five kinds without a bump, and the symptom was
 * `bad control: unknown kind 'listFiles'` against a v1 orchestrator that had said `hello`.
 *
 * Enforced by `test/wire-surface.test.ts`, which pins the kind set against this number in both
 * directions — so the surface and the version cannot move independently.
 *
 * 1 → 2: `listFiles`, `readFile`, `files`, `file`, `fileError` (issue #8).
 * 2 → 3: the `file` event's payload became a discriminated union of text and image, so a v2
 *        client would read `text` off a message that no longer has it (issue #106). A FIELD
 *        change is exactly what the kind fingerprint cannot see — this one was caught by a
 *        type error at the one call site that read `text`, which is the backstop the
 *        fingerprint documents.
 */
/**
 * v4 (issue #11): the `retry` control, and `LiveSession.previousError`.
 *
 * Bumped rather than slipped in: a v3 orchestrator would receive `retry`, ignore it as unknown, and the
 * reader would press a button that does nothing — which is exactly what the handshake exists to catch.
 *
 * v5: `prompt` carries optional `images`, and `ModelOption` carries `input`.
 *
 * Bumped for two different reasons at once, and both are worth naming because only one of them is
 * caught by the kind fingerprint:
 *
 *   - `ModelOption.input` is an ADDED FIELD on an existing event, which the fingerprint cannot see (it
 *     records kinds, not bodies). A v4 UI against a v5 orchestrator would simply not offer the paste
 *     affordance; a v5 UI against a v4 orchestrator would offer it and every paste would arrive as a
 *     prompt with no image, with the model answering "I don't see any image" and no error anywhere.
 *     That silent half is why the bump is not optional.
 *   - `Control.prompt` gains an optional field rather than a new kind, so `packages/protocol/test/
 *     wire-surface.test.ts` will NOT fail for it either. Relying on that test alone would have shipped
 *     a v5 client against a v4 orchestrator that drops `images` on the floor.
 *
 * A refused image is reported as an `error` event with a stated reason, never a dropped frame: the
 * transport's 8 MB limit would otherwise close the socket for a shape the client could have avoided.
 *
 * v6 (issue #150): the `deleteSession` control.
 *
 * A new KIND, so this one IS caught by `wire-surface.test.ts` — and it needs the bump regardless, because a v5
 * orchestrator receiving it would answer `bad control: unknown kind 'deleteSession'`. For a control whose whole
 * purpose is removing a file, "the button appeared to work and nothing happened" and "the button is not offered" are
 * very different outcomes, and only the second is acceptable.
 *
 * Note what `DELETE_SINCE_PROTOCOL` is for on top of this: a 0.8.0 UI *built from files* can be talking to an older
 * in-memory orchestrator in a dev checkout, where the version skew check is the only warning available.
 *
 * v8 (issue #76, ADR-0012): the `listPlaces` control, and the `places` / `placeListing` / `placeError` events.
 *
 * Four new KINDS, so `wire-surface.test.ts` catches this one — and the bump is not optional regardless: a v7
 * orchestrator receiving `listPlaces` would answer `bad control: unknown kind 'listPlaces'`, and the sheet would
 * silently offer no places at all, which looks exactly like a machine with no directories on it.
 *
 * v9 (issue #220): the `install` control and the `installFacts` event.
 *
 * Two new KINDS, so the fingerprint catches this one. The consequence of a missed bump is specific and would be
 * nasty: the UI's return-to-view re-check asks `install` on every focus, so against a v8 orchestrator it would
 * answer `bad control: unknown kind 'install'` and the error strip would fill up with one row per alt-tab. The UI
 * gates the send on `supportsInstall` for exactly that reason, and the refusal is not the fallback — the silence
 * is.
 *
 * v10 (issue #255, ADR-0014): the `reveal` control and the `osActionError` event.
 *
 * Two new KINDS, so the fingerprint catches this one. The bump is not optional regardless: a v9 orchestrator
 * receiving `reveal` would answer `bad control: unknown kind 'reveal'`, and the tree's control would look broken
 * rather than unsupported. The asymmetry is why the UI gates the send on `supportsReveal` — but gating alone would
 * leave a reader with a control that does nothing, so the refusal is also stated.
 *
 * v11 (issue #263): the `compact` control, and `LiveSession.compacting`.
 *
 * The control is a new KIND, so `wire-surface.test.ts` catches this one. The bump is not optional: a v10 orchestrator
 * receiving `compact` would answer `bad control: unknown kind 'compact'`, which reads as a broken button rather than
 * as a version skew. `compacting` is an ADDED FIELD that the fingerprint cannot see — a v10 UI talking to a v11
 * orchestrator simply ignores it, and a v11 UI talking to v10 would never offer the control in the first place
 * because `supportsCompact` gates it.
 *
 * v12 (issue #274, ADR-0015): the `reload` and `toolset` controls, and the `toolset` / `toolsetError`
 * events. (The `reload` control was removed again in v19 — see ADR-0029; the `toolset` pair remains.)
 *
 * Four new KINDS, so `wire-surface.test.ts` catches this one, and the bump is not optional anyway: a v11
 * orchestrator receiving `reload` would answer `bad control: unknown kind 'reload'`, which reads as a broken
 * button rather than as a version skew. `LiveSession.reloading` is an ADDED FIELD the fingerprint cannot see —
 * ignored by an older receiver, and only ever sent by an orchestrator whose `supportsReload` already gated the
 * control on the sender's side.
 *
 * v14 (issue #326): the `commands` / `commandsError` controls, so the prompt field can offer a session's
 * slash commands as they are typed.
 *
 * Two new KINDS, so `wire-surface.test.ts` catches this one. A v13 orchestrator receiving `commands` would
 * answer `bad control: unknown kind 'commands'`, which reads as a broken autocomplete rather than a version
 * skew — and the UI gates the send on the peer's version so an older orchestrator is never asked.
 *
 * v15–v17 (issue #310, ADR-0021): named Box profiles. The `boxProfile` control, the `boxProfile` /
 * `boxProfileFacts` / `boxSetupReady` events, and `InstallFacts.sandboxSelection`. Recorded as one range
 * rather than three paragraphs because they shipped as one slice and are bumped together below.
 *
 * v18: this merge. Main had taken 14 for `commands` while this branch had already taken 14–17 for the Box
 * product wiring, so both could not be 14. The Box slice keeps its SURFACE and moves its NUMBER to 15–17's
 * successor: 18. Nothing about either half's behaviour changes — only the numbers two halves compare.
 *
 * v20: the `contextComposition` control and its two events, plus `LiveSession.contextTokens` / `contextWindow` and
 * `contextComposition`. The meter's hover card needs the token split alongside the percentage; Pi exposes only one
 * total over RPC, so the orchestrator asks for the messages on demand and splits that estimate against the reported
 * total.
 *
 * v19 (ADR-0029): the `reload` control and `LiveSession.reloading` are removed. Reloading required Pi Central to
 * provision a custom Pi extension, which is not available to every user (and not at all inside a Box session), so
 * Pi Central no longer offers it or ships any custom extension. The `toolset` staleness check remains.
 * v13 (issue #285): the `getPrefs` / `setPrefs` controls and the `prefs` / `prefsError` events.
 *
 * Four new KINDS, so `wire-surface.test.ts` catches this one — and the bump is not optional regardless. A v12
 * orchestrator receiving `setPrefs` would answer `bad control: unknown kind 'setPrefs'`, which is a symptom rather
 * than a version skew, and the reader's preferences are exactly the case where silence is worst: the write appears to
 * work and the next launch finds nothing, which IS the defect this version exists to remove. So the page asks the
 * peer's version first and keeps its old per-origin store when the answer is "no" (`supportsPrefs`).
 *
 * v21: the `stopAndDeleteSession` control. A new KIND, so this bump is caught by the wire fingerprint; the UI gates
 * the combined action on `supportsStopAndDelete` so an older orchestrator keeps the separate Stop/Delete path
 * instead of receiving an unknown kind.
 *
 * v22: the structured `notice` event. A new KIND, so the wire fingerprint requires this bump. The legacy
 * `error` event remains for local connection and malformed-envelope failures; new orchestrator
 * failures carry a closed
 * `code`, `severity`, optional `sessionId`/`operation` and `retryable` so the UI can present them as notices.
 * Protocol versions are matched exactly: a UI and orchestrator on different versions must be reloaded or restarted.
 *
 * v23: the `completion` event carrying the internal `SessionCompletion` contract. A new KIND (the fingerprint
 * requires the bump). It is not a `notice` and never enters the notice stack; clients ignore unknown fields they
 * do not need, and strict version matching still makes a mismatched peer reload or restart.
 */
export const PROTOCOL_VERSION = 23 as const;

/**
 * The first protocol version that understands the `retry` control (issue #11).
 *
 * A separate constant from `PROTOCOL_VERSION` because it answers a different question. The version says
 * "these halves match"; this says "this particular control exists". Without it, a UI one version ahead of its
 * orchestrator draws a **Retry** button, the reader presses it, and they get
 * `bad control: unknown kind 'retry'` — a symptom rather than a reason, from a connection that had already
 * detected the skew.
 *
 * Observed exactly that way: the orchestrator was still running the pre-#11 module while `packages/ui/dist`
 * on disk had been rebuilt from the new branch. The UI is served as FILES, so a rebuild reaches a running
 * orchestrator immediately — the module in memory does not.
 */
export const RETRY_SINCE_PROTOCOL = 4;

/** Whether a peer speaking `protocol` can be asked to retry a session. */
/**
 * The first protocol version that understands the `deleteSession` control (issue #150).
 *
 * The same reasoning as `RETRY_SINCE_PROTOCOL`, and it matters more here: a UI that offers Delete against an
 * orchestrator that predates it would send an unknown kind and show `bad control: unknown kind 'deleteSession'` — for
 * the one action that must never appear to half-work. The control is withheld instead, and the rail says nothing
 * rather than promising something it cannot do.
 */
export const DELETE_SINCE_PROTOCOL = 6;

/**
 * The first protocol version that understands the directory chooser's controls (issue #76).
 *
 * The same reasoning as `DELETE_SINCE_PROTOCOL`, with a milder consequence: a UI that offered places against an
 * orchestrator that predates them would show a pane that is permanently empty, which reads as "there is nothing
 * here" rather than as "you are running two versions". The pane is withheld instead, and the sheet stays the
 * text input it was.
 */
export const PLACES_SINCE_PROTOCOL = 8;

/** Whether a peer speaking `protocol` can list the chooser's places. */
export function supportsPlaces(protocol: number | undefined): boolean {
  return protocol === undefined ? true : protocol >= PLACES_SINCE_PROTOCOL;
}


/**
 * The first protocol version that understands the `install` control (issue #220).
 *
 * The same reasoning as `PLACES_SINCE_PROTOCOL`, with a consequence that would be worse: this control is sent by a
 * background re-check on every focus, so an unsupported send does not fail one gesture — it produces an error event
 * per alt-tab, and the reader would be looking at a strip full of `bad control: unknown kind 'install'` for a page
 * that is perfectly current. Asking a peer that cannot answer is skipped instead.
 */
export const INSTALL_FACTS_SINCE_PROTOCOL = 9;

/** Whether a peer speaking `protocol` can be asked to state its installation facts. */
export function supportsInstall(protocol: number | undefined): boolean {
  // `undefined` is "not reported yet", not "old" — the same convention `supportsRetry` documents.
  return protocol === undefined ? true : protocol >= INSTALL_FACTS_SINCE_PROTOCOL;
}

/**
 * The first protocol version that understands the `reveal` control (issue #255, ADR-0014).
 *
 * The same reasoning as `INSTALL_FACTS_SINCE_PROTOCOL`, with a consequence of its own: an unsupported send
 * answers `bad control: unknown kind 'reveal'`, which reads as a broken control rather than as a version skew.
 * The tree withholds the control instead — and, because a withheld control is indistinguishable from a missing
 * feature, `docs/ROADMAP.md` records that the capability is delegated to the OS rather than rendered.
 */
export const REVEAL_SINCE_PROTOCOL = 10;

/**
 * The first protocol version that understands the `compact` control (issue #263).
 *
 * The same reasoning as `REVEAL_SINCE_PROTOCOL`: an unsupported send answers `bad control: unknown kind 'compact'`,
 * which is a symptom rather than a version skew. The control is withheld instead, so the reader is not shown a
 * button that cannot work.
 */
export const COMPACT_SINCE_PROTOCOL = 11;

/** Whether a peer speaking `protocol` can be asked to compact a session's context. */
export function supportsCompact(protocol: number | undefined): boolean {
  // `undefined` is "not reported yet", not "old" — the same convention `supportsRetry` documents.
  return protocol === undefined ? true : protocol >= COMPACT_SINCE_PROTOCOL;
}

/**
 * The first protocol version that understands the `toolset` question and its `toolset` / `toolsetError` events
 * (issue #274). The `reload` control that arrived in the same version was removed in v19 (ADR-0029).
 */
export const TOOLSET_SINCE_PROTOCOL = 12;

/**
 * The first protocol version that understands the `listCommands` control and the `commands` pair (issue #326).
 *
 * Three new KINDS, so `wire-surface.test.ts` catches this one. The bump is not optional regardless: a v13 orchestrator
 * receiving `listCommands` would answer `bad control: unknown kind 'listCommands'`, and the reader would see an empty
 * command list on a session that has forty commands — a symptom that reads as "there are none" rather than as a version
 * skew. The page withholds the picker and says why instead (`supportsCommands`).
 */
export const COMMANDS_SINCE_PROTOCOL = 14;

/** Whether a peer speaking `protocol` can be asked which commands a session can run. */
export function supportsCommands(protocol: number | undefined): boolean {
  // `undefined` is "not reported yet", not "old" — the same convention `supportsRetry` documents.
  return protocol === undefined ? true : protocol >= COMMANDS_SINCE_PROTOCOL;
}

/** Whether a peer speaking `protocol` can be asked about a session's toolset. */
export function supportsToolset(protocol: number | undefined): boolean {
  // `undefined` is "not reported yet", not "old" — the same convention `supportsRetry` documents.
  return protocol === undefined ? true : protocol >= TOOLSET_SINCE_PROTOCOL;
}

/**
 * The first protocol version that understands the `contextComposition` question and its events, plus
 * `LiveSession.contextTokens` and `contextWindow`.
 *
 * The `contextComposition` kinds are new wire kinds (v20), and the two `LiveSession` fields are optional additions
 * that an older receiver ignores. The UI gates the hover request on this version; without the gate an older
 * orchestrator would answer `bad control: unknown kind 'contextComposition'` on every hover.
 */
export const CONTEXT_COMPOSITION_SINCE_PROTOCOL = 20;

/** Whether a peer speaking `protocol` can be asked for a session's context composition. */
export function supportsContextComposition(protocol: number | undefined): boolean {
  return protocol === undefined ? true : protocol >= CONTEXT_COMPOSITION_SINCE_PROTOCOL;
}

/**
 * The first protocol version that understands the preferences pair (issue #285).
 *
 * The same reasoning as `TOOLSET_SINCE_PROTOCOL`, with a consequence of its own: the fallback is not "the control is
 * withheld", because the reader's preferences must be remembered somewhere. A page that cannot store them on the
 * installation keeps them in `localStorage`, per origin, exactly as it did before — and `docs/PROTOCOL.md` states
 * that divergence rather than leaving it to be discovered on the second launch.
 */
export const PREFS_SINCE_PROTOCOL = 13;

/** Whether a peer speaking `protocol` keeps the reader's preferences in the installation rather than per origin. */
export function supportsPrefs(protocol: number | undefined): boolean {
  // `undefined` is "not reported yet", not "old" — the same convention `supportsRetry` documents. Here that means a
  // page asks once on connect and is answered from the handshake, rather than never asking.
  return protocol === undefined ? true : protocol >= PREFS_SINCE_PROTOCOL;
}

/** Whether a peer speaking `protocol` can be asked to reveal a path in the file manager. */
export function supportsReveal(protocol: number | undefined): boolean {
  // `undefined` is "not reported yet", not "old" — the same convention `supportsRetry` documents.
  return protocol === undefined ? true : protocol >= REVEAL_SINCE_PROTOCOL;
}

/** Whether a peer speaking `protocol` can be asked to delete a session. */
export function supportsDelete(protocol: number | undefined): boolean {
  // `undefined` is "not reported yet", not "old" — the same convention `supportsRetry` documents.
  return protocol === undefined ? true : protocol >= DELETE_SINCE_PROTOCOL;
}

/**
 * The first protocol version that understands the combined stop-and-delete control.
 *
 * The same reasoning as `DELETE_SINCE_PROTOCOL`: offering the action against an older orchestrator would send an
 * unknown kind for the one operation that must never appear to half-work, so the UI keeps the existing separate
 * Stop/Delete controls until the peer advertises this version.
 */
export const STOP_AND_DELETE_SINCE_PROTOCOL = 21;

/** Whether a peer speaking `protocol` can stop and delete a session in one operation. */
export function supportsStopAndDelete(protocol: number | undefined): boolean {
  return protocol === undefined ? true : protocol >= STOP_AND_DELETE_SINCE_PROTOCOL;
}

export function supportsRetry(protocol: number | undefined): boolean {
  // `undefined` is "not reported yet", not "old": the snapshot carries this, so an unknown answer means the
  // handshake has not finished. Assuming otherwise would hide the control during every load.
  return protocol === undefined ? true : protocol >= RETRY_SINCE_PROTOCOL;
}

export interface Hello {
  kind: "hello";
  protocol: typeof PROTOCOL_VERSION;
}

/**
 * What an `orchestrator→client` envelope may carry.
 *
 * `hello` is a member even though it is not an `Event`: it is a preamble rather than state,
 * but it must travel in the same envelope so a client parses exactly one shape. Sending it
 * unwrapped made the client's reader handle two shapes, which is how the transport's first
 * tests failed.
 */
export type ServerPayload = Event | Hello;

/**
 * Envelope for anything crossing the socket. `dir` makes the trust direction explicit and
 * machine-checkable rather than implied by message shape.
 */
export type Envelope =
  | { dir: "client→orchestrator"; protocol: typeof PROTOCOL_VERSION; payload: Control }
  | { dir: "orchestrator→client"; protocol: typeof PROTOCOL_VERSION; payload: ServerPayload };
