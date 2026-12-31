/**
 * The application shell.
 *
 * Holds the connection, the reducer state, and the few pieces of transient UI state that are
 * genuinely view concerns (drafts per session, the active tab, a start-in-directory sheet).
 *
 * Everything else is derived: `store.ts` computes what is shown, so a component cannot invent
 * state the protocol never sent. That is why the rail reads `state` from the orchestrator
 * rather than inferring "streaming" from having seen a delta (C8).
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { PROTOCOL_VERSION, supportsCommands, supportsCompact, supportsContextComposition, supportsDelete, supportsPlaces, supportsStopAndDelete, supportsToolset, supportsRetry, supportsReveal, type CommandOption, type ContextComposition, type Control, type HistoricalSession, type InstallFacts, type LiveSession, type ModelOption } from "@pi-central/protocol";
// The WIRE event, aliased because the DOM has an `Event` of its own and this file uses both (issue #285 adds the
// first explicit mention of the type; until then it only travelled through `Connection`'s handler signature).
import type { Event as WireEvent } from "@pi-central/protocol";
import { type Connection, type ConnectionHandlers, type ConnectionStatus } from "./connection.ts";
import { ActivityBar } from "./components/ActivityBar.tsx";
import { Loader } from "./components/Loader.tsx";
import { NavIcon } from "./components/NavIcons.tsx";
import { ConfirmDelete } from "./components/ConfirmDelete.tsx";
import { TopbarTabs, type TopbarTab } from "./components/TopbarTabs.tsx";
import { SessionOverview, type OverviewRow } from "./components/SessionOverview.tsx";
import { StoppedSession } from "./components/StoppedSession.tsx";
import { UpdateBanner } from "./components/UpdateBanner.tsx";
import { ToastStack } from "./components/ToastStack.tsx";
import type { SessionControlCaps } from "./components/SessionControlBar.tsx";
import {
  BLOCKED_RELOAD_MESSAGE,
  SKEW_PREFIX,
  assessProtocolSkew,
  assessServedUi,
  isReloadBlocked,
  noteProtocolAgreement,
  ownEntry,
  recheckOnReturn,
  safeSessionStorage,
} from "./update-check.ts";
import { claimStartupScratch, windowNameStorage } from "./startup-scratch.ts";
import logoIcon from "./assets/logo-icon.svg";
import { readTracePrefs, writeTracePrefs, type SessionScroll } from "./scroll.ts";
import { PrefsStore, type PrefsPersistence } from "./prefs-store.ts";
import { READING_PREFS_KEY, parseReadingPrefs, serializeReadingPrefs } from "./reading.ts";
import { COMPLETION_NOTIFICATIONS_BACKGROUND_ONLY_KEY, COMPLETION_NOTIFICATIONS_KEY, loadCompletionPrefs, serializeCompletionToggle, type CompletionPrefs } from "./completion-prefs.ts";
import { createBrowserCompletionNotifier, type NotificationPermissionState } from "./completion-notify.ts";
import {
  directoryAt,
  fileAt,
  type FileState,
  initialFilesState,
  reduceFiles,
  newestMtime,
  showsHidden,
  showsWrapped,
  splitFileKey,
  staleDirectories,
  TREE_REREAD_MS,
} from "./files.ts";
import {
  composerMode,
  fleetCounts,
  focusedSession,
  focusedStoppedRow,
  firstPromptFor,
  hasUnisolatedSession,
  initialState,
  isCurrentModel,
  modelControlUsable,
  pendingDialogCount,
  reduce,
  transcriptFor,
} from "./store.ts";
import { SessionRail } from "./components/SessionRail.tsx";
import { shellOverlayPolicy } from "./shell-overlays.ts";
import { rosterLabel, shortSessionId } from "./roster.ts";
import {
  TABS_KEY,
  activateTab,
  closeTab,
  openTab,
  parseTabs,
  reconcileTabs,
  serializeTabs,
  type SessionTabs,
} from "./tabs.ts";
import {
  RAIL_PREFS_KEY,
  clampRailWidth,
  parseRailPrefs,
  appClass,
  railMaxWidth,
  railStyle,
  serializeRailPrefs,
  initialRailPrefs,
  toggleFolded,
  type RailFoldableGroup,
  type RailPrefs,
} from "./rail-prefs.ts";
import { RailResizer } from "./components/RailResizer.tsx";
import { ShortcutSheet } from "./components/ShortcutSheet.tsx";
import {
  KEYS_CHORD,
  STOP_CHORD,
  detectPlatform,
  displayChord,
  isEditableTarget,
  matchesChord,
  resolveShortcut,
  setKeyLayout,
  type TargetLike,
} from "./shortcuts.ts";
import { FollowToggle } from "./components/FollowToggle.tsx";
import {
  parseTraceOrder,
  TRACE_DETAIL_DEFAULT_HEIGHT,
  TRACE_ORDER_KEY,
  type TraceOrder,
} from "./trace.ts";

/**
 * Below this width the rail becomes an overlay drawer.
 *
 * Chosen to match the stylesheet's own breakpoint, and stated here because the BUTTON that opens the drawer is
 * rendered from JavaScript while the layout that needs it is CSS. The two are kept in step by `RAIL_DRAWER_MAX_WIDTH`
 * being the one number, and a test asserts the media query uses the same value — the class of drift this project
 * records for `FILES_SPLIT_MIN_WIDTH` in `panel.ts`.
 */
export const RAIL_DRAWER_MAX_WIDTH = 1024;

/**
 * How many roster rows the rail opens with folded sections for (issue #275).
 *
 * The multiplication lives here rather than in `rail-prefs.ts` because only the shell knows how much of the roster
 * is loaded: the roster holds up to `ROSTER_MAX` entries and `historyTotal` is the number on disk, so the larger of
 * the two is the honest estimate of how many rows this reader keeps. Erring upward is deliberate — the cost of
 * starting folded for someone who wanted them open is one click, and the cost of starting open for someone with
 * thirty sessions is the wall this issue is about.
 */
function rosterEstimate(entries: number, historyTotal: number): number {
  return Math.max(entries, historyTotal);
}

/**
 * A session about to be deleted, from either surface (issue #150).
 *
 * The two surfaces identify a session differently — the rail has a `RosterRow` (which may not be live), History has a
 * `HistoricalSession` — but deletion needs only the three facts the dialog displays and the one the request carries.
 * Normalizing here is what lets ONE dialog serve both without either surface knowing about the other's shape.
 */
export interface PendingDelete {
  /**
   * The transcripts to remove. One entry for a row's Delete; several for a bulk selection.
   *
   * A LIST from the start, so the single and the bulk paths share one confirmation and one request shape. Two
   * implementations would drift in wording on the one irreversible action — and the bulk case is the one where the
   * wording matters most, because it deletes things the reader may only have glanced at.
   */
  paths: readonly string[];
  /** What the dialog names. One label, or a count for a selection. */
  label: string;
  /** The directory for a single session; absent for a selection, which can span several. */
  cwd?: string | undefined;
  /** True when the request stops a live process first (the combined action). */
  willStop?: boolean | undefined;
  /** Present when the deleted session is scratch, so the dialog names the workspace being removed. */
  scratchWorkspace?: string | undefined;
}
import { TranscriptView } from "./components/Transcript.tsx";
import {
  ATTACHMENT_TYPES,
  addAttachment,
  attachmentBytes,
  canSend,
  imageSupport,
  refuseAttachment,
  removeAttachment,
  toPromptImages,
  type Attachment,
} from "./attachments.ts";
import { captureImage } from "./paste.ts";
import type { Entry } from "./mentions.ts";
import { ToolTrace } from "./components/ToolTrace.tsx";
import { Composer, type QueueBehavior } from "./components/Composer.tsx";
import { StartLanding } from "./components/StartLanding.tsx";
import { FailedSession } from "./components/FailedSession.tsx";
import { startPromptDecision } from "./start-prompt.ts";
import { DialogDock, type DialogAnswer } from "./components/DialogDock.tsx";
import { Inspector } from "./components/Inspector.tsx";
import { Settings } from "./components/Settings.tsx";
import { FilesPanel } from "./components/FilesPanel.tsx";
import { Panel } from "./components/Panel.tsx";
import {
  PANEL_DEFAULT_WIDTH,
  PANEL_MODES,
  PANEL_FILES_DEFAULT_WIDTH,
  PANEL_PREFS_KEY,
  clampPanelWidth,
  parsePanelPrefs,
  serializePanelPrefs,
  type PanelMode,
  type PanelPrefs,
} from "./panel.ts";
import { ModelPicker } from "./components/ModelPicker.tsx";
import { OpenDirectorySheet } from "./components/OpenDirectorySheet.tsx";
import { BoxSetupComplete, BoxSetupPage, type BoxSetupConnection } from "./components/BoxProfilePanel.tsx";
import { BoxProfileSelectionPage } from "./components/BoxProfileSelectionPage.tsx";
import { recentDirectories } from "./recent.ts";
import { initialPlacesState, reducePlaces } from "./places.ts";
import {
  CHOOSER_PREFS_KEY,
  loadChooserPrefs,
  openingDirectory,
  serializeChooserPrefs,
  type ChooserPrefs,
} from "./chooser-prefs.ts";
import {
  MODEL_SCOPE_KEY,
  loadModelScope,
  refKey,
  serializeModelScope,
  type ModelScope,
} from "./model-scope.ts";
import { InlineRename } from "./components/InlineRename.tsx";
import { ThinkingPicker } from "./components/ThinkingPicker.tsx";
import { SessionActions, SessionBadges, SessionMetrics, SessionTitle, SessionWorkspace } from "./components/SessionHeader.tsx";
import { CanopyModelControl } from "./components/CanopyModelControl.tsx";
import { ModelChoices } from "./components/ModelChoices.tsx";
import { ModelListDialog } from "./components/ModelListDialog.tsx";
import { HistoryView } from "./components/History.tsx";
import { copyText, displayName, formatAge, formatContext, formatCost, formatTokens, headerLocation, isNearFull, nameLabel } from "./format.ts";
import { stateLabel, type UiState } from "./store.ts";
import {
  ROSTER_PREFS_KEY,
  hasProcess,
  parseRoster,
  rosterEntryFor,
  rosterRows,
  serializeRoster,
  sessionForPendingPrompt,
  type RosterRow,
} from "./roster.ts";

type Tab = "sessions" | "history";

/**
 * The draft and attachment key the no-session landing uses, distinct from every session handle.
 *
 * A NUL prefix cannot collide with Pi Central's `sN` handles or a roster path, so a landing draft can
 * never be shown in, or sent to, a real session.
 */
const LANDING_KEY = "\u0000landing";

/**
 * The page's props.
 *
 * `prefs` is a PROP rather than a module singleton, and it is the one prop this shell takes (issue #285). Two
 * reasons: the store has to exist before `main.tsx` reads the reading preferences for the first paint, so `main`
 * owns it; and a test can then supply a store with an injected seed, which is the only way to exercise a migration
 * without a browser.
 */
export interface AppProps {
  prefs: PrefsStore;
  /** Where the preferences ended up, so the one surface that says so can say it. */
  prefsPersistence: PrefsPersistence;
  /**
   * The socket, created by the bootstrap so the preference read could happen before the first paint.
   *
   * Handed in rather than built here for that reason alone — see `main.tsx`. This component still owns the
   * HANDLERS, because they close over its state; it takes them over on mount and gives them back on unmount.
   */
  connection: Connection;
  /** Events the socket delivered before this component existed, in arrival order. */
  pendingEvents: readonly WireEvent[];
  /** Connection statuses from the same window. The last one wins. */
  pendingStatuses: readonly { status: ConnectionStatus; detail?: string }[];
  /** Messages the preference store produced before the notice surface existed. */
  pendingProblems: readonly string[];
  /** Told where to send events, so the bootstrap can stop buffering them. */
  onHandlers: (handlers: ConnectionHandlers) => void;
  /**
   * Told where to send a preference problem that happens AFTER the page is up.
   *
   * The buffered ones arrive in `pendingProblems`, and they are the load-time case. But a `setPrefs` that fails an
   * hour later is the ordinary case, and a store whose message went into an array nobody reads again would be the
   * silent loss this change exists to end (issue #285).
   */
  onPreferenceProblem: (listener: (message: string) => void) => void;
}

/**
 * What the app says while it is waiting for something, and why it always says something.
 *
 * Measured: with the socket open but the first snapshot still in flight, the shell rendered its empty state — "No
 * sessions yet" and "No session selected" — which is not a neutral placeholder. Both are *claims*: that this
 * machine holds no sessions, and that none is running. A reader sees a stale dashboard and concludes the app lost
 * their work. Waiting has to look like waiting.
 */
function LoadingNote({ text }: { text: string }) {
  return (
    <div className="loading">
      <Loader text={text} size="large" />
    </div>
  );
}

export function App({
  prefs,
  prefsPersistence,
  connection,
  pendingEvents,
  pendingStatuses,
  pendingProblems,
  onHandlers,
  onPreferenceProblem,
}: AppProps) {
  const [state, dispatch] = useReducer(reduce, undefined, initialState);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>("connecting");
  const [connectionDetail, setConnectionDetail] = useState<string | undefined>(undefined);
  const [tab, setTab] = useState<Tab>("sessions");
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [sessionTabs, setSessionTabs] = useState<SessionTabs>(() => parseTabs(prefs.get(TABS_KEY)));
  const [rosterLoaded, setRosterLoaded] = useState(false);
  const restoredTabsRef = useRef(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [confirmStop, setConfirmStop] = useState<LiveSession | undefined>(undefined);
  /** Clipboard feedback for the focused workspace. SessionView remounts on focus, so this lives at the shell. */
  const [workspaceCopy, setWorkspaceCopy] = useState<"idle" | "copied" | "failed">("idle");
  const workspaceCopyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const workspaceCopyRequest = useRef(0);
  /**
   * The session awaiting a delete confirmation (issue #150).
   *
   * One dialog for both surfaces: a rail row and a History row ask about the same thing, and two
   * implementations would drift in wording or focus handling on the one irreversible action.
   */
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | undefined>(undefined);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [boxSelectionOpen, setBoxSelectionOpen] = useState(false);
  const lastActiveSandbox = useRef<string | undefined>(undefined);
  const sandboxSelection = state.install?.sandboxSelection;
  /**
   * The dashboards's own door to the choices.
   *
   * A FIRST run cannot dismiss this prompt, and that is deliberate: the sandbox has not been chosen, so nothing
   * here knows what isolation a session would get, and dismissing it would leave an installation whose first
   * session runs against a decision nobody made (the reason `Skip for now` was removed). The exits a first run
   * has are decisions — Box, an existing Box profile, or Safehouse — not a dismissal.
   *
   * `boxSelectionOpen` is the other case entirely: a configured installation re-opening the choices from Settings
   * to change its mind, which can always be closed again.
   */
  const choosingSandbox = sandboxSelection?.required === true ||
    (boxSelectionOpen && sandboxSelection?.box !== undefined && sandboxSelection.source !== "environment");
  const [boxProfileReply, setBoxProfileReply] = useState<Extract<WireEvent, { kind: "boxProfile" }>>();
  const [boxSetupReady, setBoxSetupReady] = useState<Extract<WireEvent, { kind: "boxSetupReady" }>>();
  // A newly written file is not necessarily usable. Keep the guide mounted through Box's verdict.
  const [unfinishedBoxProfile, setUnfinishedBoxProfile] = useState<string>();
  const boxProfile = state.install?.boxProfile;
  const readyForFirstSession = boxProfile?.state === "present" && boxSetupReady?.profilePath === boxProfile.path ? boxSetupReady : undefined;
  const boxSetupRequired = boxProfile !== undefined &&
    ((boxProfile.state === "missing" && sandboxSelection?.source !== "saved") || boxProfile.path === unfinishedBoxProfile);
  /**
   * The keyboard reference (`⌘K`), and the only surface whose content is the `shortcuts.ts` registry.
   *
   * A shell concern rather than a page: the keys work on every page, so the list of them must be reachable
   * from every page — including one where nothing is focused and the rail is a drawer.
   */
  const [keysOpen, setKeysOpen] = useState(false);
  // Focus RETURNS to the trigger on close. Without this, closing a surface opened from the keyboard
  // drops focus to the document body, and the next Tab starts from the top of the page — so a
  // keyboard user pays for having looked at the version.
  const settingsTriggerRef = useRef<HTMLButtonElement>(null);
  /** The bar's `?`: where focus goes when the keys sheet closes, so the keyboard is not dropped at the page top. */
  const keysTriggerRef = useRef<HTMLButtonElement>(null);

  // Drafts are per session and in memory, so switching focus never loses typing. Never cleared
  // by Esc: that keystroke belongs to the agent.
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  /**
   * Attached images, per session.
   *
   * In memory only, and for a stronger reason than drafts: base64 of a few screenshots is megabytes, so `localStorage`
   * would blow its ~5 MB quota and throw on the NEXT unrelated write — which is the failure mode a persisted draft would
   * cause long after the paste that caused it.
   *
   * Keyed by session because an attachment leaked across a switch would be sent to a different agent in a different
   * directory. Content leaking is worse than text leaking.
   */
  const [attachments, setAttachments] = useState<Record<string, Attachment[]>>({});
  /**
   * The next attachment id. A counter rather than `crypto.randomUUID()` because two pastes of one screenshot must be two
   * separate attachments with two React keys — identity by content would make the second unremovable.
   */
  const attachmentSeq = useRef(0);
  /** A refusal or acknowledgement, per session, shown in the composer's chrome row. */
  const [attachNotice, setAttachNotice] = useState<Record<string, string | undefined>>({});

  //
  // Incremented on every send. `TranscriptView` watches it to re-arm auto-follow (#86): sending a
  // prompt is an act, and the reader wants to watch the reply even if they had scrolled up to read
  // something first.
  const [followToken, setFollowToken] = useState(0);

  //
  // The reader's own setting for whether the transcript scrolls itself (issue #86). In memory, not
  // persisted: persisting UI state is #15, and inventing a second persistence mechanism here would
  // pre-empt the decision that issue is waiting on.
  const [autoFollow, setAutoFollow] = useState(true);

  //
  // Reading position per session, held HERE and not in the transcript pane (issues #80, #86).
  // `SessionView` carries `key={focused?.id}`, so it remounts on every session switch — a store
  // inside it would be destroyed at the moment it is needed. A ref, so remembering a scroll never
  // re-renders the app.
  const scrollMemory = useRef(new Map<string, SessionScroll>());
  //
  // Per session, and owned HERE rather than in `SessionView` (issue #108).
  //
  // `SessionView` carries `key={focused?.id}`, so it remounts on every session switch — a `useState`
  // inside it is destroyed and comes back at its default. That is exactly what the report describes:
  // collapse the trace, switch away, come back, and it is open again.
  //
  // Persisted, like the panel geometry (issue #108: "it should survive restarts of the application").
  // Read through the shared store (issue #285) and through `readTracePrefs`, which validates every entry: the value
  // outlives upgrades and is shared with whatever else can reach the store, so a stored id may name a session that
  // no longer exists and a marker may be a string.
  const [showMarkersBySession, setShowMarkersBySession] = useState<Record<string, boolean>>(
    () => readTracePrefs(prefs).markers,
  );
  //
  // Which activity groups the reader has opened, keyed by `sessionId` and then by the group's own key.
  //
  // HERE, for the same reason as the trace maps above: `SessionView` carries `key={focused?.id}` and remounts
  // on every switch, so a disclosure opened inside it would snap shut the moment the reader looked at another
  // session. Not persisted — a group key names a block in one transcript, and remembering "open" across a
  // browser restart would either be stale or, worse, apply to an unrelated group after a session was rewritten.
  const [activityOpen, setActivityOpen] = useState<Record<string, Record<string, boolean>>>({});
  //
  // Which tool call is selected in the panel's Trace view, per session.
  //
  // HERE rather than in `SessionView`, for the reason #108 records: that component remounts on every switch, so a
  // selection held inside it would be lost exactly when the reader comes back to look at it. The trace is a panel
  // now, so the selection has to outlive both a session switch and the panel being closed and reopened.
  const [openToolBySession, setOpenToolBySession] = useState<Record<string, string | undefined>>({});
  //
  // The trace panel's order and detail height, PERSISTED.
  //
  // Both are the reader's choices about a surface they use repeatedly, so neither belongs in `SessionView` (which remounts
  // per session) nor in the component's own state (which dies with the panel). Read through initialisers so a corrupt
  // stored value cannot throw during the first render — the same rule `parsePanelPrefs` follows.
  const [traceOrder, setTraceOrder] = useState<TraceOrder>(() =>
    parseTraceOrder(prefs.get(TRACE_ORDER_KEY)),
  );
  const [traceDetailHeight, setTraceDetailHeight] = useState(TRACE_DETAIL_DEFAULT_HEIGHT);


  // The right panel's geometry and mode, restored from the last visit (issue #8; #15 generalises
  // this to drafts and focus). Read from the store through `parsePanelPrefs`, which validates every field rather than
  // trusting the JSON — the store hands back a string, so the discipline is unchanged by where it lives (#285).
  const [panel, setPanel] = useState<PanelPrefs>(() => parsePanelPrefs(prefs.get(PANEL_PREFS_KEY)));
  // The viewport width is read for clamping and re-read on resize, because the panel's maximum is a
  // fraction of the window: a window narrowed after a drag must not leave the panel wider than the
  // transcript can survive.
  const [viewportWidth, setViewportWidth] = useState(() => (typeof window === "undefined" ? 1440 : window.innerWidth));
  //
  // Is the session rail a COLUMN or a DRAWER? (Issue #275: the window decides the first case, the reader the second.)
  //
  // Below `RAIL_DRAWER_MAX_WIDTH` the columns cannot all fit, so the rail leaves the grid and becomes an overlay —
  // opened deliberately, closed by Escape, by the backdrop, or by choosing a session. Without this the rail was simply
  // `display: none` at those widths, and `.rail.open` was styled for a class nothing ever set: the session list became
  // unreachable, which is a worse failure than a cramped one.
  //
  // Above it the rail is a column UNLESS the reader has hidden it, and the two inputs are kept apart as
  // `railIsDrawer` (the window's fact) and `railPrefs.hidden` (the reader's) so neither can write the other — a
  // window narrowed once must not come back with the rail hidden.
  const [railOpen, setRailOpen] = useState(false);
  const railIsDrawer = viewportWidth < RAIL_DRAWER_MAX_WIDTH;

  /**
   * The reader's rail preferences (issue #275).
   *
   * Read BEFORE any snapshot arrives, so the estimate passed to the parser is normally zero: an existing reader — one
   * with a stored value — gets exactly what they stored, and a reader with nothing stored gets the open default. The
   * roster-size default is applied by the effect below, once, when the roster says how big it is.
   */
  const [railPrefs, setRailPrefs] = useState<RailPrefs>(() => parseRailPrefs(prefs.get(RAIL_PREFS_KEY), 0));
  /**
   * Is the rail a summoned overlay rather than a column?
   *
   * TWO inputs, one shape: below the breakpoint the columns cannot all fit, and above it the reader may have chosen to
   * keep the transcript's width for the transcript (issue #275). Conflating them into one boolean would also let the
   * breakpoint write the preference — a window narrowed once would come back with the rail hidden.
   */
  /**
   * A DOCKED rail: a column in the grid.
   *
   * TWO conditions, and the second one is deliberately NOT `railPrefs.hidden` (issue #275).
   *
   * The earlier form was `tab === "sessions" && !railSummonable`, where `railSummonable` folded together "the window
   * is too narrow" and "the reader hid it". So a reader who pressed `☰` at 1550px could only ever get the OVERLAY
   * back, and the report was accurate: *"why is the roster rendered as a modal"*. It was, because above the breakpoint
   * there was no rung of the ladder that returned the COLUMN.
   *
   * The two facts are the same shape only above the breakpoint and only by accident. Below it the window genuinely
   * cannot fit a column, so the drawer is the only shape; above it the column fits and the reader's choice is simply
   * whether it is there.
   */
  const railDocked = tab === "sessions" && !railIsDrawer && !railPrefs.hidden;
  /**
   * A SUMMONED rail: the same element as an overlay, above the transcript — and ONLY below the breakpoint.
   *
   * `railOpen` is the transient show state. Above the breakpoint it is unusable because nothing sets it: a hidden
   * column is restored as a column (see the activity bar's ladder), never as a drawer. That is the point — the drawer
   * is the shape a narrow window FORCES, not the shape a preference chooses, so the two no longer share a rule.
   */
  const railOverlay = railIsDrawer && railOpen && tab === "sessions";

  /**
   * A PREVIEW of the list, while the pointer rests on its control.
   *
   * The request: *"when i hover the \"Show list\" icon, i want to quickly see the roster"*. The list is one press away,
   * but a press is a decision and a glance at "which sessions are running" is not — so hovering the control shows the
   * roster the way pressing it would, and leaving puts it back.
   *
   * ## Why its own state, and not `railOpen`
   *
   * `railOpen` is the DRAWER's open state — a deliberate summon, closed by Escape, by the backdrop or by choosing a row.
   * Sharing it would make hover leave the drawer genuinely open, so a reader who happened to pass the pointer over the
   * control would come back to a list they never asked for. Hover is transient by definition: it ends when the pointer
   * leaves, and nothing outlives it.
   *
   * And it must never write `railPrefs.hidden`, which is the reader's PERSISTED choice. A preview that persisted would
   * turn "glance at the list" into "change my layout, and remember it".
   *
   * ## Why it is bounded by the same conditions as the press
   *
   * `railPreview` is only meaningful when the list is AWAY, on the page that has one, and above the breakpoint — below
   * it the drawer is the shape and `railOpen` owns it. Previewing a list that is already docked would be a no-op with a
   * full-window repaint, and previewing on History would show a list that page does not have.
   */
  /*
   * THREE states, because "hover" and "click" are different commitments.
   *
   * The first version had two (preview or not) and was unusable in both directions — reported from use:
   *
   *   - *"leaving the icon closes the roster again"*: the pointer must travel from the control to the list across a
   *     gutter, and a preview that ends on the first stray pixel cannot be acted on;
   *   - *"clicking it closes it as well"*: the control toggled on `railShown`, a preview counted as shown, so a press on
   *     the preview took the HIDE branch and the list vanished under the click.
   *
   * So:
   *
   *   - `"hover"` follows the pointer across the control AND the list, and closes after a grace period on leave;
   *   - `"pinned"` is what a press promotes it to: it outlives the pointer, takes a backdrop, and closes on Escape or by
   *     choosing a row — the drawer's contract;
   *   - `"none"`.
   *
   * Bounded by the same conditions as the press: the page that has a list, the window that can afford one as an
   * overlay, and the list being away.
   */
  const [railPeekMode, setRailPeekMode] = useState<"none" | "hover" | "pinned">("none");
  const railPreviewable = tab === "sessions" && !railIsDrawer && !railDocked;
  const railHovering = railPreviewable && railPeekMode === "hover";
  const railPinnedOpen = railPreviewable && railPeekMode === "pinned";
  const railPeeking = railHovering || railPinnedOpen;
  /**
   * The leave delay's handle.
   *
   * A ref rather than state: it is a timer, nothing rendered depends on it, and re-rendering on every pointer move is
   * what makes a hover surface feel sticky. Cleared on unmount, or a timer that fires after the shell is gone would call
   * a setter on a dead component.
   */
  const previewTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(
    () => () => {
      if (previewTimer.current !== undefined) clearTimeout(previewTimer.current);
    },
    [],
  );

  /**
   * ONE hover area: the control and the list are the same gesture.
   *
   * Two separate handler pairs would each start their own timer and close the list while the other zone still held the
   * pointer. The gutter between the bar and the panel is a few pixels, and crossing it is not a decision to dismiss.
   *
   * A PINNED preview is never re-entered or demoted by the pointer: it is a commitment, and only a press or Escape ends
   * it.
   */
  const previewEnter = useCallback(() => {
    if (previewTimer.current !== undefined) clearTimeout(previewTimer.current);
    previewTimer.current = undefined;
    if (!railPreviewable) return;
    setRailPeekMode((current) => (current === "pinned" ? current : "hover"));
  }, [railPreviewable]);
  const previewLeave = useCallback(() => {
    if (previewTimer.current !== undefined) clearTimeout(previewTimer.current);
    previewTimer.current = setTimeout(() => {
      // Only a HOVER closes on leave. A pinned one outlives the pointer entirely.
      setRailPeekMode((current) => (current === "hover" ? "none" : current));
    }, 220);
  }, []);
  /**
   * A press PROMOTES the preview, and only a pinned one can be pressed away.
   *
   * The reported bug was a press that took the HIDE branch because a preview counted as shown. This states the intent
   * rather than toggling a derived boolean: hover becomes pinned, pinned becomes nothing.
   */
  const togglePeekPinned = useCallback(() => {
    if (previewTimer.current !== undefined) clearTimeout(previewTimer.current);
    previewTimer.current = undefined;
    if (!railPreviewable) return;
    setRailPeekMode((current) => (current === "pinned" ? "none" : "pinned"));
  }, [railPreviewable]);

  /*
   * A preview cannot survive the reason it was allowed: the page changing, the window crossing the breakpoint, or the
   * list arriving as a column. Left standing, it would either duplicate a docked list or hold an overlay over a page
   * that has no roster at all.
   */
  useEffect(() => {
    if (!railPreviewable && railPeekMode !== "none") setRailPeekMode("none");
  }, [railPreviewable, railPeekMode]);
  /** Is the list on the page at all? The one question the activity bar asks. */
  const railShown = railDocked || railOverlay;

  /**
   * The workspace grid's class list.
   *
   * FOUR variants, counted rather than composed by feel (C20): a rail docked or not, a panel docked or not, and the
   * two page-level forms. Named here rather than inline so the count is visible in one place — the failure C20 records
   * is a rule that is correct for the number of children it had when it was written.
   */
  const panesClass =
    "panes" +
    (panel.collapsed ? " is-collapsed" : "") +
    (tab === "history" ? " is-pageless" : "") +
    (railDocked ? "" : " is-rail-less") +
    (railOverlay || railPeeking ? " is-rail-overlay" : "") +
    /*
     * A HOVER preview and a PINNED one differ in one thing: whether the window behind them is dimmed. Both are usable and
     * both appear where pressing would put them — only the backdrop says "this is a commitment you must dismiss".
     */
    (railHovering ? " is-rail-peek" : "");
  /*
   * ONE writer for the rail (issue #285).
   *
   * The `try/catch` that used to be here is gone because `prefs.set` cannot throw: a store that cannot persist
   * records the failure and reports it once, through one message for the whole page. Twelve handlers each handling
   * "storage is unavailable" was twelve chances to differ about what to say, and twelve identical messages in the
   * strip.
   */
  const persistRail = useCallback(
    (next: RailPrefs) => prefs.set(RAIL_PREFS_KEY, serializeRailPrefs(next)),
    [prefs],
  );

  const setRailWidth = useCallback(
    (width: number) => {
      setRailPrefs((current) => ({ ...current, width: clampRailWidth(width, window.innerWidth) }));
    },
    [],
  );

  /**
   * Fold or unfold one section, and remember which.
   *
   * Written on the change rather than in an effect: a fold is one deliberate click, not a value that needs
   * reconciling with anything else.
   */
  const toggleRailFolded = useCallback(
    (group: RailFoldableGroup) => {
      setRailPrefs((current) => {
        const next = toggleFolded(current, group);
        persistRail(next);
        return next;
      });
    },
    [persistRail],
  );

  const setRailPrefsAndPersist = useCallback(
    (change: (current: RailPrefs) => RailPrefs) => {
      setRailPrefs((current) => {
        const next = change(current);
        persistRail(next);
        return next;
      });
    },
    [persistRail],
  );
  useEffect(() => {
    const onResize = () => {
      setViewportWidth(window.innerWidth);
      setPanel((current) => ({ ...current, width: clampPanelWidth(current.width, window.innerWidth) }));
      // The rail is clamped too, and for the same reason: its maximum is a fraction of the window, so a window
      // narrowed after a drag must not leave a 480px rail beside a transcript that no longer has room.
      setRailPrefs((current) => ({ ...current, width: clampRailWidth(current.width, window.innerWidth) }));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  /*
   * Closing it on resize is not tidiness: a drawer left open while the window grows would cover a rail that is already
   * there, so the reader would see two lists. The state is meaningless once the breakpoint is crossed — and since
   * `railOverlay` is now bounded by the breakpoint, this also guarantees a widened window shows the column.
   */
  useEffect(() => {
    if (!railIsDrawer) setRailOpen(false);
  }, [railIsDrawer]);

  /*
   * THE READER'S KEY LAYOUT, read once.
   *
   * Needed because an `⌥` chord has to be matched by the PHYSICAL key — macOS replaces the character with a dead-key
   * composition, so `⌥⇧Z` is not reported as a letter at all — and `code` alone assumes a US keyboard. On QWERTZ the
   * key labelled `Z` is `KeyY`, which is why `⌥⇧Z` did nothing until this was read.
   *
   * Once, not per keystroke, and it is allowed to fail: the Keyboard API is not in every browser, and without it
   * `shortcuts.ts` falls back to the US arrangement — which is what every reader with letters in those positions had
   * before. A promise that rejects must not surface as an unhandled rejection either, hence the `catch`.
   */
  useEffect(() => {
    const keyboard = (navigator as Navigator & { keyboard?: { getLayoutMap?: () => Promise<Map<string, string>> } })
      .keyboard;
    const pending = keyboard?.getLayoutMap?.();
    if (pending === undefined) return undefined;
    let live = true;
    pending
      .then((map) => {
        if (live) setKeyLayout(map);
      })
      .catch(() => {
        // No layout: the US arrangement stands, which is a working keyboard for anyone whose letters are where
        // `code` says they are. Nothing to report to the reader.
      });
    return () => {
      live = false;
    };
  }, []);

  /*
   * Escape closes the drawer, and it is registered HERE rather than in the rail because the composer already owns
   * Escape for stopping a run. This handler is on the capture phase and stops the event only when the drawer is open,
   * so the two never both act on one keystroke.
   */
  useEffect(() => {
    if (!railOpen) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setRailOpen(false);
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [railOpen]);

  /**
   * Start folded, once, for a roster that is already large (issue #275).
   *
   * `initialRailPrefs` cannot make this decision where the preferences are first read, because at that moment no
   * snapshot has arrived and the honest estimate is zero. So it is made here, ONCE: the effect runs on every roster
   * change but only the first one can write, because the first write stores a value and `localStorage` is then non-null
   * for the guard below.
   *
   * The guard is a STORED-VALUE check rather than a boolean in state, deliberately: it is the same fact the reader's
   * own choices are recorded in, so an upgraded app cannot think "nobody has chosen yet" after a restart and re-fold
   * a rail the reader opened.
   */
  useEffect(() => {
    /*
     * `prefs.has`, not a read of `localStorage` (issue #285): the question is "has the reader chosen a rail width",
     * and the store is the only thing that knows where that value lives. Asking a specific store was the mistake
     * this whole change is about.
     */
    if (prefs.has(RAIL_PREFS_KEY)) return;
    const initial = initialRailPrefs(rosterEstimate(state.roster.length, state.historyTotal));
    setRailPrefs(initial);
    persistRail(initial);
  }, [prefs, state.roster.length, state.historyTotal, persistRail]);

  // Persisted on change, not on every render: the maps only change when a toggle is pressed.
  useEffect(() => {
    writeTracePrefs(prefs, { collapsed: {}, markers: showMarkersBySession });
  }, [prefs, showMarkersBySession]);

  // Persisted on change, not on every render: both only change when the reader acts.
  useEffect(() => {
    prefs.set(TRACE_ORDER_KEY, traceOrder);
  }, [prefs, traceOrder]);

  const setPanelWidth = useCallback((width: number, userSized: boolean) => {
    setPanel((current) => ({ ...current, width, userSized }));
  }, []);

  /**
   * Show or hide the panel, and remember which.
   *
   * The width and mode are left alone on purpose: re-opening returns the panel to where the user left
   * it, rather than to a fresh default that would also undo a deliberate drag.
   */
  const togglePanelCollapsed = useCallback(() => {
    setPanel((current) => {
      const next = { ...current, collapsed: !current.collapsed };
      prefs.set(PANEL_PREFS_KEY, serializePanelPrefs(next));
      return next;
    });
  }, [prefs]);

  const persistPanel = useCallback(() => {
    // Persisted on gesture END, not per pointermove: a drag emits hundreds of moves and a write per move is work
    // nobody asked for. (Since #285 the write is batched anyway, but the gesture end is still the moment the
    // reader's choice is complete.)
    setPanel((current) => {
      prefs.set(PANEL_PREFS_KEY, serializePanelPrefs(current));
      return current;
    });
  }, [prefs]);

  const setPanelMode = useCallback(
    (mode: PanelMode) => {
      setPanel((current) => {
        // Widening for `Files` happens ONCE, and only while the user has never dragged the panel.
        // Entering `Files` at 360px would reproduce the original defect — a clipped document — but
        // moving a panel the user has placed is worse than leaving it narrow.
        const width =
          mode === "files" && !current.userSized
            ? clampPanelWidth(PANEL_FILES_DEFAULT_WIDTH, viewportWidth)
            : current.width;
        const next = { ...current, mode, width };
        prefs.set(PANEL_PREFS_KEY, serializePanelPrefs(next));
        return next;
      });
    },
    [prefs, viewportWidth],
  );


  // The file tree has its own reducer: a directory tree is keyed by `(session, path)` and grows on
  // demand, a different lifecycle from session state (issue #8). `filesRef` mirrors it so the
  // connection's event handler can read current state without being rebound on every change.
  const [files, dispatchFiles] = useReducer(reduceFiles, undefined, initialFilesState);
  /**
   * The directory chooser's state (issue #76, ADR-0012).
   *
   * Held HERE rather than inside `OpenDirectorySheet` because the socket listener below is where every
   * orchestrator answer lands, and the sheet unmounts. State that lived in the sheet would be re-requested on
   * every open; state that lived here survives a reopen, so navigating back to a folder you were just in is free.
   */
  const [places, dispatchPlaces] = useReducer(reducePlaces, undefined, initialPlacesState);
  /**
   * Where the chooser was left, and how it lists (issue #76).
   *
   * *"Don't let them start from the default again, pick up the last directory."* Persisted because it has to survive a
   * reload and a PWA window reopen; `chooser-prefs.ts` validates every field, since a stored path may name a directory
   * that no longer exists.
   *
   * Read through the shared store since issue #285, which is why there is no `safeLocalStorage()` here any more: the
   * key is the same, the validation is the same, and only the place the string lives has changed.
   *
   * `loadChooserPrefs`, not `parseChooserPrefs`: an existing browser may hold a `lastDirectory` written by the release
   * that persisted it on every descent — the folder the reporter could not account for. That value is dropped on read
   * (`chooser-prefs.ts` explains why), so the fix reaches a reader who does not clear storage.
   */
  const [chooser, setChooser] = useState<ChooserPrefs>(() => loadChooserPrefs((key) => prefs.get(key)));
  const rememberChooser = useCallback(
    (next: ChooserPrefs) => {
      setChooser(next);
      prefs.set(CHOOSER_PREFS_KEY, serializeChooserPrefs(next));
    },
    [prefs],
  );
  /**
   * Remember the directory a session was STARTED in — and nothing else.
   *
   * This used to be `rememberDirectory`, called on every descent, so browsing into a folder silently became the place
   * the picker reopened from. Reported as *"I don't know from where this project folder is coming from"* — correctly,
   * because nothing the reader did had chosen it.
   *
   * Called from `onOpenDirectory` only: a successful `Open` is the one moment a preference about "where to begin next
   * time" has actually been expressed.
   */
  const rememberOpenedDirectory = useCallback(
    (path: string) => {
      setChooser((current) => {
        if (current.lastDirectory === path) return current;
        const next = { ...current, lastDirectory: path };
        prefs.set(CHOOSER_PREFS_KEY, serializeChooserPrefs(next));
        return next;
      });
    },
    [prefs],
  );
  /**
   * The reader's model list (issue #265).
   *
   * Held HERE, in the shell, rather than inside `ModelPicker`: it is a per-MACHINE preference, and two pickers each
   * reading `localStorage` on their own would disagree the moment one of them wrote. One piece of state and one writer
   * is what makes "two sessions share the list" true rather than likely.
   *
   * Read through the shared store since issue #285, which is what makes this list survive a relaunch of the desktop
   * app: the store reaches the installation, whose identity does not depend on the port the shell happened to get.
   * `model-scope.ts` still degrades a value it cannot parse to "no list", so the change of home bought no trust.
   */
  const [modelScope, setModelScope] = useState<ModelScope>(() => loadModelScope((key) => prefs.get(key)));
  const rememberModelScope = useCallback(
    (next: ModelScope) => {
      setModelScope(next);
      prefs.set(MODEL_SCOPE_KEY, serializeModelScope(next));
    },
    [prefs],
  );
  /**
   * Whether the model list editor is open.
   *
   * In the shell rather than in `ModelPicker` for the same reason `Settings` and `ShortcutSheet` are: the picker sits
   * inside `.transcript-shell`, which is `container-type: inline-size` and therefore the containing block of any fixed
   * descendant. A backdrop rendered there would cover the conversation only, while claiming to be modal over the whole
   * window — a lie a keyboard reader would discover by tabbing into the rail behind it.
   */
  const [modelListOpen, setModelListOpen] = useState(false);
  /**
   * The control that opened the list, so closing returns focus to it.
   *
   * Handed over by the picker rather than captured here as `document.activeElement`: a pointer click does not focus a
   * button in every browser, so the element that opened the surface is only known where it is rendered. This is the
   * rule `Settings` and `ShortcutSheet` follow — a surface entered from the keyboard must be leaveable from it — and
   * it matters more here, because the dialog now closes itself on a CHOICE: the reader lands back on the control beside
   * the model that just changed, instead of at the top of the document.
   */
  const modelListTrigger = useRef<HTMLElement | null>(null);
  const openModelList = useCallback((trigger: HTMLElement) => {
    modelListTrigger.current = trigger;
    setModelListOpen(true);
  }, []);
  const closeModelList = useCallback(() => {
    setModelListOpen(false);
    modelListTrigger.current?.focus();
    modelListTrigger.current = null;
  }, []);

  const filesRef = useRef(files);
  filesRef.current = files;

  const connectionRef = useRef<Connection | undefined>(undefined);

  /**
   * The newest protocol version this page has heard from the orchestrator, or `undefined` before it says.
   *
   * The return-to-view re-check runs from a DOM listener that must not be re-registered on every snapshot, so it
   * reads the version from here rather than from a dependency. `undefined` means "not reported yet", which
   * `supportsInstall` treats as supported — the same convention `supportsRetry` documents.
   */
  const protocolRef = useRef<number | undefined>(undefined);
  /**
   * Whether this handler is still the live one.
   *
   * Three of the branches in `onEvent` act on the app — reload the page, rewrite `focusedId` through `send`, move a
   * modal's focus — and StrictMode mounts, unmounts and remounts in development, so a handler from a dead mount can
   * still run. A `dispatch` from one is harmless (the reducer is pure and the newest state wins); a reload, or an
   * effect taken on behalf of a page that is no longer there, is not.
   */
  const liveRef = useRef(false);
  /**
   * The one message about preferences that could not be kept (issue #285), shown in Settings as well as in the strip.
   *
   * In memory rather than in the store: it is a fact about the environment, and the environment is re-measured on
   * every load. Recreating it from a stored flag would keep telling a reader about a window that closed months ago.
   */
  const [prefsProblem, setPrefsProblem] = useState<string | undefined>(undefined);
  /** OS completion notification preferences, seeded from the installation store (SN-5). */
  const [completionPrefs, setCompletionPrefsState] = useState<CompletionPrefs>(() => loadCompletionPrefs((key) => prefs.get(key)));
  const completionNotifier = useMemo(
    () => createBrowserCompletionNotifier(() => loadCompletionPrefs((key) => prefs.get(key))),
    [prefs],
  );
  const [completionPermission, setCompletionPermission] = useState<NotificationPermissionState>(() => completionNotifier.permission());

  /**
   * Whether an event should be ASSESSED for a stale page, or merely applied.
   *
   * `false` until the full mount is over, and the field exists for one measured reason. In development React runs
   * every effect, unmounts it, and runs it again (StrictMode). If the second run replayed `pendingEvents`, the first
   * activity-bar `install` re-check would find a bundle mismatch and RELOAD the page — in a loop, because the reload
   * re-runs the same sequence. That would make `npm run app` unusable while looking like an app-level defect.
   *
   * The events are not dropped: they are dispatched exactly as before, and only the two decisions that act on the
   * page (reload, banner) are skipped. Session state, errors and the composer are unaffected.
   */
  const assessEvents = useRef(false);

  /**
   * The stale-page banner (issue #184). Set when the one-shot reload was already spent on this
   * exact disagreement, so reloading again would loop — the banner carries a real Reload button
   * and names the fix that works (restart the older half; ⌘Q in an installed app).
   */
  const [updateNotice, setUpdateNotice] = useState<string | undefined>(undefined);

  /**
   * Set when a reload is warranted but would discard unsent work (issue #213).
   *
   * Held separately from `updateNotice` because the two are different facts with different remedies:
   * `updateNotice` says "the reload did not help", this says "the reload has not happened yet, on
   * purpose". Collapsing them into one string would make the banner show a Reload button that the
   * guard is about to refuse.
   */
  const [reloadBlocked, setReloadBlocked] = useState(false);

  // Which bundle THIS page was loaded from, computed once. `undefined` on a dev server, which
  // silences the comparison deliberately — see `ownEntry`.
  const pageEntry = useMemo(() => ownEntry(), []);
  // Storage that cannot throw (private mode, full quota): refusal degrades to per-tab memory.
  const updateMarks = useMemo(() => safeSessionStorage(), []);
  // A reload must not duplicate the automatic start even when web storage is denied (private mode).
  const startupWindowMark = useMemo(() => windowNameStorage(), []);

  /**
   * What the composer is holding for the focused session, readable from an effect that must not
   * re-subscribe on every keystroke (issue #213). A draft in the listener's dependency list would tear
   * the listener down and rebuild it on every character typed.
   *
   * Read from `state.focusedId` rather than from `focusedSession(state)` because this must be declared above the
   * connection effect that uses it, and the selector is defined further down: the key is the same one.
   */
  const unsentWork = useRef({ draft: "", attachmentCount: 0 });
  unsentWork.current = {
    draft: state.focusedId === undefined ? "" : drafts[state.focusedId] ?? "",
    attachmentCount: state.focusedId === undefined ? 0 : attachments[state.focusedId]?.length ?? 0,
  };

  /**
   * Reloading for a stale page, with the one guard that matters (issue #213).
   *
   * The reload is the whole recovery, and it is destructive to exactly one thing: the composer, whose
   * drafts and attachments exist nowhere but this page. Session state is not at risk — it lives in the
   * orchestrator, and a reconnect re-fetches every transcript — so the guard is about unsent work only.
   */
  const reloadForUpdate = useCallback(() => {
    if (isReloadBlocked(unsentWork.current)) {
      setReloadBlocked(true);
      return;
    }
    location.reload();
  }, []);

  /**
   * The ONE place a page decides whether the installation facts it just received mean it is stale.
   *
   * A snapshot and an `installFacts` answer carry the same `InstallFacts` (issue #220), and both must run
   * the same sequence: `assessServedUi` then `noteProtocolAgreement`. Two handlers running it separately
   * would be two chances to disagree about one page — precisely the defect #213 was corrected for — so the
   * sequence lives here and both paths call it.
   *
   * Returns `true` when the caller should carry on with the event normally, `false` when this function has
   * already taken the decision (reloaded, or set the banner) and the event must not be dispatched. An
   * `installFacts` event never reaches the store anyway (it holds no session state); a snapshot that turns
   * out to be stale must not, because the page is about to be replaced.
   *
   * A reload is NOT automatic in dev (`import.meta.env.PROD` false): a dev server legitimately serves a
   * different UI than the orchestrator's disk, so there the verdict becomes the banner.
   *
   * The draft guard runs on this path too (issue #213), not only on return-to-view: these facts can arrive
   * mid-sentence — the orchestrator was restarted while the reader was typing — and reloading then discards
   * a draft the reader would have no way to recover. The banner says why and waits.
   */
  const assessInstall = useCallback(
    (install: InstallFacts | undefined): boolean => {
      const verdict = assessServedUi(pageEntry, install, updateMarks);
      if (verdict.action === "reload" && import.meta.env.PROD) {
        reloadForUpdate();
        return false;
      }
      if (verdict.action === "banner") setUpdateNotice(verdict.message);
      // A matching protocol re-arms the skew one-shot for this tab's next update.
      noteProtocolAgreement(install, PROTOCOL_VERSION, updateMarks);
      return true;
    },
    [pageEntry, updateMarks, reloadForUpdate],
  );

  /**
   * The socket's handlers, owned here and handed to the connection the bootstrap opened (issue #285).
   *
   * A `useCallback` rather than a closure inside the effect, because the same function must run twice: once over the
   * events that arrived while the preference store was being read, and then live. Two paths that each did the
   * dispatch sequence would be two places the stale-page assessment could be forgotten in — which is exactly the
   * defect #213 was corrected for.
   */
  const onEvent: ConnectionHandlers["onEvent"] = useCallback(
    (event: WireEvent) => {
        /*
         * Stale-page detection runs BEFORE the store (issue #184), and it runs for BOTH carriers of the facts
         * (issue #220): a `snapshot` and an `installFacts` answer. Neither may decide for itself — `assessInstall`
         * is the one place that assesses, so the two paths cannot disagree about one page.
         *
         * A snapshot reports which bundle the orchestrator is serving NOW; this page knows which
         * bundle it was loaded from. If they differ, the page in memory is the old release — the
         * PWA-update case, where clicking the dock icon focused a window that was never reloaded.
         * Reloading is safe here: sessions live in the orchestrator, and a reconnect re-fetches
         * every transcript, so nothing the page holds is lost.
         */
        if (event.kind === "snapshot" || event.kind === "installFacts") {
          // Recorded even when the assessment is silent: the return-to-view re-check reads it to decide whether
          // this peer can be asked at all, and the listener must not depend on a re-render to see it.
          protocolRef.current = event.install?.protocol;
          if (assessEvents.current && !assessInstall(event.install)) return;
        }
        /*
         * A `hello` skew is the same class of event with the same cure, and it is NOT routed to
         * a dismissible notice: "reload the UI" is advice a PWA window cannot act on, so
         * the app does it (once), and only the loop case becomes a banner.
         */
        if (event.kind === "error" && event.message.startsWith(SKEW_PREFIX)) {
          const verdict = assessProtocolSkew(event.message, updateMarks);
          if (verdict.action === "reload") {
            // Attempted once in dev too: a skew means the halves disagree about the WIRE, which
            // no amount of running old code can work around. The one-shot mark is what keeps the
            // dev reverse-skew (new files, old orchestrator) from looping into the banner.
            reloadForUpdate();
            return;
          }
          if (verdict.action === "banner") setUpdateNotice(verdict.message);
          return;
        }
        if (event.kind === "snapshot") {
          const active = event.install?.sandboxSelection?.active;
          const key = active?.kind === "box" ? `box:${active.boxHome ?? ""}:${active.profile}` : active?.kind;
          // A reconnect after restart should leave the saved-choice screen once that choice is active.
          if (key !== undefined && lastActiveSandbox.current !== undefined && key !== lastActiveSandbox.current) {
            setBoxSelectionOpen(false);
          }
          lastActiveSandbox.current = key;
        }
        if (event.kind === "completion") {
          // The wire event is delivered to the browser adapter; the reducer keeps notices and state unchanged.
          completionNotifier.notify(event.completion);
        }
        const profile = event.kind === "snapshot" ? event.install?.boxProfile
          : event.kind === "boxProfileFacts" ? event.facts : undefined;
        const source = event.kind === "snapshot" ? event.install?.sandboxSelection?.source : undefined;
        if (profile?.state === "missing" && source !== "saved" && event.kind === "snapshot") setUnfinishedBoxProfile(profile.path);
        dispatch(event);
        // File messages drive their own reducer (issue #8). They are routed here rather than inside
        // `store.ts` because a directory tree is keyed by `(session, path)` and grows on demand,
        // which is a different lifecycle from session state. Everything else is a session event.
        switch (event.kind) {
          case "boxProfile":
            setBoxProfileReply(event);
            break;
          case "boxSetupReady":
            setBoxSetupReady(event);
            break;
          case "files":
            dispatchFiles({
              kind: "filesLoaded",
              sessionId: event.sessionId,
              path: event.path,
              entries: event.entries,
              truncated: event.truncated,
              // Freshness, recorded here because the reducer must stay pure and this is the only
              // place the read and its answer meet (issue #189). `changedAt` is the newest mtime in
              // the answer, so a directory the agent wrote to is re-read without waiting out the
              // window — the case a reader actually notices.
              readAt: Date.now(),
              ...(newestMtime(event.entries) === undefined ? {} : { changedAt: newestMtime(event.entries)! }),
            });
            break;
          case "file":
            dispatchFiles({
              kind: "fileLoaded",
              sessionId: event.sessionId,
              path: event.path,
              bytes: event.bytes,
              content: event.content,
            });
            break;
          case "places":
            /*
             * The remembered directory is resolved against the roots that JUST ARRIVED, not against the ones held from
             * a previous open: whether a place still exists is a fact about this answer, and resuming into a place that
             * has since gone would fail the first listing.
             */
            dispatchPlaces({
              kind: "placesLoaded",
              places: event.places,
              home: event.home,
              ...(() => {
                // `prefs.get` rather than the `chooser` state: this handler is created once and captured `chooser`
                // at its first value, so a directory remembered after the socket opened would never be seen here.
                // The store is the authority anyway (issue #285), and the two write through the same key.
                const start = openingDirectory(loadChooserPrefs((key) => prefs.get(key)), event.places, event.home);
                return start === undefined ? {} : { resumeAt: start };
              })(),
            });
            break;
          case "placeListing":
            dispatchPlaces({
              kind: "listingLoaded",
              // Keyed by the path the CLIENT asked for, for the reason `files` is: the client holds the loading state
              // under the key it sent, so filing the answer under a different spelling would leave it loading forever.
              path: event.path,
              listing: event.listing,
            });
            break;
          case "placeError":
            /*
             * A failed ROOTS request has no path, and `reducePlaces` ignores `placesFailed` — the transport answers a
             * refusal with an `error` event, which the strip above renders. A failed LISTING is recorded against its
             * path, so the pane can state the reason and offer a retry instead of an empty folder.
             */
            if (event.path !== undefined) {
              dispatchPlaces({
                kind: "listingFailed",
                path: event.path,
                reason: event.reason,
                ...(event.code === undefined ? {} : { code: event.code }),
                message: event.message,
              });
            }
            break;
          case "fileError":
            // `request` says which question failed, so this routes to the right cache instead of
            // guessing. A refused listing becomes `filesFailed` (an error directory), never an empty
            // one — "could not read" and "is empty" are opposite facts.
            if (event.request === "list") {
              dispatchFiles({
                kind: "filesFailed",
                sessionId: event.sessionId,
                path: event.path,
                reason: event.reason,
                ...(event.code === undefined ? {} : { code: event.code }),
                message: event.message,
              });
            } else {
              dispatchFiles({
                kind: "fileFailed",
                sessionId: event.sessionId,
                path: event.path,
                reason: event.reason,
                ...(event.code === undefined ? {} : { code: event.code }),
                message: event.message,
              });
            }
            break;
          case "osActionError":
            // A refused reveal (issue #255, ADR-0014). Per-path refusals stay in `revealNotes`, NOT in the
            // file or directory cache. The workspace empty path has no row to carry its note, so it uses
            // the notice surface instead of disappearing inside the Files state.
            if (event.action === "reveal") {
              if (event.path === "") {
                dispatch({ kind: "noteError", message: event.message });
              }
              dispatchFiles({
                kind: "revealFailed",
                sessionId: event.sessionId,
                path: event.path,
                reason: event.reason,
                ...(event.code === undefined ? {} : { code: event.code }),
                message: event.message,
              });
            }
            break;
          default:
            break;
        }
    },
    // The connection is a stable object owned by the bootstrap; the store likewise. Neither is a dependency that
    // can change under a mounted page, which is why this list is not empty by oversight.
    [prefs, updateMarks, reloadForUpdate, assessInstall],
  );

  const onStatus = useCallback((status: ConnectionStatus, detail?: string) => {
    setConnectionStatus(status);
    setConnectionDetail(detail);
  }, []);

  /**
   * Take over the socket, and drain whatever arrived before this component existed.
   *
   * The drain runs through the SAME `onEvent`, so an event buffered during the preference read is assessed for a
   * stale page exactly like a live one. A separate replay path would be a second place that decision could be
   * forgotten (issue #213).
   */
  useEffect(() => {
    connectionRef.current = connection;
    onHandlers({ onEvent, onStatus });
    liveRef.current = true;
    // The last status wins: an intermediate "reconnecting in 0.5s" is not worth replaying.
    const last = pendingStatuses[pendingStatuses.length - 1];
    if (last !== undefined) onStatus(last.status, last.detail);
    for (const event of pendingEvents) onEvent(event);
    // From the NEXT event onwards the page may act on what it hears. See `assessEvents`.
    assessEvents.current = true;
    for (const message of pendingProblems) {
      dispatch({ kind: "noteError", message });
      // The refusal that matters most is "nothing can be remembered" (issue #285), and a dismissible strip is the
      // wrong place for a fact about every preference the reader is about to set. It is ALSO shown in Settings,
      // where it can be looked at again after the strip has scrolled away.
      setPrefsProblem(message);
    }
    // A problem that arrives LATER goes the same way, through the same two surfaces. Registered here so the write
    // that fails an hour from now is reported then, rather than into a queue the bootstrap stopped reading.
    onPreferenceProblem((message) => {
      dispatch({ kind: "noteError", message });
      setPrefsProblem(message);
    });
    return () => {
      // `liveRef` is cleared BEFORE the handlers are handed back: a real reconnect after a remount must not be
      // treated as the same page, and the effect that re-registers is the one that sets it again.
      liveRef.current = false;
      assessEvents.current = false;
      // Handed back so nothing is buffered that would never be drained — a remount under StrictMode runs this
      // effect twice, and the second run's handlers are the ones that must be live.
      onHandlers({ onEvent: () => undefined, onStatus: () => undefined });
    };
    // Deliberately once per mount: the buffered arrays are the bootstrap's, and it does not refill them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const send = useCallback((control: Control) => {
    const ok = connectionRef.current?.send(control);
    if (!ok) {
      const peer = connectionRef.current?.protocol;
      const message = connectionRef.current?.status !== "open"
        ? "Not connected to the orchestrator. Nothing was sent."
        : peer === undefined
          ? "Waiting for the orchestrator's protocol handshake. Nothing was sent."
          : `Protocol mismatch: this UI speaks v${PROTOCOL_VERSION} and the orchestrator speaks v${peer}. Reload or restart Pi Central.`;
      // Say so rather than silently dropping the user's action.
      dispatch({ kind: "noteError", message, source: "connection" });
    }
    return ok;
  }, []);

  const focused = focusedSession(state);
  const workspaceKey = focused?.cwd;

  useEffect(() => {
    workspaceCopyRequest.current += 1;
    if (workspaceCopyTimer.current !== undefined) clearTimeout(workspaceCopyTimer.current);
    setWorkspaceCopy("idle");
  }, [workspaceKey]);

  useEffect(() => () => {
    workspaceCopyRequest.current += 1;
    if (workspaceCopyTimer.current !== undefined) clearTimeout(workspaceCopyTimer.current);
  }, []);

  /** Copy the selected workspace. A failed write is stated, never displayed as success. */
  const copyWorkspace = useCallback(async (cwd: string) => {
    const request = ++workspaceCopyRequest.current;
    if (workspaceCopyTimer.current !== undefined) clearTimeout(workspaceCopyTimer.current);
    const copied = await copyText(cwd);
    if (request !== workspaceCopyRequest.current || workspaceKey !== cwd) return;
    setWorkspaceCopy(copied ? "copied" : "failed");
    workspaceCopyTimer.current = setTimeout(() => setWorkspaceCopy("idle"), 2_000);
  }, [workspaceKey]);

  /**
   * Change the focused session's model.
   *
   * Sent, not applied locally: the header must show what Pi reports back, and Pi validates the choice. An optimistic
   * update would display a change that may have been refused. One callback because two surfaces choose a model now —
   * the picker's own `<select>` and the full catalogue's rows in the list dialog (issue #265) — and two copies of
   * "send setModel" would be two places that can start disagreeing about which session it targets.
   */
  const selectModel = (provider: string, modelId: string): void => {
    if (focused) send({ kind: "setModel", sessionId: focused.id, provider, modelId });
  };

  /*
   * The focused session's catalogue, and which of its models is in force.
   *
   * Derived rather than stored, and derived the same way `ModelPicker` derives it, so the list dialog's "in use" mark
   * and the picker's selected option cannot name different models — which in a two-provider setup would mean the list
   * highlighting the proxy while the header showed the upstream.
   */
  const focusedCatalogue = focused === undefined ? undefined : state.models[focused.id];
  const focusedModel = focusedCatalogue?.find((model) => focused !== undefined && isCurrentModel(focused, model));

  /**
   * A window that comes back into view re-checks itself (issues #213, #220).
   *
   * A hidden or minimised window receives no snapshots — the socket is throttled, and a dock click
   * focuses rather than reloads — so it returns holding an old bundle with no verdict about it. The
   * fix is to ASK, and the existing verdict machinery answers: `assessInstall` re-runs
   * `assessServedUi`/`assessProtocolSkew` with new evidence, and their own one-shot marks decide
   * whether that becomes a reload or a banner.
   *
   * The first version of this slice reloaded here whenever a mark was recorded, and that was wrong
   * twice: a focus event is not evidence (so it lost drafts on every tab switch), and gating on the
   * mark loops in the reverse-skew case #184 documents, because the marks are written *before* the
   * reload they permit — a new page against an old orchestrator would reload on every focus, forever.
   * Deciding here at all is the mistake; this asks, and one place decides.
   *
   * What it asks CHANGED in #220: `list` used to be the question, and `list` re-runs `discover()` over
   * the whole session store (329 ms measured per focus, growing with the store). Everything the verdict
   * needs — the served bundle, the protocol version — comes from `install`, which reads one small file
   * and a cached package walk. History is not part of the question, so it is no longer part of the cost.
   */
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      const recheck = recheckOnReturn(protocolRef.current);
      if (recheck.action !== "request") return;
      /*
       * An orchestrator that predates the control is not asked (issue #220). A refused send is an `error` event, and
       * this runs on every focus — so the alternative to silence is a strip that fills with
       * `bad control: unknown kind 'install'` for a page that is perfectly current. That decision is
       * `recheckOnReturn`'s, so it cannot be forgotten here.
       */
      send(recheck.control);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [send]);
  /*
    A focused row that is NOT live (issue #89 deadlock).

    `focusedId` holds either a live handle or a roster path, and `focusedSession` searches only `live` — so clicking a
    stopped row used to resolve to nothing and the middle column fell through to "No session selected", with no control
    anywhere to start it again.
  */
  const stoppedRow = focusedStoppedRow(state);
  const stoppedHistory = stoppedRow === undefined
    ? undefined
    : state.history.find((entry) => entry.path === stoppedRow.entry.path);

  /**
   * Remember that a group was opened or closed, for the focused session.
   *
   * Structural rather than behavioural: the open state must outlive `SessionView`'s remount, and the group key
   * already identifies the transcript content, so no extra guard is needed here.
   */
  const toggleActivity = useCallback(
    (key: string, open: boolean) => {
      if (!focused) return;
      const sessionId = focused.id;
      setActivityOpen((current) => ({
        ...current,
        [sessionId]: { ...(current[sessionId] ?? {}), [key]: open },
      }));
    },
    [focused],
  );


  // --- file browsing (issue #8) -----------------------------------------------------------

  /**
   * Request a directory, stating whether dotfiles are wanted.
   *
   * `includeHidden` is sent with EVERY request rather than being a client-side filter. The
   * orchestrator's listing is capped at 2000 entries and sorted directory-first, so filtering 2,000
   * entries here would silently drop dotfiles that the cap had already displaced — the user would
   * turn the toggle on and see nothing change. The flag travels to the read, so the cap is applied
   * to what was asked for.
   */
  const listDirectoryFor = useCallback(
    (sessionId: string, path: string, includeHidden: boolean) => {
      dispatchFiles({ kind: "filesLoading", sessionId, path });
      send({ kind: "listFiles", sessionId, path, includeHidden });
    },
    [send],
  );

  /**
   * Expand a directory, fetching it only when its contents are not already known.
   *
   * The cache check is what makes reopening instant: a directory already loaded is not requested
   * again, so the tree does not flicker through `loading` on every toggle.
   */
  const expandDirectory = useCallback(
    (path: string) => {
      if (!focused) return;
      dispatchFiles({ kind: "setExpanded", sessionId: focused.id, path, expanded: true });
      if (directoryAt(filesRef.current, focused.id, path).status === "loaded") return;
      listDirectoryFor(focused.id, path, showsHidden(filesRef.current, focused.id));
    },
    [focused, listDirectoryFor],
  );

  /**
   * Take pasted or dropped files, downscale them, and attach them — or say why not.
   *
   * ## Why this is async and sequential
   *
   * Each file is decoded and re-encoded, which is real work per image. Running them in parallel would hold several
   * full-size bitmaps at once (a 4000x3000 screenshot is ~48 MB of RGBA) and the browser would allocate all of them before
   * any were released. Sequential keeps the peak at one.
   *
   * ## Why the refusal is per-paste, not per-file
   *
   * The first refusal stops the batch and is REPORTED. Continuing would attach some of what was dropped and silently skip
   * the rest, and the reader would send a set they did not compose — the same all-or-nothing argument as
   * `acceptImages` in the orchestrator, applied to the browser end.
   */
  const attachFiles = useCallback(
    async (sessionId: string, files: readonly File[]) => {
      let current = attachmentsRef.current[sessionId] ?? [];
      for (const file of files) {
        // A type check before decoding, so a dropped PDF is refused without reading it.
        const captured = ATTACHMENT_TYPES.includes(file.type) ? await captureImage(file) : null;
        if (captured === null) {
          setAttachNotice((previous) => ({
            ...previous,
            [sessionId]: refuseAttachment("unsupported-type", { type: file.type || file.name }),
          }));
          setAttachments((previous) => ({ ...previous, [sessionId]: current }));
          return;
        }

        attachmentSeq.current += 1;
        const result = addAttachment(current, captured, `a${attachmentSeq.current}`);
        if (!result.ok) {
          setAttachNotice((previous) => ({
            ...previous,
            [sessionId]: refuseAttachment(result.reason, { bytes: attachmentBytes(captured.data) }),
          }));
          setAttachments((previous) => ({ ...previous, [sessionId]: current }));
          return;
        }
        current = result.attachments;
      }
      // Committed once at the end, so the rail never shows a half-applied batch.
      setAttachments((previous) => ({ ...previous, [sessionId]: current }));
      setAttachNotice((previous) => ({ ...previous, [sessionId]: undefined }));
    },
    [],
  );

  const removeAttached = useCallback((sessionId: string, id: string) => {
    setAttachments((previous) => ({
      ...previous,
      [sessionId]: removeAttachment(previous[sessionId] ?? [], id),
    }));
  }, []);

  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;

  const openFile = useCallback(
    (path: string) => {
      if (!focused) return;
      dispatchFiles({ kind: "openFile", sessionId: focused.id, path });
      // Re-read on every open, deliberately: unlike a directory listing, a file may have changed on
      // disk since it was last looked at, and showing a stale buffer as current is worse than a
      // re-read. (Directories are cacheable because a tree that reflows under the pointer is its own
      // problem; #10 will add explicit refresh.)
      dispatchFiles({ kind: "fileLoading", sessionId: focused.id, path });
      send({ kind: "readFile", sessionId: focused.id, path });
    },
    [focused, send],
  );

  /**
   * Show a path from the tree in the platform file manager (issue #255, ADR-0014).
   *
   * ## What this does NOT do, and why the absence is deliberate
   *
   * It does not open the pane, change the selection, or focus anything. The reader clicked a control on a
   * row beside a composer they are mid-sentence in, and ADR-0014's whole shape is "no focus theft" — `-g`
   * on the launcher keeps the file manager behind the window, and this keeps the window's own state untouched. A
   * reveal that also navigated would be two actions from one click, and the second one is not what was
   * asked for.
   *
   * `revealRequested` clears any previous refusal for THIS path before the control is sent, so a retry
   * cannot display the answer to the attempt before it. A success reports nothing at all (ADR-0014 rule
   * 6), which is why there is no `revealSucceeded` to dispatch — the absence of a note means no stated
   * problem, never "the file manager showed it".
   */
  const revealFile = useCallback(
    (path: string) => {
      if (!focused) return;
      dispatchFiles({ kind: "revealRequested", sessionId: focused.id, path });
      send({ kind: "reveal", sessionId: focused.id, path });
    },
    [focused, send],
  );

  /**
   * Fetch an image a turn NAMES by path, so the turn can preview the thing it is talking about.
   *
   * ## Why this is separate from `openFile`
   *
   * `openFile` also opens the file in the right panel — it changes what the reader is looking at. This does not: a
   * preview inside a turn must not move the panel, steal focus, or mark a file as "open", because it fires on its own
   * as messages scroll into view. Two intents, two functions; folding them together would make rendering a message a
   * navigation event.
   *
   * ## Why the cache check is here rather than in the effect
   *
   * The effect runs for every rendered turn on every transcript change, which during a run is once per streaming
   * record. The `unloaded` check means a path is requested exactly once per session, and the `files` reducer's existing
   * `fileLoading` / `fileLoaded` states do the rest — so there is no second cache to keep in step, and no counter to
   * hold "already asked".
   *
   * A refusal is not retried: `error` is a settled answer, unlike `unloaded`. Retrying would turn one missing file into
   * a request on every record for the life of the session.
   */
  const previewFile = useCallback(
    (sessionId: string, path: string) => {
      if (fileAt(filesRef.current, sessionId, path).status !== "unloaded") return;
      dispatchFiles({ kind: "fileLoading", sessionId, path });
      send({ kind: "readFile", sessionId, path });
    },
    [send],
  );

  /*
   * The focused session's id, named once.
   *
   * Used by several identity-sensitive callbacks below, and hoisted above them because they close over it.
   */
  const previewSessionId = focused?.id;

  /**
   * List a directory for the `@` picker, reusing the SAME cache the file tree uses.
   *
   * That reuse is the design: the tree and the picker ask the same question ("what is in this directory"), so a second
   * request path would be a second cache to keep in step, and a directory the reader had already expanded in the panel would
   * be re-fetched for a mention. `directoryAt` is the guard, so a listing already in hand costs one lookup.
   *
   * Hidden files are EXCLUDED here regardless of the tree's toggle: a picker offering `.env` and `.DS_Store` while someone
   * types a screenshot's name is noise, and dotfiles are rarely what a mid-sentence `@` is reaching for.
   */
  const listMentionDirectory = useCallback(
    (path: string) => {
      if (previewSessionId === undefined) return;
      if (directoryAt(filesRef.current, previewSessionId, path).status !== "unloaded") return;
      listDirectoryFor(previewSessionId, path, false);
    },
    [previewSessionId, listDirectoryFor],
  );

  /**
   * The entries of a directory for the `@` picker, or `undefined` when it is not loaded.
   *
   * Closing over `files` rather than `filesRef`, for the reason `previewsFor` documents: a reader with a stable identity
   * would never change, so the picker would never re-render when the listing arrived and would sit on "Reading…" forever.
   * `undefined` and `[]` are kept distinct — the picker says "Reading…" for one and "No match" for the other, and only one of
   * those is worth waiting for.
   */
  const mentionEntries = useCallback(
    (path: string): readonly Entry[] | undefined => {
      if (previewSessionId === undefined) return undefined;
      const state = directoryAt(files, previewSessionId, path);
      if (state.status !== "loaded") return undefined;
      return state.entries
        .filter((entry) => entry.kind === "file" || entry.kind === "directory")
        .map((entry) => ({ name: entry.name, kind: entry.kind as "file" | "directory" }));
    },
    [previewSessionId, files],
  );

  /**
   * The IDENTITY-STABLE preview request for the focused session.
   *
   * `SessionView` remounts on every session switch, but `TranscriptView` re-renders on every record — and the effect
   * that asks for previews lists this function as a dependency. A fresh closure per render would re-run that effect on
   * every streaming delta. The `unloaded` check inside `previewFile` makes a re-run cheap and correct, but re-running
   * it hundreds of times a second to prove that is work done to produce an answer already known, so the identity is
   * held steady here instead.
   */
  const previewFocused = useCallback(
    (path: string) => {
      if (previewSessionId === undefined) return;
      previewFile(previewSessionId, path);
    },
    [previewSessionId, previewFile],
  );

  /**
   * What is known about one named image, for the focused session.
   *
   * ## Why this one is deliberately NOT identity-stable
   *
   * Every other callback here is memoised to keep `Turn`'s comparison cheap. This one is the exception, and reading
   * through `files` rather than `filesRef` is the whole point: `Turn` is memoised on its props, and a reader with a
   * stable identity would be a prop that never changes — so the turn would be skipped when the image arrived and the
   * preview would stay invisible forever. The bug is invisible in a type check and invisible in a test that only
   * asserts the request was made.
   *
   * Closing over `files` makes the identity change exactly when the file cache does, which is exactly when a turn
   * holding a preview must reconsider. The cost is that every turn re-renders on any file response for the session —
   * and that is the correct cost, because the alternative is a preview that never appears.
   */
  const previewsFor = useCallback(
    (path: string): FileState =>
      previewSessionId === undefined ? { status: "unloaded" } : fileAt(files, previewSessionId, path),
    [previewSessionId, files],
  );

  /**
   * Flip the dotfile toggle, and re-request every directory that is currently on screen.
   *
   * Re-requesting rather than re-filtering is the point: the cached listing was produced with the
   * OLD setting, so it genuinely does not contain the hidden entries. Showing them from the cache is
   * impossible, and pretending otherwise is what the toggle would look like if this were omitted —
   * an on/off switch that changes nothing.
   */
  const toggleHidden = useCallback(() => {
    if (!focused) return;
    const sessionId = focused.id;
    const next = !showsHidden(filesRef.current, sessionId);
    dispatchFiles({ kind: "toggleHidden", sessionId });
    // Every loaded or loading directory for this session, since each was fetched under the old flag.
    const prefix = `${sessionId}\u0000`;
    for (const key of Object.keys(filesRef.current.directories)) {
      if (!key.startsWith(prefix)) continue;
      listDirectoryFor(sessionId, key.slice(prefix.length), next);
    }
  }, [focused, listDirectoryFor]);

  // Load a newly focused session's root once. Keyed on the id, not on `focused`, so switching between
  // two sessions does not refetch a tree already in hand; and skipped for a session already loaded,
  // which is what stops the effect from re-requesting on every re-render.
  const focusedId = focused?.id;
  useEffect(() => {
    if (!focusedId) return;
    if (directoryAt(filesRef.current, focusedId, "").status !== "unloaded") return;
    listDirectoryFor(focusedId, "", showsHidden(filesRef.current, focusedId));
  }, [focusedId, listDirectoryFor]);

  // A stopped session's tree is dropped, so a later session cannot inherit a stale one — and so the
  // cache does not grow without bound as sessions come and go.
  const liveIds = state.live.map((s) => s.id).join("\u0000");
  useEffect(() => {
    const present = new Set(state.live.map((s) => s.id));
    for (const key of Object.keys(filesRef.current.directories)) {
      const { sessionId } = splitFileKey(key);
      if (!present.has(sessionId)) dispatchFiles({ kind: "forgetSession", sessionId });
    }
    // `liveIds` is the change signal; `state.live` is read through the closure fresh on each run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveIds]);

  /*
   * Keep the file tree and the `@` picker in step with a directory the agent is writing to (issue #189).
   *
   * ## The defect
   *
   * A listing had no expiry: once a directory answered, that answer was authoritative for the life of
   * the page. So a file the agent created mid-session never appeared, in the tree OR in the composer's
   * `@` picker — both read this cache — and the only cure was restarting the app. The tree also never
   * re-asked, so a file created and then edited showed stale contents.
   *
   * ## Why a timer rather than an fs watch
   *
   * The orchestrator could `fs.watch` each session's cwd, but the cost is the part that decides it.
   * macOS FSEvents is **repo-global**: watching one directory reports every git checkout on the
   * machine, and a project's `.git/index` churns on every `git status`. Filtering that in JavaScript
   * is a firehose for a directory the reader may not even have open. A bounded re-read of directories
   * that are already loaded, only while the window is visible, is proportional to what is actually on
   * screen.
   *
   * ## What keeps it from being a flood
   *
   *   - `staleDirectories` returns only `loaded` directories past `TREE_REREAD_MS`, or whose mtimes say
   *     they already moved. `loading` is skipped so an answer in flight is not discarded.
   *   - The window being hidden stops the whole loop; the reader cannot see an update they are not
   *     looking at.
   *   - The interval is deliberately shorter than the window, so a directory read at t=0 is re-read at
   *     t≈5s rather than at t≈7.5s. A longer interval would make the window the sum of both.
   *   - The reducer returns the SAME state object when nothing is stale, so a tick that finds nothing
   *     to do causes no re-render.
   */
  useEffect(() => {
    if (!focusedId) return;
    const tick = () => {
      if (document.visibilityState === "hidden") return;
      const stale = staleDirectories(filesRef.current, focusedId, Date.now());
      for (const path of stale) listDirectoryFor(focusedId, path, showsHidden(filesRef.current, focusedId));
    };
    const timer = setInterval(tick, TREE_REREAD_MS / 2);
    // A window that was hidden for a while must not stay stale until the next tick after it is shown.
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [focusedId, listDirectoryFor]);
  /**
   * The first prompt behind a rail row, for its label when nobody named it.
   *
   * Two sources, deliberately, because they cover different rows:
   *
   *   - a LIVE session's prompt comes from its transcript — a session started seconds ago has its question in memory
   *     and no file worth re-reading yet, and the rail must not show `s4` for a question the reader can already see;
   *   - a row with no process falls back to the history page's `firstMessage`, which is the persisted first line.
   *
   * Identity-stable via `useCallback` on `state.transcripts` and `state.history` only, so it changes when either
   * source does and not on every streaming delta.
   */
  const rowPrompt = useCallback(
    (row: RosterRow): string | undefined => {
      // A live session wins: its transcript is the current conversation, and its first message is what the reader
      // wrote most recently.
      if (row.session !== undefined) {
        const live = firstPromptFor(state, row.session.id);
        if (live !== undefined) return live;
      }
      return state.history.find((entry) => entry.path === row.entry.path)?.firstMessage || undefined;
    },
    [state],
  );

  const rosterView = useMemo(
    () => rosterRows(state.roster, state.live, state.forgotten),
    [state.roster, state.live, state.forgotten],
  );

  const focusedPath =
    focused?.sessionFile ??
    (focused === undefined && state.focusedId !== undefined && state.roster.some((entry) => entry.path === state.focusedId)
      ? state.focusedId
      : undefined);

  const rowAge = useCallback(
    (row: RosterRow): string | undefined => {
      const entry = state.history.find((candidate) => candidate.path === row.entry.path);
      return entry === undefined ? undefined : formatAge(entry.modifiedMs);
    },
    [state.history],
  );

  const tabItems = useMemo<TopbarTab[]>(() => {
    const byPath = new Map(rosterView.map((row) => [row.entry.path, row]));
    const items: TopbarTab[] = [];
    for (const path of sessionTabs.paths) {
      const row = byPath.get(path);
      if (row === undefined) continue;
      const prompt = rowPrompt(row);
      items.push({
        path,
        label: row.session !== undefined ? displayName(row.session, prompt) : rosterLabel(row.entry, prompt),
        stateWord: row.session === undefined ? "stopped" : stateLabel(row.session),
        state: row.session?.state ?? "stopped",
        scratch: row.session?.scratch === true || row.entry.scratch === true,
      });
    }
    return items;
  }, [rosterView, rowPrompt, sessionTabs.paths]);

  const overviewRows = useMemo<OverviewRow[]>(
    () =>
      rosterView.map((row) => {
        const prompt = rowPrompt(row);
        const scratch = row.session?.scratch === true || row.entry.scratch === true;
        return {
          path: row.entry.path,
          label: row.session !== undefined ? displayName(row.session, prompt) : rosterLabel(row.entry, prompt),
          cwd: row.session?.cwd ?? row.entry.cwd,
          scratch,
          scratchId: row.session?.id ?? shortSessionId(row.entry.path),
          state: row.session?.state ?? "stopped",
          stateWord: row.session === undefined ? "stopped" : stateLabel(row.session),
          age: rowAge(row),
          contextPercent: row.session?.contextPercent,
          hasProcess: hasProcess(row.session),
        };
      }),
    [rosterView, rowPrompt, rowAge],
  );

  useEffect(() => {
    prefs.set(TABS_KEY, serializeTabs(sessionTabs));
  }, [prefs, sessionTabs]);

  useEffect(() => {
    if (tab !== "sessions" && overviewOpen) setOverviewOpen(false);
  }, [tab, overviewOpen]);

  useEffect(() => {
    if (!state.ready || !rosterLoaded) return;
    const valid = new Set(rosterView.map((row) => row.entry.path).filter((path) => path.startsWith("/")));
    setSessionTabs((current) => reconcileTabs(current, valid));
  }, [state.ready, rosterLoaded, rosterView]);

  useEffect(() => {
    if (!state.ready || focusedPath === undefined) return;
    if (!rosterView.some((row) => row.entry.path === focusedPath)) return;
    setSessionTabs((current) => openTab(current, focusedPath));
  }, [state.ready, focusedPath, rosterView]);

  useEffect(() => {
    if (!state.ready || !rosterLoaded || restoredTabsRef.current) return;
    restoredTabsRef.current = true;
    const active = sessionTabs.activePath;
    if (active !== undefined && active !== focusedPath && rosterView.some((row) => row.entry.path === active)) {
      dispatch({ kind: "focusRow", key: active });
    }
  }, [state.ready, rosterLoaded, sessionTabs.activePath, focusedPath, rosterView]);

  const transcript = transcriptFor(state, focused?.id);
  const fleet = fleetCounts(state);

  /*
   * Ask for the focused session's toolset (issue #274).
   *
   * A check behind a button would only run when the reader already suspects the answer; this asks when the session is
   * focused and the peer can answer (`supportsToolset`). It does not reload anything — Pi Central ships no custom Pi
   * extension (ADR-0029); the readout only tells the reader whether starting a new session would pick up changes.
   */
  const toolsetWanted = supportsToolset(state.install?.protocol);
  const toolsetSessionId = focused?.id;
  useEffect(() => {
    if (!toolsetWanted || toolsetSessionId === undefined) return;
    send({ kind: "toolset", sessionId: toolsetSessionId });
  }, [toolsetWanted, toolsetSessionId, send]);
  // HOME arrives with the first snapshot, so it is undefined until then. Paths render in full
  // for that instant rather than showing a wrong abbreviation.
  const home = state.home;
  const unisolated = hasUnisolatedSession(state);

  /*
   * The roster, persisted (issue #89).
   *
   * Read ONCE on mount, then written whenever it changes. `roster.ts` explains why this is a view preference, and
   * it is read through `parseRoster` rather than trusted, for the reason `panel.ts` gives: the value outlives
   * upgrades and is shared with whatever else can reach the store.
   *
   * The store is the shared one since issue #285. Before that it was `localStorage`, which the desktop shell lost on
   * every launch because each launch loads the UI from a different port — and this list, rebuilt from the live
   * sessions in spawn order, is why "the roster came back reordered" and "the roster was never stored" looked
   * identical from the outside.
   */
  useEffect(() => {
    const restored = parseRoster(prefs.get(ROSTER_PREFS_KEY));
    dispatch({ kind: "loadRoster", entries: restored.entries, forgotten: restored.forgotten });
    setRosterLoaded(true);
  }, [prefs]);

  /*
   * Everything this process is running belongs in the roster.
   *
   * Adding to the ONE list is correct and cannot duplicate: `addToRoster` matches by file and merges in place.
   * (The bug that produced every session twice came from a SECOND list derived from `live`, not from this.)
   *
   * A session with no `sessionFile` yet is skipped — Pi reports it after `get_state`, and remembering a handle
   * would point at a different session after the next restart.
   */
  useEffect(() => {
    for (const session of state.live) {
      const entry = rosterEntryFor(session);
      if (entry !== undefined) {
        /*
         * `running` is what spends a removal (issue #204), and it must be `hasProcess` rather than `isRunning`.
         *
         * Without the flag a stopped session — still in `live`, because `stopped` is a state and not an absence (C3)
         * — was re-added here immediately after the reader removed it. With `isRunning` the fix was half done: that
         * predicate includes `failed`, so removing a FAILED row was undone by the next broadcast, which is the
         * intermittently-reported half of this bug. `hasProcess` asks the question this needs — "is there work whose
         * row must not be hidden" — and a failed or stopped session is not.
         */
        dispatch({ kind: "remember", entry, running: hasProcess(session) });
      }
    }
  }, [state.live]);

  // Persist whatever the rail is showing. One writer, so the store cannot drift from what is rendered.
  useEffect(() => {
    prefs.set(ROSTER_PREFS_KEY, serializeRoster(state.roster, state.forgotten));
  }, [prefs, state.roster]);

  /*
   * RESUME-ON-SEND (issue #89).
   *
   * A parked prompt waits for the session it belongs to. Resuming spawns a process that answers with a NEW
   * handle, so the message is parked against the durable path and sent when a live session with that file
   * appears — then focus moves to it, because the reader is now talking to that session.
   *
   * The prompt is consumed exactly once: `clearPendingPrompt` after the send, so a second `session` event for
   * the same file cannot send it twice.
   */
  useEffect(() => {
    const pending = state.pendingPrompt;
    if (pending === undefined) return;
    const session = sessionForPendingPrompt(pending, state.live);
    if (session === undefined) return;
    dispatch({ kind: "clearPendingPrompt" });
    dispatch({ kind: "focusRow", key: session.id });
    send(
      session.state === "streaming" && pending.behavior !== undefined
        ? { kind: "prompt", sessionId: session.id, message: pending.message, behavior: pending.behavior }
        : { kind: "prompt", sessionId: session.id, message: pending.message },
    );
    setFollowToken((n) => n + 1);
  }, [state.pendingPrompt, state.live, send]);

  /*
   * A first prompt typed on the no-session landing.
   *
   * Submitting from the landing starts a scratch session and parks the message; this sends it as soon as that
   * session is idle, and puts the text back in the landing composer when the start was refused or the session
   * died before the prompt left. The decision lives in `startPromptDecision` so every branch is testable without
   * mounting the shell.
   */
  useEffect(() => {
    const pending = state.startPrompt;
    const decision = startPromptDecision(pending, state.live);
    if (pending === undefined || decision === undefined || decision.action === "wait") return;
    if (decision.action === "restore") {
      dispatch({ kind: "clearStartPrompt" });
      setDrafts((previous) =>
        previous[LANDING_KEY] !== undefined && previous[LANDING_KEY].trim().length > 0
          ? previous
          : { ...previous, [LANDING_KEY]: pending.message },
      );
      return;
    }
    const sent = send({
      kind: "prompt",
      sessionId: decision.sessionId,
      message: pending.message,
      ...(pending.images !== undefined && pending.images.length > 0 ? { images: pending.images } : {}),
    });
    dispatch({ kind: "clearStartPrompt" });
    if (!sent) {
      setDrafts((previous) => ({ ...previous, [LANDING_KEY]: pending.message }));
      return;
    }
    setAttachments((previous) => ({ ...previous, [LANDING_KEY]: [] }));
    setFollowToken((n) => n + 1);
  }, [state.startPrompt, state.live, send]);

  /**
   * Rename the focused session (issues #78, #79).
   *
   * One function for the header, the rail row and the Inspector, so the three cannot disagree about what a
   * rename does. Only a LIVE session can be renamed: Pi performs it over RPC (`set_session_name`), so a row whose
   * process is gone has no one to ask — the control is not offered there rather than offered and refused.
   */
  const renameFocused = useCallback(
    (name: string) => {
      if (!focused) return;
      send({ kind: "rename", sessionId: focused.id, name });
    },
    [focused, send],
  );

  /** Reopen a session and record exactly which request the next session event is answering. */
  const resumeWith = useCallback(
    (target: { path: string }) => {
      dispatch({ kind: "expectNewSession", file: target.path, operation: "resume" });
      if (!send({ kind: "resume", path: target.path })) dispatch({ kind: "cancelPendingSession" });
    },
    [send],
  );

  const onStartSession = useCallback(() => {
    // Ask for focus BEFORE the control goes out: the orchestrator answers `start` with the new `session`
    // event synchronously, so the intent has to be in the store when that event lands (issue #144).
    dispatch({ kind: "expectNewSession", operation: "start" });
    if (!send({ kind: "start" })) dispatch({ kind: "cancelPendingSession" });
  }, [send]);

  /**
   * Submit the prompt typed on the no-session landing.
   *
   * There is no session to address yet, so this starts a scratch session and parks the prompt; the effect above
   * sends it once the new session is idle. A start already in flight (the startup scratch, or an earlier landing
   * submit) is reused rather than spending a second process on the same prompt.
   */
  const startLandingPrompt = useCallback(
    (message: string) => {
      const images = toPromptImages(attachmentsRef.current[LANDING_KEY] ?? []);
      if (!state.focusNextNewSession || state.focusNextOperation !== "start") {
        dispatch({ kind: "expectNewSession", operation: "start" });
        if (!send({ kind: "start" })) {
          dispatch({ kind: "cancelPendingSession" });
          return;
        }
      }
      dispatch({
        kind: "queueStartPrompt",
        message,
        ...(images.length > 0 ? { images } : {}),
      });
    },
    [send, state.focusNextNewSession, state.focusNextOperation],
  );

  /*
   * A window with nothing running opens one scratch session, ready for its first prompt.
   *
   * This is deliberately decided on the FIRST ready snapshot only. A later empty fleet is the result of
   * the reader's actions and must not spawn work they did not ask for. The tab-scoped claim also covers a
   * reload while the first start is in flight; setup screens keep their own explicit start action.
   */
  const startupSnapshotChecked = useRef(false);
  useEffect(() => {
    if (!state.ready || startupSnapshotChecked.current) return;
    startupSnapshotChecked.current = true;
    const setupBlocked = choosingSandbox || boxSetupRequired || readyForFirstSession !== undefined;
    if (claimStartupScratch(
      { ready: state.ready, liveCount: state.live.length, setupBlocked },
      updateMarks,
      startupWindowMark,
    )) {
      onStartSession();
    }
  }, [state.ready, state.live.length, choosingSandbox, boxSetupRequired, readyForFirstSession, onStartSession, updateMarks, startupWindowMark]);

  /**
   * Ask for the chooser's places, or for one directory inside them (issue #76, ADR-0012).
   *
   * `path === undefined` asks for the roots. The loading marker is set only for a directory, because the roots have
   * no row to mark: the pane renders "Reading your places…" from `roots === undefined`, which is already the state
   * it is in.
   */
  const onListPlaces = useCallback(
    (path: string | undefined, includeHidden: boolean) => {
      /*
       * A request for the ROOTS is the sheet opening, so the listings it cached last time are dropped first.
       *
       * Without this, a folder created while the sheet was closed is missing from a listing the reader descends into —
       * the same staleness #189 fixed for the file tree, which had no expiry at all. One extra directory read per
       * descent is the price, and it is the read the reader asked for.
       */
      if (path === undefined) dispatchPlaces({ kind: "reload" });
      else dispatchPlaces({ kind: "listingLoading", path });
      send({
        kind: "listPlaces",
        ...(path === undefined ? {} : { path }),
        ...(includeHidden ? { includeHidden: true } : {}),
      });
    },
    [send],
  );

  const onOpenDirectory = useCallback(
    (cwd: string) => {
      dispatch({ kind: "expectNewSession", operation: "start" });
      if (!send({ kind: "start", cwd })) {
        dispatch({ kind: "cancelPendingSession" });
        return false;
      }
      // Remember a folder only after the reader chose to start there and the request was sent.
      rememberOpenedDirectory(cwd);
      setSheetOpen(false);
      setTab("sessions");
      return true;
    },
    [send, rememberOpenedDirectory],
  );

  const onAnswer = useCallback(
    (dialogId: string, answer: DialogAnswer) => {
      if (!focused) return;
      send({ kind: "answerDialog", sessionId: focused.id, dialogId, answer });
    },
    [focused, send],
  );

  // --- the keyboard -------------------------------------------------------------------------

  /**
   * Stop the focused session, through the confirmation.
   *
   * The SAME dialog the header's stop button opens — `⌘.` must not grow a second, faster path that skips the question.
   * Nothing here sends `stop`: `ConfirmStop` does, so there is exactly one place where a run is ended.
   *
   * A focus that is a roster PATH rather than a handle is the stopped-session view: it may still have a live session
   * object (C3), so the lookup is by file as well as by handle.
   */
  const requestStop = useCallback(() => {
    const session =
      focusedSession(state) ?? state.live.find((live) => live.sessionFile === state.focusedId);
    if (session === undefined) return false;
    /*
     * `hasProcess`, not "is it not stopped": `failed` and `registered` have nothing to stop, and a confirmation
     * whose only possible outcome is a refusal teaches the reader that the key is unreliable.
     */
    if (!hasProcess(session)) {
      dispatch({ kind: "noteError", message: `There is nothing to stop: “${displayName(session)}” is not running.` });
      return true;
    }
    setConfirmStop(session);
    return true;
  }, [state]);

  /**
   * Ask to delete the focused session's transcript (issue #150, by keyboard).
   *
   * ## Why the running case is refused HERE as well as in the orchestrator
   *
   * The orchestrator's refusal (`transport.ts`, `deleteSession`) is the authority and stays: deletion is keyed on the
   * file, and it will not unlink one a process is writing to. But it is an ANSWER, and a key that produces only an
   * notice is a key that looks broken — the reader pressed something and nothing happened except a complaint.
   *
   * So the same rule is applied before the dialog: a session with a process is told, in the same words the
   * orchestrator would use, to stop it first. One rule stated twice is a drift risk, and it is taken knowingly —
   * the alternative is a confirmation dialog for an action that is known to be impossible.
   */
  const requestDeleteFocused = useCallback(() => {
    /*
     * Two shapes, because a focused row is one of two things: a live session, or a roster entry with no process. The
     * row wins when there is no live session, which is exactly the stopped-session view. Both are read to a common
     * `{file, label, cwd}` here so the rest of the function has one case, not two.
     */
    const target = focusedSession(state);
    const row = focusedStoppedRow(state);
    let named: PendingDelete | undefined;
    if (target?.sessionFile !== undefined) {
      const live = hasProcess(target);
      if (live && !supportsStopAndDelete(state.install?.protocol)) {
        dispatch({
          kind: "noteError",
          message:
            `Cannot delete this transcript: it is open in the running session “${displayName(target)}”. ` +
            `Stop it first, then delete it — deleting now would remove a file the process is still writing to.`,
        });
        return true;
      }
      named = {
        paths: [target.sessionFile],
        label: displayName(target),
        cwd: target.cwd,
        ...(live ? { willStop: true } : {}),
        ...(target.scratch ? { scratchWorkspace: target.cwd } : {}),
      };
    } else if (row !== undefined) {
      named = {
        paths: [row.entry.path],
        label: rosterLabel(row.entry, stoppedHistory?.firstMessage),
        ...(row.entry.cwd === undefined ? {} : { cwd: row.entry.cwd }),
        ...(row.entry.scratch === true && row.entry.cwd !== undefined ? { scratchWorkspace: row.entry.cwd } : {}),
      };
    }
    if (named === undefined) return false;

    setPendingDelete(named);
    return true;
  }, [state, stoppedHistory]);

  const askStopAndDelete = useCallback((session: LiveSession) => {
    if (session.sessionFile === undefined) return;
    setPendingDelete({
      paths: [session.sessionFile],
      label: displayName(session),
      cwd: session.cwd,
      willStop: true,
      ...(session.scratch ? { scratchWorkspace: session.cwd } : {}),
    });
  }, []);

  const askDeleteTranscript = useCallback(
    (path: string, label: string, cwd: string | undefined, scratch: boolean | undefined) => {
      setPendingDelete({
        paths: [path],
        label,
        ...(cwd === undefined ? {} : { cwd }),
        ...(scratch === true && cwd !== undefined ? { scratchWorkspace: cwd } : {}),
      });
    },
    [],
  );

  /**
   * Forget the focused session (issue #253, by keyboard).
   *
   * ## Why this one has no dialog
   *
   * Stop and delete each ask, and this does not, and the difference is the action rather than a matter of taste.
   * `forget` removes the ROW and keeps the transcript (the store's `forget` case says so in full), a running session
   * un-forgets itself on its next broadcast, and History still lists the file — so the action can be undone by resuming
   * it, and there is nothing irreversible to confirm. A dialog here would be friction around a reversible act, which is
   * exactly the pattern that trains a reader to dismiss dialogs without reading them.
   *
   * ## Why it routes through the same two lookups as the buttons
   *
   * A focused row is one of two things — a live session, or a roster entry with no process — and the three Forget
   * buttons in this file each reach for a different one. Rather than pick, this takes whichever exists, in the same
   * order `requestDeleteFocused` does, so the key and the buttons cannot disagree about WHICH session they mean.
   */
  const requestForgetFocused = useCallback(() => {
    const target = focusedSession(state);
    const path = target?.sessionFile ?? focusedStoppedRow(state)?.entry.path;
    if (path === undefined) {
      /*
       * Says why nothing happened, in the app's one error surface. A key that silently does nothing reads as broken,
       * and the reason here is not obvious: with no session focused there is nothing to forget, and the reader may
       * have believed the rail's highlighted page was a selection.
       */
      dispatch({
        kind: "noteError",
        message: "There is nothing to forget: no session is focused. Choose one in the list, then press ⌘F again.",
      });
      return;
    }
    dispatch({ kind: "forget", path });
  }, [state]);

  const selectSessionTab = useCallback((path: string) => {
    dispatch({ kind: "focusRow", key: path });
    setTab("sessions");
    setSessionTabs((current) => activateTab(current, path));
  }, []);

  const closeSessionTab = useCallback(
    (path: string) => {
      const next = closeTab(sessionTabs, path);
      setSessionTabs(next);
      if (focusedPath !== path) return;
      if (next.activePath !== undefined && next.paths.includes(next.activePath)) {
        dispatch({ kind: "focusRow", key: next.activePath });
      } else {
        dispatch({ kind: "clearFocus" });
      }
    },
    [sessionTabs, focusedPath],
  );

  const openOverview = useCallback(() => setOverviewOpen(true), []);
  const closeOverview = useCallback(() => {
    setOverviewOpen(false);
    if (typeof document !== "undefined") {
      document.querySelector<HTMLButtonElement>(".rail-overview")?.focus();
    }
  }, []);

  /**
   * The shell's bindings, keyed by the registry's ID.
   *
   * ## Why a map of ids rather than a `switch` on the event
   *
   * `shortcuts.ts` is the single list of chords, and this map must answer every id it marks `shell: true`. That
   * pairing is what `shortcuts.test.mjs` asserts by NAME, so a binding added to the registry cannot arrive without a
   * handler, and a handler cannot survive the removal of its chord. A `switch (event.key)` would make the registry a
   * description of the code rather than the thing the code obeys.
   */
  const shellShortcuts: Readonly<Record<string, () => void>> = useMemo(
    () => ({
      "session.start": onStartSession,
      "session.openDirectory": () => setSheetOpen(true),
      "session.stop": () => {
        requestStop();
      },
      "session.delete": () => {
        /*
         * Gated exactly like the buttons that offer it: an orchestrator too old to delete must not be asked, because
         * the refusal would be `bad control: unknown kind 'deleteSession'` — a symptom with no fix in it.
         */
        if (!supportsDelete(state.install?.protocol)) {
          dispatch({ kind: "noteError", message: "This orchestrator cannot delete sessions. Restart it to update it." });
          return;
        }
        requestDeleteFocused();
      },
      "session.forget": requestForgetFocused,
      "session.copyWorkspacePath": () => {
        if (focused?.cwd === undefined || focused.scratch) {
          dispatch({ kind: "noteError", message: "There is no project workspace path to copy for this session." });
          return;
        }
        void copyWorkspace(focused.cwd);
      },
      "page.sessions": () => setTab("sessions"),
      "page.history": () => setTab("history"),
      "settings.open": () => setSettingsOpen(true),
      "view.focus": () => setRailPrefsAndPersist((current) => ({ ...current, focus: !current.focus })),
      "keys.show": () => setKeysOpen((open) => !open),
    }),
    [
      onStartSession,
      requestStop,
      requestDeleteFocused,
      requestForgetFocused,
      copyWorkspace,
      focused,
      setRailPrefsAndPersist,
      state.install?.protocol,
    ],
  );

  const overlayPolicy = shellOverlayPolicy({
    modal: pendingDelete !== undefined || confirmStop !== undefined || settingsOpen || modelListOpen || historyModalOpen || keysOpen || sheetOpen,
    overview: overviewOpen,
    railDrawer: railOverlay || railPinnedOpen,
    setupPage: boxSetupRequired || choosingSandbox || readyForFirstSession !== undefined,
  });

  /**
   * The one window listener that resolves registry chords.
   *
   * What it does is deliberately thin. The DECISION — is this a chord, is it the shell's, is a dialog in the way, is
   * the caret in a field — is `resolveShortcut`'s, because that is a ladder whose order is the behaviour and an order
   * inline in an effect can only be tested by mounting the whole app over a socket. What is left here is the wiring:
   * read the arguments, look up the handler by the registry's id, act.
   *
   * Capture phase, so the shell sees the keystroke BEFORE the composer and the escape ladder — which is what lets
   * `⌘.` and `⌘⌫` mean the same thing no matter where the caret is.
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || boxSetupRequired || choosingSandbox || readyForFirstSession !== undefined) return;
      /*
       * The whole guard ladder is `resolveShortcut`'s, not this listener's: it is a sequence of conditions that must
       * stay in one order, and an order that lives inside an effect can only be tested by mounting the app and opening
       * a socket. `shortcuts.test.mjs` drives every step of it directly.
       */
      const shortcut = resolveShortcut(event, {
        // The model list editor is a modal too (issue #265): a chord acting on the session behind it would be a
        // keystroke aimed at a surface the reader is not looking at — the same rule as a delete confirmation.
        modalOpen: overlayPolicy.keyboardOwned,
        keysOpen,
        sheetOpen,
        inField: isEditableTarget(event.target as TargetLike | null),
      });
      if (shortcut === undefined) return;
      const handler = shellShortcuts[shortcut.id];
      // A registry entry with no handler is a declaration nobody obeys. The type cannot express this (the ids are
      // strings), so `shortcuts.test.mjs` asserts it by name and this line is only the last resort.
      if (handler === undefined) return;
      event.preventDefault();
      handler();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [shellShortcuts, overlayPolicy.keyboardOwned, keysOpen, sheetOpen, boxSetupRequired, choosingSandbox, readyForFirstSession]);

  const platform = detectPlatform(typeof navigator === "undefined" ? undefined : navigator.userAgent);
  const boxConnection: BoxSetupConnection = {
    connected: connectionStatus === "open",
    ...(focused === undefined ? {} : { project: focused.cwd }),
    reply: boxProfileReply,
    send,
  };

  function finishBoxSetup() {
    setTab("sessions");
    setUnfinishedBoxProfile(undefined);
    setBoxSelectionOpen(false);
    setBoxSetupReady(undefined);
  }

  /** Setup’s next action: a scratch session, or a project when the reader asked for one. */
  function startSetupSession(cwd?: string) {
    if (cwd === undefined) {
      onStartSession();
      finishBoxSetup();
      return;
    }
    if (onOpenDirectory(cwd)) finishBoxSetup();
  }

  const noticeStack = (
    <ToastStack
      notices={state.notices}
      onDismiss={(id) => dispatch({ kind: "dismissNotice", id })}
      onDismissAll={() => dispatch({ kind: "dismissAllNotices" })}
      /* One shell policy covers true modals, covering sheets, the overview, and the rail drawer. */
      hiddenByModal={overlayPolicy.noticesHidden}
    />
  );

  if (readyForFirstSession !== undefined) {
    return (
      <div className="box-setup-shell">
        {noticeStack}
        <main className="box-setup-page">
          <div className="box-setup-flow">
            <BoxSetupComplete
              picker={supportsPlaces(state.install?.protocol) ? { home: state.home } : undefined}
              connected={boxConnection.connected}
              onStartFirstSession={startSetupSession} onOpenDashboard={finishBoxSetup} />
          </div>
        </main>
      </div>
    );
  }

  if (choosingSandbox && sandboxSelection !== undefined) {
    return (
      <div className="box-setup-shell">
        {(updateNotice !== undefined || reloadBlocked) && (
          <UpdateBanner message={updateNotice ?? ""}
            {...(reloadBlocked ? { blockedMessage: BLOCKED_RELOAD_MESSAGE } : {})} onReload={reloadForUpdate} />
        )}
        {noticeStack}
        <BoxProfileSelectionPage facts={sandboxSelection} connection={boxConnection}
          finder={supportsPlaces(state.install?.protocol) ? { home: state.home, places, onListPlaces } : undefined}
          onExit={() => setBoxSelectionOpen(false)} />
      </div>
    );
  }

  if (boxSetupRequired && boxProfile !== undefined) {
    return (
      <div className="box-setup-shell">
        {(updateNotice !== undefined || reloadBlocked) && (
          <UpdateBanner message={updateNotice ?? ""}
            {...(reloadBlocked ? { blockedMessage: BLOCKED_RELOAD_MESSAGE } : {})} onReload={reloadForUpdate} />
        )}
        {noticeStack}
        <BoxSetupPage key={boxProfile.path} facts={boxProfile} connection={boxConnection}
          picker={supportsPlaces(state.install?.protocol) ? { home: state.home } : undefined}
          onStartFirstSession={startSetupSession} onOpenDashboard={finishBoxSetup} />
      </div>
    );
  }

  /*
   * The startup gate: until the first snapshot has arrived, everything the shell would show is a guess.
   *
   * The snapshot is what says which sessions exist and where history lives. Rendering the rail without it produced
   * `No sessions yet` over a store holding 83 sessions — the worst of both worlds, because the text is confident and
   * wrong. Sequenced: connecting → waiting for the first snapshot → the shell.
   */
  if (!state.ready) {
    return (
      <div className="app app-booting">
        <header className="topbar">
          {/* No second `<h1>`: the shell's wordmark is the page's only top-level heading, and it exists on the very
              next render. This is a mark and a connection state, not a second document. */}
          <div className="wordmark">
            <img className="wordmark-mark" src={logoIcon} alt="" aria-hidden="true" />
            <span className="visually-hidden">Pi Central</span>
          </div>
          <div className="topbar-right">
            <span className={`conn conn-${connectionStatus}`}>
              <span className="conn-dot" aria-hidden="true" />
              <span>{connectionStatus === "open" ? "connected" : connectionStatus === "connecting" ? "connecting…" : "disconnected"}</span>
              {connectionDetail && <span className="hint">· {connectionDetail}</span>}
            </span>
          </div>
        </header>
        <div className="boot-panel">
          <LoadingNote
            text={connectionStatus === "open" ? "Loading your sessions…" : connectionStatus === "connecting" ? "Connecting to Pi Central…" : "Waiting for the orchestrator…"}
          />
        </div>
        {noticeStack}
      </div>
    );
  }

  return (
    /*
      The app root carries the reader's mode as ONE class (issue #275, second slice).
      
      `is-focus` is what "the window is the conversation" means, and it is a class rather than a prop threaded through
      four components for one reason: what it changes is which surfaces are laid out at all, which is stylesheet
      territory. Reading the stylesheet's focus section is then a complete answer to "what does the mode do".
    */
    <div className={appClass("app", railPrefs, panel.collapsed)}>
      <header className="topbar">
        {/*
          The MARK only, with the name kept as an accessible heading.

          The word "Pi Central" beside the mark was the only decorative element in a strip whose job is
          state and controls — and the name was already carried by the window title, the dock icon, the
          About panel and the favicon. The `<h1>` stays because it is the only one in the app (a page with
          no top-level heading is a navigation problem for a screen reader), so the text is present but
          not drawn.

          `alt=""` on the image, unchanged: an `alt` here plus the hidden text would announce the product
          name twice.
        */}
        <h1 className="wordmark">
          <img className="wordmark-mark" src={logoIcon} alt="" aria-hidden="true" />
          <span className="visually-hidden">Pi Central</span>
        </h1>
        <TopbarTabs
          tabs={tabItems}
          activePath={focusedPath}
          onSelect={selectSessionTab}
          onClose={closeSessionTab}
        />
        <div className="topbar-right">
          {/*
            The counters are separate elements, so a separator has to be in the DOM or the text runs
            together — measured in a real window: "9 sessions3 scratch". `styles.css` claimed the separator
            was "rendered by the component" and it never was; `gap: 0` removed the only visual spacing.
            A real `·` character (not a pseudo-element) keeps the text readable when CSS is dropped.
          */}
          <div className="fleet">
            <span>
              {fleet.total} session{fleet.total === 1 ? "" : "s"}
            </span>
            {fleet.running > 0 && <span>· {fleet.running} running</span>}
            {fleet.scratch > 0 && <span>· {fleet.scratch} scratch</span>}
            {fleet.needs > 0 && <span className="fleet-needs">· {fleet.needs} need you</span>}
          </div>
          <span className={`conn conn-${connectionStatus}`}>
            <span className="conn-dot" aria-hidden="true" />
            <span>
              {connectionStatus === "open"
                ? "connected"
                : connectionStatus === "connecting"
                  ? "connecting…"
                  : "disconnected"}
            </span>
            {connectionDetail && <span className="hint">· {connectionDetail}</span>}
          </span>
        </div>
      </header>

      {/*
        Unsandboxed sessions announced at the top of the window, not only in the inspector.
        The design specified this banner and the CSS for it was written, but nothing rendered it
        — so `--direct` mode was visible only as a chip in a side panel, which is the wrong
        prominence for "the agent has your account's access".
      */}
      {unisolated && (
        <div className="direct-banner" role="alert">
          <strong>Direct mode: sessions are not sandboxed</strong>
          <span>
            These sessions run pi with your account's access. Everything else in Pi Central is
            unaffected; start new sessions with the sandbox to change it.
          </span>
        </div>
      )}

      {/*
        The stale-page banner sits above the notices (issues #184, #213): it names a condition about
        the WINDOW, not about a session, and its Reload button is the one recovery action a standalone
        PWA window does not otherwise have. When a reload is warranted but would discard unsent work,
        the same banner says so and withholds the button rather than offering something it will refuse.
      */}
      {(updateNotice !== undefined || reloadBlocked) && (
        <UpdateBanner
          message={updateNotice ?? ""}
          {...(reloadBlocked ? { blockedMessage: BLOCKED_RELOAD_MESSAGE } : {})}
          onReload={reloadForUpdate}
        />
      )}

      {noticeStack}

      {/*
        NO BACKDROP FOR A PREVIEW.

        The backdrop exists so a SUMMONED drawer can be dismissed by clicking away from it. A preview was not summoned:
        it appeared under a pointer that is still moving, and it goes the moment that pointer leaves. Dimming the window
        for it — or worse, letting a click on the dim close a list the reader never opened — would make a glance cost a
        commitment.
      */}
      {railOverlay && (
        /*
          The backdrop is the drawer's close affordance for a pointer, and it is a real button so it is reachable by
          keyboard too. `aria-label` because an unlabelled button riding over the whole workspace announces as
          "button" and nothing else.

          Rendered for a rail the READER hid as well as for one the window forced (issue #275), since both are the same
          overlay.
        */
        <button
          type="button"
          className="rail-backdrop"
          aria-label="Close the session list"
          onClick={() => setRailOpen(false)}
        />
      )}

      {/*
        The app's own navigation, on the left edge: reachable from anywhere, about the whole app rather
        than about one session. The window is a ROW of [bar][panes] so both bars are edges of the window
        rather than cards inside it — see `styles.css`'s activity-bar section for the geometry decision.
      */}
      <div className="shell">
        {/*
            THE PAGES, and only the pages.

            Reported from use: *"the navigation hierarchy is broken. The session icon becomes the target of the
            navigation steps: when navigating back from e.g. history or settings, users need to click it to see the
            transcript (which is the actual navigation target). But it is also the target to toggle the sidebar session
            roster."*

            That was exact, and the cause was structural: the item did BOTH jobs in one handler, so from History one
            press meant two things and the second depended on state the reader could not see. The bar promises that the
            left bar chooses a PAGE — `ActivityBar`'s own note says so — and a destination that also rearranges the
            layout it navigates to is not a destination.

            So the two are separated by the only rule that makes them safely separable:

              - **Sessions** is a DESTINATION. It opens the page and changes nothing else. Idempotent, always: pressing
                it from anywhere lands on the same picture, whatever the roster is doing.
              - **The roster toggle** is a control of the REGION, not of a page. It lives ABOVE the page group and
                behind the bar's rule, which is exactly where `ActivityBar` puts the right panel's toggle for the same
                reason — a control of the region and a destination are different kinds of thing, and the mark that says
                so is the rule between them.

            That is also why the roster toggle is not merely a second button in the same group: grouping is the
            hierarchy. A reader who sees two marks in one group reads two destinations.
        */}
        <ActivityBar
          side="left"
          label="Main"
          items={[
            {
              id: "activity-left-sessions",
              label: "Sessions",
              /*
                The mark is a speech bubble (`NavIcons.tsx`), and the reason it is drawn rather than typed is recorded
                there: at 16px the old `◪` was a filled quadrant whose "page with something said in it" reading lived
                in this comment, not in the picture.
              */
              icon: "sessions",
              active: tab === "sessions",
              onSelect: () => setTab("sessions"),
            },
            { id: "activity-left-history", label: "History", icon: "history", active: tab === "history", onSelect: () => setTab("history") },
          ]}
          header={
            /*
              THE ROSTER'S OWN CONTROL, above the pages and behind the rule.

              It acts on what is ON THE PAGE, not on a preference — which is the correction after two reports in
              opposite directions:

                - *"why is the roster rendered as a modal"*: this could only produce the overlay from a hidden state;
                - *"the toggle for the roster becomes a noop when in history"*: the roster is the Sessions page's list,
                  so `railShown` is false there whatever the preference says, and pressing this flipped `hidden`
                  with nothing on screen to show for it. That is worse than a no-op — it changed a preference the
                  reader could not see change.

              So the two rungs are "hide what is showing" and "show it", and SHOWING it from another page means going to
              the page that has one. That is not the defect amendment 4 fixed: that was a DESTINATION with a hidden side
              effect on the layout, and this is a toggle whose one visible effect is the thing it names. The reader
              presses "show the session list" and sees the session list.

              Within each rung the width still decides the mechanism, because they are genuinely different: below the
              breakpoint the drawer is the only form the list can take, above it the column is the preference's.
            */
            <button
              type="button"
              className="navrail-item"
              aria-expanded={railShown}
              aria-controls="session-rail"
              aria-label={railShown ? "Hide the session list" : "Show the session list"}
              /*
                THE PREVIEW, on the way in and on the way out.
                
                A grace period on LEAVE and none on ENTER, the same convention the peek tab uses and for the same measured
                reason: moving the pointer diagonally across the corner dips out for a few pixels, and without the delay
                the list strobes — appearing and vanishing while the reader aims. Opening is immediate because a reader
                whose pointer is already here has asked.
                
                Cleared on BLUR as well, not only on leave: a reader who tabs to the control, moves the pointer, then
                leaves has no pointer-leave to fire, and a preview left standing would be a list nobody summoned.
              */
              onPointerEnter={previewEnter}
              onPointerLeave={previewLeave}
              /*
                Opening a preview on FOCUS, and leaving it alone on BLUR.
                
                A keyboard reader who tabs here should see what a pointer reader sees, so focus previews too. But blur must
                NOT close a pinned preview: tabbing to the list itself blurs this control, and closing it then would make
                the list unreachable exactly as the pointer version was (`onBlur` clears only the hover half — see
                `previewLeave`, which the pinned state ignores).
              */
              onFocus={previewEnter}
              onBlur={previewLeave}
              onClick={() => {
                /*
                  A press PROMOTES the preview rather than dismissing it.
                  
                  The reported bug: a preview counted as "shown", so the toggle took the HIDE branch and the list vanished
                  under the click. `togglePeekPinned` states the intent — hover becomes pinned, pinned becomes nothing —
                  and it returns before the ordinary toggle so the two can never both act.
                */
                if (railPeeking) {
                  togglePeekPinned();
                  return;
                }
                if (railShown) {
                  if (railIsDrawer) setRailOpen(false);
                  else setRailPrefsAndPersist((current) => ({ ...current, hidden: true }));
                  return;
                }
                /*
                  SHOW it. The list belongs to one page, so a reader asking for it from History is asking to be taken
                  there — the press has exactly one effect and it is the one the label promised.
                */
                if (tab !== "sessions") setTab("sessions");
                if (railIsDrawer) setRailOpen(true);
                else if (railPrefs.hidden) setRailPrefsAndPersist((current) => ({ ...current, hidden: false }));
              }}
            >
              <NavIcon name="roster" />
              {/* The same hover label the page items carry, so the bar reads as one control family. It states the same
                  action the tooltip and the accessible name do, from one expression. */}
              <span className="navrail-label" aria-hidden="true">
                {railShown ? "Hide the list" : "Show the list"}
              </span>
            </button>
          }
        >
          {/*
            Keyboard help, in the bar's footer beside Settings — the two things a reader looks up rather than does.

            The request was explicit that the keys must be DISPLAYABLE somewhere in the app, and a sheet reachable only
            by the chord that opens it is not: a reader who does not know the chord cannot learn any of them.

            A keycap with a question mark (`NavIcons.tsx`), and neither `⌨` (U+2328) nor a bare `?`. The codepoint is in
            the Technical block, the same block whose `⌫` already rendered as an empty box on this machine —
            `SessionControlBar` records that failure. The bare `?` was the fallback, and at 16px it read as text in a
            button rather than as a control.
          */}
          <button
            type="button"
            className="navrail-item"
            aria-label="Keyboard shortcuts"
            ref={keysTriggerRef}
            onClick={() => setKeysOpen(true)}
          >
            <NavIcon name="keys" />
            <span className="navrail-label" aria-hidden="true">
              {`Keyboard shortcuts (${displayChord(KEYS_CHORD, platform)})`}
            </span>
          </button>
          <button
            type="button"
            className="navrail-item"
            aria-label="Settings"
            ref={settingsTriggerRef}
            onClick={() => setSettingsOpen(true)}
          >
            <NavIcon name="settings" />
            <span className="navrail-label" aria-hidden="true">
              Settings
            </span>
          </button>
        </ActivityBar>

      <div
        className={panesClass}
        style={{ ...railStyle(railPrefs), "--panel-width": `${panel.width}px` } as React.CSSProperties}
      >
        {/*
          The rail is the SESSIONS page's list, not a permanent column.

          Reported from use: "The history panel shows the sessions and the context detail panel from
          sessions. That is a violation of what we wanted the bars to work." Exactly — the bars promise that
          the left bar chooses a PAGE and the right bar offers views of the OPEN CONTEXT. A list of live
          sessions sitting beside the history page is neither: it belongs to the Sessions page.

          `DESIGN.md` §6 already said so for History — "One full-width list, not a rail tail" — and the
          arrangement here is the same rule stated once: page-chosen lists go inside the page's own area.
          Below `RAIL_DRAWER_MAX_WIDTH` the drawer is how the list is reached on the Sessions page, and it is
          not reachable at all on History, which has its own search.
        */}
        {/*
          The rail is MOUNTED on the Sessions page whether or not it is on screen (issue #275).
          
          Two reasons, and the second is the one that decided it:
          
            1. the grid needs the element to exist so `.panes.is-rail-less .rail { display: none }` can be the single
               place that decides visibility — one rendering path, not three;
            2. `⌥↑`/`⌥↓` are registered by the RAIL, because only it knows the order the rows are shown in. A rail that
               was unmounted while hidden would silently take the only keyboard way to walk sessions with it, which is
               exactly the loss the issue's constraint 2 forbids.
        */}
        {tab === "sessions" && (
        <SessionRail
          /*
           * ONE list of rows: the PERSISTED roster, with activity joined in (issue #89).
           *
           * The roster comes from `localStorage`, so it survives a restart, an update and a crash; `live` only
           * fills each row's activity. A row whose session is not running renders as `stopped` and stays where
           * the reader left it — that is the whole point of the issue.
           */
          rows={rosterView}
          /*
            The prompt, for an unnamed session's label (issue #149 follow-up).

            Two sources, because they cover different rows: a LIVE session's prompt is in its transcript (a session
            started seconds ago has no file worth re-reading), and a row with no process falls back to the history
            page's `firstMessage`, which is the persisted first line. Handles are the last resort — see
            `titleFromPrompt` for why they are not the default.
          */
          firstPromptFor={rowPrompt}
          ageFor={rowAge}
          onOpenOverview={openOverview}
          focusedId={state.focusedId}
          openAsDrawer={railOverlay || railPeeking}
          /*
            THE LIST ITSELF EXTENDS THE HOVER AREA (reported: *"leaving the icon closes the roster again"*).
            
            Only while a HOVER preview is showing: a pinned preview outlives the pointer, and a docked column or a
            summoned drawer has no preview to keep alive. Passing them unconditionally would attach hover handlers to the
            column and close nothing — harmless, but it would also mean the drawer had two owners of "when do I close".
          */
          onPeekPointerEnter={railHovering ? previewEnter : undefined}
          onPeekPointerLeave={railHovering ? previewLeave : undefined}
          onCloseDrawer={() => setRailOpen(false)}
          prefs={railPrefs}
          onToggleFolded={toggleRailFolded}
          onFocusRow={(row, viaKeyboard) => {
            // EVERY row is focusable, including one with no live session (issue #89). That is what makes the
            // composer usable for it, and the composer is how resume-on-send starts the session again.
            // Focus is local: a view change between rows, not a restart (C2).
            dispatch({ kind: "focusRow", key: rowKeyOf(row) });
            setTab("sessions");
            setOverviewOpen(false);
            /*
              What happens to a SUMMONED rail depends on how the row was chosen (issue #275).
              
                - a pointer selection closes the overlay: leaving it open would cover the conversation just selected;
                - `⌥↑`/`⌥↓` keeps it open AND summons it if it was away — a list that vanished at every step would make
                  the keys unusable, and stepping through rows nobody can see would be worse.

              A DOCKED rail is untouched either way: it is beside the conversation, not over it.
            */
            if (viaKeyboard) setRailOpen(true);
            else if (railOverlay) setRailOpen(false);
          }}
          /*
            A whole group, selected with one click, then deleted with one confirmation.

            This is the answer to the reported chore: *"stopping several finished sessions and deleting it, both with
            manual dialog confirmations"* means the reader is looking at a list of finished work and wants to clear
            it. The Group heading is the only place that knows which rows those are, so the control lives there and
            hands the exact list back — no second definition of "finished" to drift from `groupOf`.

            The dialog is the SAME one every other delete uses (`PendingDelete`), which is what makes the bulk path
            safe rather than a second, less careful implementation of the irreversible action.
          */
          {...(supportsDelete(state.install?.protocol)
            ? {
                onSelectGroup: (rows: RosterRow[]) => {
                  const paths = rows
                    .map((row) => row.entry.path)
                    // A row with no durable file cannot be deleted by path: the orchestrator addresses transcripts,
                    // and `live:s3` is a render key, not a file. Filtered rather than passed on to fail there.
                    .filter((path) => path.startsWith("/"));
                  if (paths.length === 0) return;
                  setPendingDelete({
                    paths,
                    label: `${paths.length} stopped session${paths.length === 1 ? "" : "s"}`,
                  });
                },
              }
            : {})}
          /*
            The dialogs the shell owns are the ones the rail cannot see. Naming the same three conditions here is a
            deliberate second mention rather than a shared helper: the shell's own dispatcher computes them inline for
            `resolveShortcut`, and a helper that both call would be the third place to update when a modal is added —
            this line and that call site are each one line, and the test asserts both stand down.
          */
          modalOpen={overlayPolicy.keyboardOwned}
          retryAvailable={supportsRetry(state.install?.protocol)}
          onRetryRow={(row) => {
            // Only a live session has a handle to retry with; a row that is not running has no process to
            // restart, so it resumes through the composer instead (resume-on-send, #89).
            if (row.session === undefined) return;
            send({ kind: "retry", sessionId: row.session.id });
          }}
          onStartSession={onStartSession}
          onOpenDirectory={() => setSheetOpen(true)}
          home={home}
          historyTotal={state.historyTotal}
        />
        )}

        {/*
          The rail's resize handle (issue #275), in the gutter it already shares with the transcript.

          A child of the grid rather than of the rail: it has to sit OVER the 1px gutter, and `.panes` is the only
          element positioned to do that. Rendered only for a DOCKED rail — an overlay has no edge to drag, and a handle
          between an overlay and a transcript would offer a gesture with no meaning.
        */}
        {railDocked && (
          <RailResizer
            width={railPrefs.width}
            viewportWidth={viewportWidth}
            onWidth={setRailWidth}
            onCommit={() => persistRail(railPrefs)}
          />
        )}

        {tab === "history" ? (
          <main className="column">
            <HistoryView
              history={state.history}
              historyTotal={state.historyTotal}
              sessionsRoot={state.install?.sessionsRoot}
              home={home}
              /*
                Bulk delete, gated the same way. The confirmation names a COUNT rather than a label, because a selection
                can span directories and sessions — and "delete 7 sessions?" is the honest question, where naming one of
                them would imply the others are incidental.
              */
              onModalOpenChange={setHistoryModalOpen}
              onDeleteMany={
                supportsDelete(state.install?.protocol)
                  ? (sessions: HistoricalSession[]) =>
                      setPendingDelete({
                        paths: sessions.map((session) => session.path),
                        label: `${sessions.length} selected sessions`,
                      })
                  : undefined
              }
              onResume={(session: HistoricalSession) => {
                /*
                 * Same as starting: the reader asked for THIS session, so it must become the active one even when
                 * another is already focused (issue #144) — and even when THIS one is already running.
                 *
                 * Two dispatches, because two cases:
                 *
                 *   - `focusRow` by FILE focuses it immediately when a live session already holds that conversation.
                 *     That is the reported bug: resuming an already-live session re-broadcasts it, `arrived` is false,
                 *     so the boolean intent was never spent and the tab switched to Sessions showing whatever had been
                 *     focused before. The reader could not tell they were somewhere else.
                 *   - `expectNewSession` with the SAME file covers the spawn still being in flight: the intent is now
                 *     matched by file rather than by "did something new appear", so the arriving session is the one
                 *     that gets focus.
                 */
                dispatch({ kind: "focusRow", key: session.path });
                resumeWith({ path: session.path });
                setTab("sessions");
              }}
            />
          </main>
        ) : (
          <main className="column">
            {overviewOpen && (
              <SessionOverview
                rows={overviewRows}
                home={home}
                onSelect={(row) => {
                  dispatch({ kind: "focusRow", key: row.path });
                  setTab("sessions");
                  setOverviewOpen(false);
                }}
                onClose={closeOverview}
                onStop={(row) => {
                  const live = state.live.find((session) => session.sessionFile === row.path);
                  if (live !== undefined) setConfirmStop(live);
                }}
                {...(supportsStopAndDelete(state.install?.protocol)
                  ? {
                      onStopAndDelete: (row: OverviewRow) => {
                        const live = state.live.find((session) => session.sessionFile === row.path);
                        if (live !== undefined) askStopAndDelete(live);
                      },
                    }
                  : {})}
                {...(supportsDelete(state.install?.protocol)
                  ? {
                      onDelete: (row: OverviewRow) =>
                        askDeleteTranscript(row.path, row.label, row.cwd, row.scratch),
                    }
                  : {})}
              />
            )}
            {/*
              The dead end, closed (issue #89 deadlock).

              `SessionView` renders "No session selected" for an undefined session, which is right for a fresh window
              and wrong for a row the reader just clicked. A focused STOPPED row gets a view of its own, with the one
              control that recovers it.
            */}
            {focused === undefined && stoppedRow !== undefined ? (
              <StoppedSession
                row={stoppedRow}
                history={stoppedHistory}
                home={home}
                onResume={() => {
                  // By PATH: a stopped session has no handle, and the path is its durable identity (ADR-0004).
                  resumeWith({ path: stoppedRow.entry.path });
                }}
                onForget={() => dispatch({ kind: "forget", path: stoppedRow.entry.path })}
                {...(supportsDelete(state.install?.protocol)
                  ? {
                      onDelete: () =>
                        askDeleteTranscript(
                          stoppedRow.entry.path,
                          rosterLabel(stoppedRow.entry, stoppedHistory?.firstMessage),
                          stoppedRow.entry.cwd ?? stoppedRow.session?.cwd,
                          stoppedRow.entry.scratch === true || stoppedRow.session?.scratch === true,
                        ),
                    }
                  : {})}
              />
            ) : (
            <SessionView
              key={focused?.id}
              session={focused}
              preview={focused ? previewFocused : noPreview}
              previews={focused ? previewsFor : noPreviews}
              attachments={focused ? attachments[focused.id] ?? noAttachments : attachments[LANDING_KEY] ?? noAttachments}
              onAttach={(files) => {
                void attachFiles(focused?.id ?? LANDING_KEY, files);
              }}
              onRemoveAttachment={(id) => {
                removeAttached(focused?.id ?? LANDING_KEY, id);
              }}
              attachNotice={focused ? attachNotice[focused.id] : attachNotice[LANDING_KEY]}
              listMentionDirectory={focused ? listMentionDirectory : noListDirectory}
              mentionEntries={focused ? mentionEntries : noMentionEntries}
              showMarkers={focused ? showMarkersBySession[focused.id] !== false : true}
              activityOpen={focused ? activityOpen[focused.id] ?? {} : {}}
              onToggleActivity={toggleActivity}
              onInspectTool={(toolCallId) => {
                if (focused === undefined) return;
                setOpenToolBySession((current) => ({ ...current, [focused.id]: toolCallId }));
                // Opening the panel's Trace tab IS the action: an action that selected a call in a view nobody
                // could see would look like a no-op, which is the mistake the old marker made in reverse.
                setPanel((current) => ({ ...current, collapsed: false, mode: "trace" }));
              }}
              /*
                The live card's trace mark: open the trace WITHOUT choosing a call.

                Kept separate from `onInspectTool` because it answers a different question. The mark says "show me the
                trace", so the panel opens on the turn's work and the reader picks the call; the warning badge is the
                one that names a call, because a reader clicking a warning means "show me what broke".
              */
              onOpenTrace={() => setPanel((current) => ({ ...current, collapsed: false, mode: "trace" }))}
              onToggleMarkers={() =>
                focused &&
                setShowMarkersBySession((current) => ({
                  ...current,
                  [focused.id]: current[focused.id] === false,
                }))
              }
              transcript={transcript}
              home={home}
              historyError={state.transcriptErrors[focused?.id ?? ""]}
              followToken={followToken}
              autoFollow={autoFollow}
              onToggleAutoFollow={() => setAutoFollow((was) => !was)}
              scrollMemory={scrollMemory}
              models={focused ? state.models[focused.id] : undefined}
              modelError={focused ? state.modelErrors[focused.id] : undefined}
              contextComposition={focused ? state.contextCompositions[focused.id] : undefined}
              contextCompositionError={focused ? state.contextCompositionErrors[focused.id] : undefined}
              onRequestContextComposition={
                supportsContextComposition(state.install?.protocol)
                  ? () => {
                      if (focused) send({ kind: "contextComposition", sessionId: focused.id });
                    }
                  : undefined
              }
              onRename={renameFocused}
              onNewInDirectory={onOpenDirectory}
              onCopyWorkspace={focused !== undefined && !focused.scratch ? () => void copyWorkspace(focused.cwd) : undefined}
              workspaceCopy={workspaceCopy}
              onRevealWorkspace={
                focused !== undefined && !focused.scratch && supportsReveal(state.install?.protocol)
                  ? () => revealFile("")
                  : undefined
              }
              /*
                The control bar for the focused session, on its header row.

                Stop, Resume, Retry, Forget and Delete, on the row above the transcript — where the session's name and
                directory already are, and where it is always visible. Not the side panel (collapsed by default, so
                unreachable) and not the rail row (two cramped attempts). Each action addresses the session by its FILE
                where a path is needed: a stopped session has no process, so its handle means nothing durable.
              */
              controls={{
                onStop: () => setConfirmStop(focusedSession(state) ?? undefined),
                ...(supportsStopAndDelete(state.install?.protocol)
                  ? {
                      onStopAndDelete: () => {
                        const target = focusedSession(state);
                        if (target !== undefined) askStopAndDelete(target);
                      },
                    }
                  : {}),
                // The same gate the rail uses, and the header only offers the control when `isNearFull` agrees. A
                // v10 orchestrator would answer `bad control: unknown kind 'compact'`, so the option is not passed
                // at all — never a button that fails when pressed.
                ...(supportsCompact(state.install?.protocol)
                  ? {
                      onCompact: () => {
                        const target = focusedSession(state);
                        if (target === undefined) return;
                        send({ kind: "compact", sessionId: target.id });
                      },
                    }
                  : {}),
                onResume: () => {
                  const target = focusedSession(state);
                  if (target?.sessionFile === undefined) return;
                  dispatch({ kind: "focusRow", key: target.sessionFile });
                  resumeWith({ path: target.sessionFile });
                },
                onRetry: () => {
                  const target = focusedSession(state);
                  if (target === undefined) return;
                  send({ kind: "retry", sessionId: target.id });
                },
                retryAvailable: supportsRetry(state.install?.protocol),
                onForget: () => {
                  const target = focusedSession(state);
                  if (target?.sessionFile !== undefined) dispatch({ kind: "forget", path: target.sessionFile });
                },
                ...(supportsDelete(state.install?.protocol)
                  ? {
                      onDelete: () => {
                        const target = focusedSession(state);
                        if (target?.sessionFile === undefined) return;
                        askDeleteTranscript(target.sessionFile, displayName(target), target.cwd, target.scratch);
                      },
                    }
                  : {}),
              }}
              onAnswer={onAnswer}
              onRequestModels={() => {
                if (focused) send({ kind: "listModels", sessionId: focused.id });
              }}
              onSelectModel={selectModel}
              scope={modelScope}
              onManageModels={openModelList}
              thinking={{
                levels: focused ? state.thinkingLevels[focused.id] : undefined,
                error: focused ? state.thinkingLevelErrors[focused.id] : undefined,
              }}
              onRequestThinkingLevels={() => {
                if (focused) send({ kind: "listThinkingLevels", sessionId: focused.id });
              }}
              onSelectThinkingLevel={(level) => {
                if (focused) send({ kind: "setThinkingLevel", sessionId: focused.id, level });
              }}
              /*
               * The command list (issue #326). Withheld when the peer does not understand `listCommands` — a v13
               * orchestrator would answer `bad control: unknown kind 'listCommands'`, and a picker that then showed an
               * empty list would claim the session has no commands. Absent, the composer's picker never opens.
               */
              {...(supportsCommands(state.install?.protocol)
                ? {
                    commands: focused ? state.commands[focused.id] : undefined,
                    commandsError: focused ? state.commandErrors[focused.id] : undefined,
                    onRequestCommands: () => {
                      if (focused) send({ kind: "listCommands", sessionId: focused.id });
                    },
                  }
                : {})}
              onSend={(message, behavior) => {
                if (!focused) {
                  startLandingPrompt(message);
                  return;
                }
                const sessionId = focused.id;
                const images = toPromptImages(attachmentsRef.current[sessionId] ?? []);
                // Only a streaming prompt carries a behavior; the store's `composerMode` is what
                // decides that, and the App forwards the choice rather than re-deciding it.
                const sent = send({
                  kind: "prompt",
                  sessionId,
                  message,
                  ...(focused.state === "streaming" ? { behavior } : {}),
                  // Omitted rather than sent empty, matching the orchestrator's own rule: an absent field
                  // is a message that was never about images.
                  ...(images.length > 0 ? { images } : {}),
                });
                /*
                 * Cleared only after the control is sent.
                 *
                 * The order matters: clearing first would leave nothing to attach if `send` returned false (the socket
                 * was closed), and the reader's screenshots would be gone with the message. `send` reports whether the
                 * frame left, so this mirrors what the wire received rather than what the UI hoped.
                 *
                 * NO "n images sent" NOTICE, and that is a correction rather than an omission. The chips vanishing is the
                 * whole confirmation: they were the thing that said "these are attached", so their absence says "these
                 * are gone from the composer". The message then appears in the transcript with the images in it, one
                 * line below. A notice restating that was a third confirmation for one fact, in the one strip that is
                 * permanent screen space.
                 *
                 * A REFUSAL still uses that strip, because a refusal is the one thing the reader cannot see anywhere
                 * else: nothing appeared in the composer, and nothing appeared in the transcript.
                 */
                if (sent && images.length > 0) {
                  setAttachments((previous) => ({ ...previous, [sessionId]: [] }));
                }
                // After the control, not inside building it: the transcript re-arms following so the
                // reply scrolls into view whatever the reader had scrolled to before (#86).
                setFollowToken((n) => n + 1);
              }}
              onClearQueueAndStop={() => {
                // One control, because it is one gesture: Pi clears and returns the queued texts,
                // and the abort stops the run. Sending these as separate controls would let a
                // caller abort while discarding what the user typed (issue #3).
                if (focused) send({ kind: "clearQueue", sessionId: focused.id, andStop: true });
              }}
              state={state}
              restored={focused ? state.restoredQueue[focused.id] ?? [] : []}
              onRestored={() => {
                if (focused) {
                  // Cleared once merged, so the effect that merges it cannot run twice on the
                  // same texts. The reducer is the owner of this field, so clearing goes through
                  // an event-like dispatch rather than a second state container.
                  dispatch({ kind: "queueRestored", sessionId: focused.id });
                }
              }}
              draft={focused ? drafts[focused.id] ?? "" : drafts[LANDING_KEY] ?? ""}
              onDraftChange={(draft) => {
                const key = focused?.id ?? LANDING_KEY;
                setDrafts((previous) => ({ ...previous, [key]: draft }));
              }}
            />
            )}
          </main>
        )}

        {/*
          Not rendered while collapsed (issue #75), rather than rendered at zero width. A zero-width
          panel still mounts `Inspector`/`FilesPanel`, still runs their container queries against
          0px, and still fetches nothing useful — and two of those have already caused a defect here.
          Its geometry and mode live in `panel`, so re-opening restores them.
        */}
        {/*
          The panel is CONTEXT, so it is bound by the same rule as the context bar: Session/Files/Trace all
          describe a live session. Guarding the bar but not the panel is what left the trace list sitting
          beside the History page — the bar is the panel's *door*, so they must share one condition or the
          door closes onto a room that is still there.
        */}
        {!panel.collapsed && tab === "sessions" && (
        <Panel
          mode={panel.mode}
          onMode={setPanelMode}
          width={panel.width}
          onWidth={setPanelWidth}
          viewportWidth={viewportWidth}
          onCommit={persistPanel}
        >
          {panel.mode === "trace" ? (
            focused ? (
              <ToolTrace
                tools={transcript.tools}
                selectedId={openToolBySession[focused.id]}
                onSelect={(toolCallId) =>
                  setOpenToolBySession((current) => ({ ...current, [focused.id]: toolCallId }))
                }
                showMarkers={showMarkersBySession[focused.id] !== false}
                onToggleMarkers={() =>
                  setShowMarkersBySession((current) => ({
                    ...current,
                    [focused.id]: current[focused.id] === false,
                  }))
                }
                variant="panel"
                order={traceOrder}
                onOrder={setTraceOrder}
                detailHeight={traceDetailHeight}
                onDetailHeight={setTraceDetailHeight}
                onResetDetailHeight={() => setTraceDetailHeight(TRACE_DETAIL_DEFAULT_HEIGHT)}
              />
            ) : (
              // No session, no trace. Said rather than showing an empty list, which would claim nothing ran.
              <p className="panel-empty">Select a session to see what it ran.</p>
            )
          ) : panel.mode === "session" ? (
            <Inspector
              session={tab === "sessions" ? focused : undefined}
              home={home}
              onStop={() => focused && setConfirmStop(focused)}
              {...(supportsStopAndDelete(state.install?.protocol)
                ? { onStopAndDelete: () => focused && askStopAndDelete(focused) }
                : {})}
              onRename={renameFocused}
              /*
                The session's controls live HERE, not on the rail row (asked for from use: "maybe we introduce these as
                session control actions in the session companion next to the transcript?"). The row gave them 288px and
                a tiny `⋯`; this panel has room for labels that say what they do.

                Each one acts on the FOCUSED session, by its file where a path is needed — a stopped session has no
                process, so its handle addresses nothing durable (ADR-0004).
              */
              onResume={() => {
                if (!focused?.sessionFile) return;
                dispatch({ kind: "focusRow", key: focused.sessionFile });
                resumeWith({ path: focused.sessionFile });
              }}
              onRetry={() => focused && send({ kind: "retry", sessionId: focused.id })}
              retryAvailable={supportsRetry(state.install?.protocol)}
              {...(supportsCompact(state.install?.protocol)
                ? {
                    onCompact: () => {
                      if (focused) send({ kind: "compact", sessionId: focused.id });
                    },
                  }
                : {})}
              toolset={tab === "sessions" && focused ? state.toolsets[focused.id] : undefined}
              toolsetError={tab === "sessions" && focused ? state.toolsetErrors[focused.id] : undefined}
              {...(supportsToolset(state.install?.protocol)
                ? {
                    onRefreshToolset: () => {
                      if (focused) send({ kind: "toolset", sessionId: focused.id });
                    },
                  }
                : {})}
              onForget={() => {
                if (focused?.sessionFile) dispatch({ kind: "forget", path: focused.sessionFile });
              }}
              {...(supportsDelete(state.install?.protocol)
                ? {
                    onDelete: () => {
                      if (!focused?.sessionFile) return;
                      askDeleteTranscript(focused.sessionFile, displayName(focused), focused.cwd, focused.scratch);
                    },
                  }
                : {})}
            />
          ) : focused ? (
            <FilesPanel
              sessionId={focused.id}
              files={files}
              cwd={focused.cwd}
              onExpand={expandDirectory}
              onCollapse={(path) => dispatchFiles({ kind: "setExpanded", sessionId: focused.id, path, expanded: false })}
              onToggleHidden={toggleHidden}
              wrapped={showsWrapped(files, focused.id)}
              onToggleWrap={() => dispatchFiles({ kind: "toggleWrap", sessionId: focused.id })}
              onOpenFile={openFile}
              onCloseFile={() => dispatchFiles({ kind: "closeFile", sessionId: focused.id })}
              // Absent for a peer that predates the control, so the tree does not offer something the
              // orchestrator would answer with `bad control: unknown kind 'reveal'`.
              {...(supportsReveal(state.install?.protocol) ? { onReveal: revealFile } : {})}
            />
          ) : (
            // No session to browse. Said rather than showing an empty tree, which would claim the
            // directory is empty — the distinction the file state module exists to protect.
            <p className="panel-empty">Select a session to browse its working directory.</p>
          )}
        </Panel>
        )}
      </div>
      {/*
        The model list editor (issue #265), at the shell rather than in the picker — the same reason `Settings` and
        `ShortcutSheet` are here, and `ModelPicker`'s prop comment gives the measurement: a fixed backdrop inside
        `.transcript-shell` is contained by it.

        Guarded on a loaded, NON-EMPTY catalogue because that is the only state in which the picker offers to open it:
        a dialog over an empty catalogue could say nothing true, and the edit surface is about choosing among models Pi
        actually reports.
      */}
      {modelListOpen && focused !== undefined && focusedCatalogue !== undefined && focusedCatalogue.length > 0 && (
        <ModelListDialog
          catalogue={focusedCatalogue}
          scope={modelScope}
          currentKey={focusedModel === undefined ? undefined : refKey(focusedModel)}
          canSelect={modelControlUsable(focused)}
          onScopeChange={rememberModelScope}
          onSelect={selectModel}
          onClose={closeModelList}
        />
      )}

      {settingsOpen && (
        <Settings
          install={state.install}
          ready={state.ready}
          boxSetup={boxConnection}
          onChooseBoxProfile={() => {
            setSettingsOpen(false);
            setBoxSelectionOpen(true);
          }}
          /*
            The rail's controls read and write the SHELL's preference state (issue #275), not their own copy.
            
            `reading.ts` can keep its controls' state in `Settings` because the effect it drives writes `:root` — the
            preference is consumed by CSS alone. The rail's is consumed by React (which sections are folded, whether the
            column exists at all), so a second copy would be a second answer to "is the rail hidden", and the shell
            would keep rendering the old one.
          */
          prefsPersistence={prefsPersistence}
          {...(prefsProblem === undefined ? {} : { prefsProblem })}
          completionPrefs={{
            get: () => completionPrefs,
            set: (next: CompletionPrefs) => {
              setCompletionPrefsState(next);
              prefs.set(COMPLETION_NOTIFICATIONS_KEY, serializeCompletionToggle(next.enabled));
              prefs.set(COMPLETION_NOTIFICATIONS_BACKGROUND_ONLY_KEY, serializeCompletionToggle(next.backgroundOnly));
            },
          }}
          completionPermission={completionPermission}
          onRequestCompletionPermission={async () => {
            const state = await completionNotifier.requestPermission();
            setCompletionPermission(state);
            return state;
          }}
          /*
            The reading preferences come from the same store (issue #285).

            They used to be read and written by `ReadingPanel` itself, against `localStorage` — the one dialog that
            edits a preference was also the one place that stored it somewhere the next launch could not find. The
            value is a string in the store; this reads and writes it through the store's own parsers, so the dialog
            and the pre-paint application in `main.tsx` cannot describe the value differently.
          */
          reading={{
            get: () => parseReadingPrefs(prefs.get(READING_PREFS_KEY)),
            set: (next) => prefs.set(READING_PREFS_KEY, serializeReadingPrefs(next)),
          }}
          railPrefs={railPrefs}
          onRailPrefs={(change) =>
            setRailPrefsAndPersist((current) => {
              const next = change(current);
              /*
                Hiding the column from Settings also has to take the OVERLAY out of the way, or the reader unticks a box,
                sees the list stay on screen, and concludes the setting does not work. The two facts are still kept
                apart — `hidden` is the preference, `railOpen` the transient summon.
              */
              if (next.hidden) setRailOpen(false);
              return next;
            })
          }
          railMaxWidth={railMaxWidth(viewportWidth)}
          onClose={() => {
            setSettingsOpen(false);
            settingsTriggerRef.current?.focus();
          }}
        />
      )}

      {/*
        Focus RETURNS to the trigger on close, the same rule Settings follows: a surface you can enter with the keyboard
        and not leave with it drops focus to the document body, and the next Tab starts from the top of the page.
        `keysTriggerRef` is the bar's `?`, because the chord is not a focusable trigger to return to.
      */}
      {keysOpen && (
        <ShortcutSheet
          platform={platform}
          onClose={() => {
            setKeysOpen(false);
            keysTriggerRef.current?.focus();
          }}
        />
      )}

      {sheetOpen && (
        <OpenDirectorySheet
          installationRoot={state.installationRoot}
          home={state.home}
          /* Derived from history, not stored (issue #149). `state.history` is the newest page, which is
             exactly the right input: "recent" cannot be older than the page it is drawn from. */
          recent={recentDirectories(state.history)}
          /* Withheld, never empty, when the orchestrator predates the chooser: an empty pane would claim this machine
             has no folders. See the `places` prop's comment. */
          {...(supportsPlaces(state.install?.protocol)
            ? { places, onListPlaces, chooser, onChooserChange: rememberChooser }
            : {})}
          onClose={() => setSheetOpen(false)}
          onOpen={onOpenDirectory}
        />
      )}

      {/*
        ONE destructive dialog for both surfaces (issue #150). It is rendered at the shell rather than inside History
        or the rail so the two cannot disagree about wording or focus on the only irreversible action.
      */}
      {pendingDelete !== undefined && (
        <ConfirmDelete
          label={pendingDelete.label}
          {...(pendingDelete.cwd === undefined ? {} : { cwd: pendingDelete.cwd })}
          {...(pendingDelete.willStop === true ? { willStop: true } : {})}
          {...(pendingDelete.scratchWorkspace === undefined
            ? {}
            : { scratchWorkspace: pendingDelete.scratchWorkspace })}
          count={pendingDelete.paths.length}
          onCancel={() => setPendingDelete(undefined)}
          onConfirm={() => {
            // One control per path. The orchestrator deletes each and re-broadcasts once at the end, so the
            // confirmation is a single act even though the wire carries N messages. A combined request stops the
            // process first on the orchestrator side; the row survives until its deleted event.
            for (const path of pendingDelete.paths) {
              send(pendingDelete.willStop === true ? { kind: "stopAndDeleteSession", path } : { kind: "deleteSession", path });
            }
            setPendingDelete(undefined);
          }}
        />
      )}

      {confirmStop && (
        <ConfirmStop
          session={confirmStop}
          onCancel={() => setConfirmStop(undefined)}
          onConfirm={() => {
            send({ kind: "stop", sessionId: confirmStop.id });
            setConfirmStop(undefined);
          }}
        />
      )}

        {/*
        The CONTEXT bar, on the window's right edge, shown only when a session is open.

        "Only if a session is active" is the reader's own requirement, and it is also what makes the bar
        honest: Session/Files/Trace are views of a session, so offering them with nothing focused would
        promise three views of nothing. When the panel is open it stays a thin 48px strip on the outside
        of the panel — see `.panel`'s comment for why that is cheaper than a fourth grid track.

        It sits INSIDE `.shell` and AFTER `.panes`, which is what makes it the outermost thing on that
        side. The first version rendered it as a SIBLING of `.shell`, so the flex row contained one bar
        and the other two became separate grid rows: the left bar was a 48px island, and the context bar
        and the workspace each took a full-width row. A screenshot showed it; no test caught it, because
        every assertion was about the bar's own markup rather than about where it lives.
        */}
        {/*
          "Only if a session is active" — and specifically only on the SESSIONS page, where a session is the
          open context. Reported from use: the context bar was offering Session/Files/Trace while the History
          page was open, and the panel behind it was showing a live session's inspector. Three views of a
          session, offered on a page about the session archive, is the same dishonesty as offering them with
          nothing focused: the bar names an open context that the page does not have.

          History's own detail belongs inside History (`DESIGN.md` §6), not in a bar about live sessions.
        */}
        {/*
          The right bar is CONTEXT, so it exists only where context does: the Sessions page. Reported from
          use: "Showing trace information in the history does not make any sense." Agreed — Session/Files/
          Trace all describe a live session, and History is the archive.

          It renders WITHOUT a focused session, though, because it now carries the panel's show/hide toggle
          and that is the only door to a collapsed panel (the default). With no session there are no modes,
          so the bar is a `nav` rather than a `tablist`: a tablist with zero tabs is invalid ARIA and would
          announce an empty group.
        */}
        {tab === "sessions" && (
          <ActivityBar
            side="right"
            as={focused === undefined ? "nav" : "tablist"}
            label={focused === undefined ? "Panel" : "Session view"}
            /*
              The MODE items need a live session: Session/Files/Trace are views of one. The show/hide toggle
              does not — it is the only door back to a collapsed panel, and the panel is collapsed by
              default, so a bar gated on `focused` would leave a fresh window with no way to open it at all.
            */
            header={
              <>
              {/*
                Show/hide, as a GLYPH at the TOP of the context bar.

                Reported from use, twice. First: "the show hide panel toggle shall be an icon, and it needs to be
                integrated in the context aware bar, not globally" — a word in the topbar made a session-level
                region's control look like window chrome. Then: "make this a top icon on the right bar. Right
                bottom is out of reach." The footer was at the foot of a full-height column, so on a tall window
                it sat ~900px from the modes it belongs with.

                It is the FIRST item of the bar and separated from them by a rule, because it is a different KIND
                of control: the modes select a view of the session, this shows or hides the region those views
                live in. Without the separator it reads as a fourth mode.
              */}
              <button
                type="button"
                className="navrail-item"
                aria-expanded={!panel.collapsed}
                aria-label={panel.collapsed ? "Show the session panel" : "Hide the session panel"}
                onClick={togglePanelCollapsed}
              >
                {/*
                  The pair from the reader's own screenshot, drawn by `NavIcons.tsx`: a frame divided by a vertical rule
                  (two panes, the panel is shown) and the same frame with its RIGHT half filled (one pane, the panel is
                  hidden). The filled half is the panel's side, so the picture says which side is missing — a depiction
                  rather than a direction, which is why it is two marks and not one rotated.
                */}
                <NavIcon name={panel.collapsed ? "panel-hidden" : "panel-shown"} />
                <span className="navrail-label" aria-hidden="true">
                  {panel.collapsed ? "Show the panel" : "Hide the panel"}
                </span>
              </button>
            </>
            }
            items={(focused === undefined ? [] : PANEL_MODES).map(({ mode, label, icon }) => ({
              id: `session-view-${mode}`,
              label,
              icon,
              active: !panel.collapsed && panel.mode === mode,
              onSelect: () => {
                // Choosing a mode also opens a collapsed panel: the bar is the door to the panel, so a
                // selected-but-invisible mode would make the click look broken.
                if (panel.collapsed) togglePanelCollapsed();
                setPanelMode(mode);
              },
            }))}
          >
          </ActivityBar>
        )}

      </div>
    </div>
  );
}

/**
 * A preview request when there is no focused session.
 *
 * A named constant rather than an inline `() => {}` because it must keep one identity across renders: the transcript
 * holds it in an effect's dependency list, and a fresh arrow every render would re-run that effect on every record —
 * the exact cost the `unloaded` cache check exists to avoid, reintroduced at the call site.
 */
const noPreview = () => {};

/**
 * The same, for the preview STATE reader.
 *
 * Returning `{ status: "unloaded" }` rather than `undefined` keeps `ReferencePreview`'s contract honest: unloaded means
 * "nothing to draw yet", which is precisely true when there is no session to ask.
 */
const noPreviews = () => ({ status: "unloaded" }) as const;

/**
 * An empty attachment list with a stable identity.
 *
 * Like `noPreview`: the composer's `canSend` and the rail both read this, and a fresh `[]` per render would make every
 * comparison of it false. A frozen constant is the cheapest way to say "the same emptiness every time".
 */
const noAttachments: readonly Attachment[] = Object.freeze([]);

/** Stable no-ops for an embedding with no session: see `noPreview`. */
const noListDirectory = () => {};

/**
 * "I know nothing about this directory", for an embedding with no filesystem.
 *
 * `undefined` rather than `[]`, because the picker renders `undefined` as "Reading…" and `[]` as "No match". Saying "No
 * match" about a tree that cannot be read would be a false claim about the session.
 */
const noMentionEntries = () => undefined;

/**
 * The render/focus key for a roster row.
 *
 * A live session uses its handle; a session that is not running has only its file. Both are stable and a row can
 * never be both, so the two namespaces cannot collide. Mirrors `SessionRail`'s own `rowKey`, which is why it is a
 * one-liner used in two places rather than duplicated logic.
 */
function rowKeyOf(row: RosterRow): string {
  return row.session?.id ?? row.entry.path;
}

function SessionView({
  session,
  preview,
  previews,
  attachments,
  onAttach,
  onRemoveAttachment,
  attachNotice,
  listMentionDirectory,
  mentionEntries,
  transcript,
  home,
  historyError,
  models,
  modelError,
  contextComposition,
  contextCompositionError,
  onRequestContextComposition,
  onAnswer,
  onRename,
  onNewInDirectory,
  onCopyWorkspace,
  workspaceCopy,
  onRevealWorkspace,
  controls,
  onRequestModels,
  onSelectModel,
  scope,
  onManageModels,
  thinking,
  onRequestThinkingLevels,
  onSelectThinkingLevel,
  commands: commandList,
  commandsError,
  onRequestCommands,
  onSend,
  onClearQueueAndStop,
  followToken,
  autoFollow,
  showMarkers,
  activityOpen,
  onToggleActivity,
  onInspectTool,
  onOpenTrace,
  onToggleMarkers,
  onToggleAutoFollow,
  scrollMemory,
  restored,
  onRestored,
  state,
  draft,
  onDraftChange,
}: {
  session: LiveSession | undefined;
  /** Ask the orchestrator for an image a turn names. See `previewFile` in `App`. */
  preview: (path: string) => void;
  /** What is known about each named image, so a turn can preview it. */
  previews: (path: string) => FileState;
  /** Images attached to the prompt being written for this session. */
  attachments: readonly Attachment[];
  onAttach: (files: readonly File[]) => void;
  onRemoveAttachment: (id: string) => void;
  /** A refused paste, or an acknowledgement. Rendered in the composer's chrome row. */
  attachNotice: string | undefined;
  /** List a directory for the `@` picker. */
  listMentionDirectory: (path: string) => void;
  /** The entries of a directory for the `@` picker, or `undefined` when not loaded. */
  mentionEntries: (path: string) => readonly Entry[] | undefined;
  transcript: ReturnType<typeof transcriptFor>;
  home: string | undefined;
  historyError: string | undefined;
  models: ModelOption[] | undefined;
  modelError: string | undefined;
  contextComposition?: ContextComposition | undefined;
  contextCompositionError?: string | undefined;
  onRequestContextComposition?: (() => void) | undefined;
  onAnswer: (dialogId: string, answer: DialogAnswer) => void;
  /** Rename this session (issues #78, #79). */
  onRename: (name: string) => void;
  /** Start a NEW session in this session's directory (issue #149). */
  onNewInDirectory?: ((cwd: string) => void) | undefined;
  onCopyWorkspace?: (() => void) | undefined;
  workspaceCopy?: "idle" | "copied" | "failed" | undefined;
  onRevealWorkspace?: (() => void) | undefined;
  /** The session's control bar — Stop, Resume, Retry, Forget, Delete. Built by the shell. */
  controls?: SessionControlCaps | undefined;
  onRequestModels: () => void;
  onSelectModel: (provider: string, modelId: string) => void;
  /** The reader's model list (issue #265), forwarded to the header's picker. */
  scope: ModelScope;
  /** Open the list editor, handing over the trigger so the shell can return focus to it. See `ModelPicker`'s prop. */
  onManageModels: (trigger: HTMLElement) => void;
  thinking: { levels: string[] | undefined; error: string | undefined };
  onRequestThinkingLevels: () => void;
  onSelectThinkingLevel: (level: string) => void;
  /**
   * The commands this session can run, from `listCommands` (issue #326).
   *
   * Absent in two different circumstances the composer must distinguish, and does not need to tell apart: the peer
   * cannot answer, and nobody has asked yet. In both cases there is no list to show, and the picker either does not open
   * (no `onRequestCommands`) or says `Checking…` (asked, not answered).
   */
  commands?: CommandOption[] | undefined;
  commandsError?: string | undefined;
  onRequestCommands?: (() => void) | undefined;
  onSend: (message: string, behavior: QueueBehavior) => void;
  onClearQueueAndStop: () => void;
  followToken: number;
  /** Whether the transcript scrolls itself to new output (issue #86). */
  autoFollow: boolean;
  /**
   * The trace's collapse state and marker toggle, PER SESSION (issue #108).
   *
   * Passed in rather than held here: this component remounts on every session switch, so local state
   * would reset — which is the reported bug.
   */
  showMarkers: boolean;
  /** Which activity groups this session has open, keyed by group key (see the state in `App`). */
  activityOpen: Record<string, boolean>;
  onToggleActivity: (key: string, open: boolean) => void;
  /** Open this call in the panel's Trace view. */
  onInspectTool: (toolCallId: string) => void;
  /** Open the Trace view without selecting a call — the live card's trace mark. */
  onOpenTrace: () => void;
  onToggleMarkers: () => void;
  onToggleAutoFollow: () => void;
  scrollMemory: React.MutableRefObject<Map<string, SessionScroll>>;
  restored: string[];
  onRestored: () => void;
  state: UiState;
  draft: string;
  onDraftChange: (draft: string) => void;
}) {
  // The model request state lives inside ModelPicker, which is remounted per session by the `key`
  // on SessionView, so focusing another session starts from a clean "not asked yet".
  if (!session) {
    return (
      <StartLanding
        state={state}
        draft={draft}
        onDraftChange={onDraftChange}
        attachments={attachments}
        onAttach={onAttach}
        onRemoveAttachment={onRemoveAttachment}
        attachNotice={attachNotice}
        onSend={onSend}
        onClearQueueAndStop={onClearQueueAndStop}
      />
    );
  }

  const busy = session.state === "streaming";
  /*
   * The first-prompt surface lasts until the transcript itself contains the first turn. Sending alone
   * does not move the composer: the layout changes when the orchestrator's record arrives.
   */
  const startComposer =
    (session.state === "idle" || session.state === "starting") &&
    session.messageCount === 0 &&
    transcript.messages.length === 0 &&
    transcript.tools.length === 0 &&
    historyError === undefined;

  /*
   * Whether the paste affordance is offered, from the model Pi reported for this session.
   *
   * Computed from `models` rather than stored: the list is fetched when the picker opens, so an absent list means the
   * answer is `unknown` and the affordance stays — see `imageSupport`. Deriving it here means it follows a model change
   * with no second piece of state to keep in step.
   */
  const canAttach = imageSupport(
    models?.find((model) => model.id === session.model)?.input ??
      models?.find((model) => model.name === session.model)?.input,
  );

  /*
   * The first-prompt composer owns the model and thinking choices until the first turn arrives. The HUD is
   * hidden while the composer is centered, so this is the only place those choices can appear before a
   * prompt — without mounting a second copy of the pickers, which would send duplicate requests.
   */
  const startChoices = (
    <ModelChoices
      session={session}
      models={models}
      modelError={modelError}
      onRequestModels={onRequestModels}
      onSelectModel={onSelectModel}
      scope={scope}
      onManageModels={onManageModels}
      thinking={thinking}
      onRequestThinkingLevels={onRequestThinkingLevels}
      onSelectThinkingLevel={onSelectThinkingLevel}
    />
  );

  /*
   * A failed session cannot take a prompt, so it gets a recovery surface where the conversation would be
   * (or in the footer when there is a transcript to read above it): the reason, and Retry/Forget/Delete.
   * The disabled composer and the generic "No messages yet." copy were the dead end this replaces.
   */
  const failedSession = session.state === "failed";
  const hasConversation = transcript.messages.length > 0 || transcript.tools.length > 0;
  const parkedPrompt =
    state.startPrompt !== undefined && state.startPrompt.sessionId === session.id
      ? state.startPrompt.message
      : undefined;
  const failedSurface = failedSession ? (
    <FailedSession
      session={session}
      hasConversation={hasConversation}
      parkedPrompt={parkedPrompt}
      controls={controls}
    />
  ) : undefined;
  const failedInFooter = failedSession && (hasConversation || historyError !== undefined);
  const footer =
    pendingDialogCount({ ...initialState(), live: [session] }) > 0
      ? undefined
      : failedSession
        ? (failedInFooter ? failedSurface : undefined)
        : (
            <Composer
              session={session}
              state={state}
              start={startComposer}
              autoFocus={startComposer}
              startChoices={startChoices}
              unavailableReason={composerMode(session).reason}
              onSend={onSend}
              onClearQueueAndStop={onClearQueueAndStop}
              onCompact={controls?.onCompact}
              restored={restored}
              onRestored={onRestored}
              draft={draft}
              onDraftChange={onDraftChange}
              attachments={attachments}
              onAttach={onAttach}
              onRemoveAttachment={onRemoveAttachment}
              canAttach={canAttach}
              notice={attachNotice}
              listDirectory={listMentionDirectory}
              directoryEntries={mentionEntries}
              commands={commandList}
              commandsError={commandsError}
              onRequestCommands={onRequestCommands}
              follow={
                onToggleAutoFollow === undefined ? undefined : (
                  <FollowToggle following={autoFollow} onToggle={onToggleAutoFollow} />
                )
              }
            />
          );

  return (
    <>
      <DialogDock dialogs={session.dialogs} onAnswer={onAnswer} />

      <TranscriptView
        initialScroll={scrollMemory.current.get(session.id)}
        onScrollMemory={(memory) => scrollMemory.current.set(session.id, memory)}
        followToken={followToken}
        autoFollow={autoFollow}
        transcript={transcript}
        busy={busy}
        centerEmptyComposer={startComposer}
        sessionId={session.id}
        preview={preview}
        previews={previews}
        sessionLabel={displayName(session)}
        expectedCount={session.messageCount}
        showMarkers={showMarkers}
        activityOpen={activityOpen}
        onToggleActivity={onToggleActivity}
        onToggleAutoFollow={onToggleAutoFollow}
        historyError={historyError}
        emptyState={failedSurface}
        canopyControls={
          <CanopyModelControl
            session={session}
            models={models}
            modelError={modelError}
            onRequestModels={onRequestModels}
            onSelectModel={onSelectModel}
            scope={scope}
            onManageModels={onManageModels}
            thinking={thinking}
            onRequestThinkingLevels={onRequestThinkingLevels}
            onSelectThinkingLevel={onSelectThinkingLevel}
          />
        }
        onOpenTool={(toolCallId) => onInspectTool(toolCallId)}
        onOpenTrace={onOpenTrace}
        /*
          The HUD carries all session chrome in one surface wider than the reading lane: session title centered on
          top, workspace beneath, live turn + optional status chips + model/reasoning trigger in the main row,
          lifecycle actions in the top-right corner, and a dedicated context gauge row beneath it. Cost is a lookup
          and stays in the Session panel. Narrow containers fold it into a dense form with a Details disclosure.
        */
        hudTitle={<SessionTitle session={session} onRename={onRename} />}
        hudWorkspace={
          <SessionWorkspace
            session={session}
            home={home}
            onCopyWorkspace={onCopyWorkspace}
            workspaceCopy={workspaceCopy}
          />
        }
        hudMetrics={<SessionBadges session={session} />}
        hudContext={
          <SessionMetrics
            session={session}
            composition={contextComposition}
            compositionError={contextCompositionError}
            onRequestComposition={onRequestContextComposition}
          />
        }
        hudActions={
          <SessionActions
            session={session}
            controls={controls}
            onNewInDirectory={onNewInDirectory}
            onCopyWorkspace={onCopyWorkspace}
            onRevealWorkspace={onRevealWorkspace}
          />
        }
        hudWarnings={session.warnings}
        statusStateWord={stateLabel(session)}
        footer={footer}
      />

      {/*
        The trace DRAWER is gone (see `ToolTrace`'s header): it was a permanently-present strip between the
        conversation and the composer, and it is now a panel mode with room to read a call properly. The transcript
        keeps the ledger of steps, and `Inspect` on a step opens the panel's Trace view at that call.
      */}

      {/*
        The composer is handed to the transcript as its footer, not rendered as a sibling band.
        The dialog dock still REPLACES it while the agent waits: answering is the only thing that can move the
        session forward, so offering a prompt beside it would invite typing into a run that cannot accept it.
      */}
    </>
  );
}

/**
 * The only modal in the design, and the only truly destructive action.
 *
 * Every other dialog is a dock, because a modal over the whole app would punish switching to
 * another session — the dashboard's reason to exist.
 */
function ConfirmStop({
  session,
  onCancel,
  onConfirm,
}: {
  session: LiveSession;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  /*
   * The latest callbacks, through refs, so the listeners are registered once.
   *
   * `App` passes inline arrows (`onCancel={() => setConfirmStop(undefined)}`), so depending on them re-runs the focus
   * effect on every render — including one caused by a socket event, since `App` re-renders on those. The reader would
   * be pulled back off `Stop it` each time, on the one dialog whose buttons mean opposite things. The same defect was
   * found by a probe in `ShortcutSheet`, which is why the shape is repeated here rather than noted once.
   */
  const cancelOf = useRef(onCancel);
  cancelOf.current = onCancel;
  const confirmOf = useRef(onConfirm);
  confirmOf.current = onConfirm;

  useEffect(() => {
    // Mount-only: focus enters on OPEN, and an update is not an open.
    cancelRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancelOf.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  /*
   * The chord that OPENED this dialog confirms it.
   *
   * Requested from use: *"stopping several finished sessions and deleting it, both with manual dialog confirmations"* —
   * the chore is not the dialog, it is returning to the pointer for every one of them. `⌘.` `⌘.` is one gesture, and
   * it stays safe for the reason this dialog already gives: focus is on `Keep running`, so a stray Enter cancels and
   * the key has to be pressed TWICE, deliberately, on a dialog that names the session.
   *
   * Registered on the CAPTURE phase and stopped there, because the shell's own `⌘.` is on the window: without it one
   * keystroke would both confirm this dialog and open the next one.
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matchesChord(event, STOP_CHORD)) return;
      event.preventDefault();
      event.stopPropagation();
      confirmOf.current();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  return (
    <div className="modal-backdrop" onClick={onCancel} role="presentation">
      <div
        className="modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="stop-title"
        onClick={(event) => event.stopPropagation()}
      >
        <h3 id="stop-title">Stop this session?</h3>
        <p>
          This ends the run in progress for {displayName(session)}. Messages so far are already
          saved.
        </p>
        <div className="dialog-actions">
          <button type="button" className="btn btn-danger" onClick={onConfirm}>
            Stop session
          </button>
          <button type="button" className="btn" ref={cancelRef} onClick={onCancel}>
            Keep running
          </button>
        </div>
      </div>
    </div>
  );
}
