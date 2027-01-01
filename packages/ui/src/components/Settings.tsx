/**
 * Settings — facts about the running installation (issue #58).
 *
 * ## Why this exists at all
 *
 * Three of these facts were previously printed **only** to the terminal at startup:
 *
 *     sessions root: ~/.pi/agent/sessions
 *     default workspace: ~/.local/share/pi-central/workspaces
 *     agent root: …/agent (managed)
 *
 * A user who closed that terminal could not answer "where are my sessions on disk?" from the app.
 * The version was not reported anywhere at all, so "is this the build with the fix?" was unanswerable
 * from the running process — and that question becomes routine the moment there are releases.
 *
 * ## What is deliberately NOT here
 *
 * **No preference control.** The update-detection toggle belongs on this surface, but it does not
 * appear until it works (#55). A control that looks functional and is not is worse than its absence —
 * the same rule that made the refusal reasons in the file tree explicit rather than generic. What is
 * here instead is a sentence saying so, because "why can I not turn this on?" deserves an answer
 * rather than a missing box.
 *
 * ## A placeholder is not a value
 *
 * Every fact is allowed to be absent: `install` is `undefined` until a snapshot arrives, and stays
 * undefined against an orchestrator older than the field. Two consequences, and the first was a real
 * bug found by looking at a screenshot of this very surface:
 *
 *   1. **An absent fact is not copyable.** The first version passed `install?.sessionsRoot ??
 *      "not reported"` and rendered a copy button beside it, so the button put the literal string
 *      `not reported` on the clipboard. Offering to copy a placeholder is worse than offering
 *      nothing, so `Fact` takes `string | undefined` and derives the placeholder itself.
 *   2. **The reason is stated once, not six times.** Each row said "the orchestrator has not sent this
 *      yet", which is six repetitions of one fact and buries the actionable part.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { PROTOCOL_VERSION, type AgentKeychainFacts, type InstallFacts } from "@pi-central/protocol";
import { buildInfo, buildLabel } from "../build-info.ts";
import {
  READING_MEASURE_DEFAULT,
  READING_MEASURE_FILL,
  READING_MEASURE_MAX,
  READING_MEASURE_MIN,
  READING_SIZE_MAX,
  READING_SIZE_MIN,
  clampReadingMeasure,
  clampReadingSize,
  READING_TAIL_FOOT,
  READING_TAIL_MIDDLE,
  defaultReadingPrefs,
  parseReadingPrefs,
  readingStyle,
  serializeReadingPrefs,
  type ReadingPrefs,
} from "../reading.ts";
import { READING_PREFS_KEY } from "../reading.ts";
import type { PrefsPersistence } from "../prefs-store.ts";import {
  RAIL_DEFAULT_WIDTH,
  RAIL_MAX_WIDTH,
  RAIL_MIN_WIDTH,
  defaultRailPrefs,
  type RailPrefs,
} from "../rail-prefs.ts";
import { CopyButton } from "./CopyButton.tsx";
import { Loader } from "./Loader.tsx";
import { BoxProfilePanel, type BoxSetupConnection } from "./BoxProfilePanel.tsx";
import { BoxProjectionPanel } from "./BoxProjectionPanel.tsx";
import { defaultCompletionPrefs } from "../completion-prefs.ts";
import type { CompletionPrefs, CompletionToggle } from "../completion-prefs.ts";
import { serializeCompletionToggle } from "../completion-prefs.ts";
import type { NotificationPermissionState } from "../completion-notify.ts";

/**
 * Where preferences are kept, in the reader's words (issue #285).
 *
 * `undefined` is "not reported", not a fourth state: a component test renders this dialog without a shell, and a
 * fabricated "saved in the app" would be a claim nothing measured — the convention `Fact` already sets.
 */
function prefsPersistenceLabel(persistence: PrefsPersistence | undefined): string | undefined {
  switch (persistence) {
    case "installation":
      return "in this installation, so they survive a restart and an update";
    case "origin":
      return "in this browser's storage for this address only, so a different port loses them";
    case "memory":
      return "nowhere durable — they are lost when this window closes";
    default:
      return undefined;
  }
}

/**
 * A row of the `key: value` table.
 *
 * `value` is `string | undefined` rather than a pre-substituted string, deliberately: the placeholder
 * is derived HERE, so no call site can hand a placeholder to the copy button by forgetting to check.
 * That makes the bug above unrepresentable rather than merely fixed.
 */
function Fact({
  label,
  value,
  copyable = false,
  monospace = false,
  note,
}: {
  label: string;
  value: string | undefined;
  copyable?: boolean;
  monospace?: boolean;
  note?: string | undefined;
}) {
  const missing = value === undefined;
  return (
    <>
      <dt>{label}</dt>
      <dd>
        {/*
          The placeholder is NOT styled as a machine string. "not reported" is prose about an absence;
          rendering it in the mono face would make it look like a value that happens to read oddly.
        */}
        <span className={missing ? "settings-absent" : monospace ? "settings-mono" : undefined}>
          {missing ? "not reported" : value}
        </span>
        {copyable && !missing && <CopyButton text={value} label={label.toLowerCase()} />}
        {note !== undefined && <span className="settings-note">{note}</span>}
      </dd>
    </>
  );
}

/**
 * The agent keychain's lock state (issue #269).
 *
 * Four states rather than a boolean, because they have different repairs and the difference is the point: `locked`
 * means unlock it, `absent` means nothing needs unlocking here (the user-wide search list may still find the keys,
 * C13), and `unknown` means the check itself did not answer — which must not be shown as healthy. `needed: false`
 * says the provider configuration resolves no key through a command, so nothing was asked.
 *
 * Rendered as nothing at all when the orchestrator reports nothing. That is the convention the version skew already
 * sets: an absent fact is silence, not a default. A fabricated "unlocked" is exactly the claim C13 records as the
 * expensive mistake — a session that reports idle and then cannot think.
 *
 * The path is shown and copyable in every state, because the whole point of naming it is that macOS's own dialog
 * names neither Pi Central nor the keychain, so the reader cannot otherwise tell which keychain is asking.
 */
function KeychainFact({ facts }: { facts: AgentKeychainFacts | undefined }) {
  if (facts === undefined) return null;
  if (!facts.needed) {
    return (
      <>
        <dt>Agent keychain</dt>
        <dd>
          <span className="settings-absent">not needed</span>
          <span className="settings-note">
            no provider key is resolved by a command, so nothing reads a keychain (C13)
          </span>
        </dd>
      </>
    );
  }
  const consequence =
    facts.state === "unlocked"
      ? "provider keys can be read"
      : facts.state === "locked"
        ? "sessions cannot reach a model until it is unlocked — answer the password prompt, or unlock it in Keychain Access, then retry"
        : facts.state === "absent"
          ? "provider keys are looked up through the user-wide search list, if it lists one (C13)"
          : "this build cannot tell whether provider keys are readable";
  return (
    <>
      <dt>Agent keychain</dt>
      <dd>
        {/*
          The state is rendered as a value (mono) because it is one, and `locked` carries its own class rather than
          being merely stated: it is the one value here that means "this is why nothing works".
        */}
        <span className={facts.state === "locked" ? "settings-mono keychain-locked" : "settings-mono"}>{facts.state}</span>
        <CopyButton text={facts.path} label="agent keychain path" />
        {/* The path before the sentence: the sentence refers to "it", and a pronoun needs its referent first. */}
        <span className="settings-note settings-mono">{facts.path}</span>
        <span className="settings-note">
          {facts.detail} — {consequence}
        </span>
      </dd>
    </>
  );
}

/** The panes, in order. Named here so the nav and the content cannot disagree. */
const SECTIONS: { id: Section; label: string }[] = [
  { id: "display", label: "Display" },
  { id: "box", label: "Strands Box" },
  { id: "about", label: "About" },
];

type Section = "display" | "box" | "about";

export function Settings({
  install,
  ready,
  onClose,
  railPrefs,
  onRailPrefs,
  railMaxWidth,
  prefsPersistence,
  prefsProblem,
  boxSetup,
  onChooseBoxProfile,
  reading,
  completionPrefs,
  completionPermission,
  onRequestCompletionPermission,
  initialSection = "display",
}: {
  install: InstallFacts | undefined;
  boxSetup?: BoxSetupConnection | undefined;
  onChooseBoxProfile?: () => void;
  /**
   * The session rail's preferences (issue #275), read from and written to the SHELL.
   *
   * Not local state, unlike the reading preferences below, and the difference is structural rather than stylistic:
   * `reading.ts`'s effect writes CSS custom properties on `:root`, so the panel can own its own copy and the rest of
   * the app sees the result through the cascade. The rail's preferences are consumed by REACT — whether the column
   * exists, which sections are folded — so a copy here would be a second answer to a question the shell has already
   * answered, and the rail would keep rendering the old one until the dialog closed.
   */
  /**
   * Absent together, and then the section is not rendered at all.
   *
   * The rule every other capability in this app follows: a surface that cannot carry out the choice does not offer
   * it. It also keeps this dialog renderable in isolation — the component tests build it with the installation facts
   * alone, and a required preference store would have made "render Settings" mean "build half a shell".
   */
  railPrefs?: RailPrefs | undefined;
  onRailPrefs?: ((change: (current: RailPrefs) => RailPrefs) => void) | undefined;
  /** The widest this window can give, so the slider's maximum is the number the drag would also stop at. */
  railMaxWidth?: number | undefined;
  /**
   * Where the reader's preferences are actually kept (issue #285).
   *
   * Absent in a component test that builds this dialog from installation facts alone, which is why the statement
   * below is conditional rather than required: "render Settings" must not mean "build half a shell".
   */
  prefsPersistence?: PrefsPersistence | undefined;
  /**
   * The message about preferences that cannot be kept, when there is one.
   *
   * Received from the shell rather than measured here, because the measurement already happened: the store probes
   * once at load, and a second probe in this dialog would be a second answer to a question already answered — the
   * shape `railPrefs` exists to avoid.
   */
  prefsProblem?: string | undefined;
  /**
   * The reading preferences, from the shell's one store (issue #285).
   *
   * Absent together, and then the panel keeps a LOCAL copy as before. They are passed in the app because the shell's
   * store is the only thing that can reach the installation: a `localStorage` read here would be the per-origin bug
   * this change removes, hiding in the one dialog that edits the value.
   */
  reading?: { get: () => ReadingPrefs; set: (next: ReadingPrefs) => void } | undefined;
  /** OS completion notification preferences (SN-5), read and written through the shell store. */
  completionPrefs?: { get: () => CompletionPrefs; set: (next: CompletionPrefs) => void } | undefined;
  /** Current browser permission state, when the browser adapter is active. */
  completionPermission?: NotificationPermissionState | undefined;
  /** Requests browser notification permission from the checkbox action only. */
  onRequestCompletionPermission?: (() => Promise<NotificationPermissionState> | NotificationPermissionState) | undefined;
  /**
   * Whether a snapshot has arrived yet.
   *
   * The difference between "the orchestrator has not answered yet" and "this orchestrator does not
   * send these facts" — which are different problems with different fixes, and only the second means
   * something is out of date. Without it the surface would have to say "not reported" and leave the
   * reader to guess, which is how the version skew in issue #8 stayed confusing.
   */
  ready: boolean;
  onClose: () => void;
  /**
   * Which pane opens first.
   *
   * Defaults to Display. Tests can render the other panes without simulating navigation.
   */
  initialSection?: Section;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);

  /**
   * Which pane is showing.
   *
   * Local, not persisted: which tab you last looked at is not a preference, and remembering it would
   * mean a reader opening Settings to change the text size landed on About because that is where they
   * were last month.
   */
  const [section, setSection] = useState<Section>(initialSection);
  const sandboxSelection = install?.sandboxSelection;
  const hasBoxSetup = boxSetup !== undefined && (install?.boxProfile !== undefined ||
    sandboxSelection?.box !== undefined || sandboxSelection?.saved?.kind === "box");

  useEffect(() => {
    // Focus moves INTO the surface, so the keyboard is not left on the page behind it — and `Esc` is
    // bound to the window rather than to the surface, because a user who has tabbed to a control
    // still expects Esc to close it.
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  // The orchestrator's protocol version, when it has told us. Compared against this UI's below — the
  // pair is the diagnostic for the exact failure that motivated this surface: a skew reported as
  // `unknown kind`, from a connection that had said `hello`.
  const orchestratorProtocol = install?.protocol;
  const skew = orchestratorProtocol !== undefined && orchestratorProtocol !== PROTOCOL_VERSION;

  return (
    <div className="modal-backdrop" onClick={onClose} role="presentation">
      <div
        className="modal settings"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        onClick={(event) => event.stopPropagation()}
      >
        <h3 id="settings-title">This installation</h3>

        {/*
          One explanation, stated once. `role="status"` rather than `alert`: it describes a state the
          user opened the surface to read, so announcing it assertively would be noise.

          When a snapshot HAS arrived and the facts are still absent, the cause is knowable — this
          orchestrator does not send the field — so the message names it and gives the fix. That is
          the same move as the version-skew message in `connection.ts`: turn a state that looks like a
          broken UI into one that says what to do.
        */}
        {install === undefined && (ready ? (
          <p className="settings-absent-note" role="status">
            <strong>This orchestrator is older than this UI.</strong> It does not report the facts
            below, so nothing here can be shown. Restart it to pick up the current build — see{" "}
            <code>docs/DOGFOODING.md</code>.
          </p>
        ) : (
          <Loader className="settings-absent-note" text="Waiting for the orchestrator…" />
        ))}

        {/*
          Two panes, because four sections in one column made a wall: the reader's own preferences, the
          build's identity, where the files live, and a statement about updates all competed for one
          scroll. A left menu gives each a name and puts the most-used first (issue #142).

          `Display` is the default tab because it is the only section here that a reader is likely to
          CHANGE; the others are things you look up once.
        */}
        <div className="settings-panes">
          <nav className="settings-nav" aria-label="Settings sections">
            {SECTIONS.filter(({ id }) => id !== "box" || hasBoxSetup).map(({ id, label }) => (
              <button
                key={id}
                type="button"
                className={id === section ? "settings-nav-item is-active" : "settings-nav-item"}
                aria-current={id === section ? "page" : undefined}
                onClick={() => setSection(id)}
              >
                {label}
              </button>
            ))}
          </nav>

          <div className="settings-content">
            {section === "display" ? (
              <>
                <ReadingPanel {...(reading === undefined ? {} : { reading })} />
                {railPrefs !== undefined && onRailPrefs !== undefined && (
                  <RailPanel prefs={railPrefs} onChange={onRailPrefs} maxWidth={railMaxWidth ?? RAIL_MAX_WIDTH} />
                )}
                <NotificationsPanel
                  persistence={prefsPersistence}
                  prefs={completionPrefs}
                  permission={completionPermission}
                  onRequestPermission={onRequestCompletionPermission}
                />
              </>
            ) : section === "box" && hasBoxSetup && boxSetup !== undefined ? (
              <>
                {sandboxSelection?.source === "environment" && (
                  <section>
                    <h4>Launch override</h4>
                    <p>This server is using an environment variable instead of the saved choice. Remove the override and restart Pi Central to use or change the saved profile.</p>
                    {sandboxSelection.saved?.kind === "box" && <p>Saved Box profile: <strong>{sandboxSelection.saved.profile}</strong></p>}
                  </section>
                )}
                {/*
                  One section, one heading, one action.
                  
                  Measured in the panel: the choice button used to be a section of its own, so it floated above
                  "CONFIGURED BOX PROFILE" with nothing saying what it changed. It belongs in that heading row. When there
                  is no profile yet the same row names the state instead, because "Choose a Box profile" over an empty
                  pane does not say what you are choosing between.
                */}
                {install?.boxProfile === undefined ? (
                  sandboxSelection?.box !== undefined && onChooseBoxProfile !== undefined && (
                    <section>
                      <div className="reading-head">
                        <h4>Strands Box</h4>
                        <button type="button" className="btn btn-quiet" disabled={!boxSetup.connected} onClick={onChooseBoxProfile}>
                          {sandboxSelection.restartRequired ? "Review saved choice" : "Choose a Box profile"}
                        </button>
                      </div>
                      <p className="settings-note">
                        {sandboxSelection.restartRequired && sandboxSelection.saved?.kind === "box"
                          ? `Restart Pi Central to use the saved profile ${sandboxSelection.saved.profile}.`
                          : "Sessions currently use Safehouse."}
                      </p>
                    </section>
                  )
                ) : (
                  <BoxProfilePanel key={install.boxProfile.path} facts={install.boxProfile}
                    allowMissingCreation={sandboxSelection?.source !== "saved"} connection={boxSetup}
                    {...(onChooseBoxProfile === undefined || sandboxSelection?.box === undefined ? {} : {
                      action: (
                        <button type="button" className="btn btn-quiet" disabled={!boxSetup.connected}
                          onClick={onChooseBoxProfile}>
                          {sandboxSelection.restartRequired ? "Review saved choice" : "Use a different Box profile"}
                        </button>
                      ),
                    })} />
                )}
                {install?.boxProjection !== undefined && <BoxProjectionPanel facts={install.boxProjection} />}
              </>
            ) : (
              <>
                <section>
                  <h4>This build</h4>
                  <dl className="kv">
                    <Fact label="Version" value={install?.version} />
                    {/*
                      The UI's own identity (issue #114). The row above is the PACKAGE version, which is the
                      same for every build of it — so it cannot tell you whether the bundle your tab is
                      running matches the `dist/` on disk. This can.
                    */}
                    <Fact
                      label="UI build"
                      value={buildLabel()}
                      note={
                        buildInfo().commit === "dev"
                          ? "built outside a git checkout, so there is no commit to name"
                          : undefined
                      }
                    />
                    {/*
                      What the ORCHESTRATOR is serving, beside what this page IS.

                      Two different questions that look identical when a change does not appear: the entry bundle the
                      served `index.html` names, and the commit this page was built from. When they disagree the tab
                      is holding an older document than the one on disk, which is exactly the state that made a new
                      control invisible while the code was correct -- and there was no way to see it from the app.
                    */}
                    <Fact
                      label="Served UI"
                      value={install?.ui?.entry}
                      monospace
                      note={
                        install?.ui === undefined
                          ? "the orchestrator did not report what it is serving"
                          : `built ${install.ui.builtAt.slice(0, 16).replace("T", " ")}`
                      }
                    />
                    <Fact
                      label="Protocol"
                      value={orchestratorProtocol === undefined ? undefined : `v${orchestratorProtocol}`}
                      note={
                        orchestratorProtocol === undefined
                          ? undefined
                          : skew
                            ? `MISMATCH — this UI speaks v${PROTOCOL_VERSION}. One half is out of date; see docs/DOGFOODING.md.`
                            : `matches this UI (v${PROTOCOL_VERSION})`
                      }
                    />
                  </dl>
                </section>

                <section>
                  <h4>Where things live</h4>
                  <dl className="kv">
                    {/*
                      Where the reader's preferences are kept (issue #285).

                      Not decoration: before this, they were in `localStorage`, which belongs to an ORIGIN — and the
                      desktop shell loads the UI from a different port on every launch, so every preference was lost
                      silently. A reader who has just had their model list survive a relaunch deserves to know why,
                      and a reader whose peer is too old to keep them deserves to be told before they spend ten
                      minutes arranging a list that will not come back.
                    */}
                    <Fact
                      label="Preferences"
                      value={prefsPersistenceLabel(prefsPersistence)}
                      {...(prefsProblem === undefined ? {} : { note: prefsProblem })}
                    />
                    <Fact label="Sessions" value={install?.sessionsRoot} copyable monospace />
                    <Fact label="Workspaces" value={install?.workspaceRoot} copyable monospace />
                    <Fact
                      label="Agent root"
                      value={install?.agentRoot}
                      copyable
                      monospace
                      note={
                        install === undefined
                          ? undefined
                          : install.agentRootManaged
                            ? "managed by Pi Central"
                            : "external — not created or modified by Pi Central"
                      }
                    />
                    {/*
                      The agent keychain's lock state (issue #269).

                      After a reboot this is the answer to "why do my sessions say they cannot reach a model, and what
                      is that password dialog for?". Until now the only place it surfaced was a failed model call, which
                      read as a UI bug — so the state is stated HERE, with the path, beside the other paths the reader
                      may need to unlock or inspect by hand.

                      Inside the `<dl>` because it is one more `label: value` row, and a `<dt>`/`<dd>` pair outside a
                      list is not a row — it is invalid markup a screen reader has to guess at.
                    */}
                    <KeychainFact facts={install?.keychain} />
                  </dl>
                </section>

                <section>
                  <h4>This copy</h4>
                  {/*
                    Where the command lives for the person who never reads a README.

                    Deliberately NOT a button and NOT an automatic check: the app cannot verify itself — a
                    malicious build would omit the check — and shelling out to `npm audit signatures` would
                    introduce outbound network calls this app does not otherwise make. So it states the
                    command and the reason to run it, which is the honest version of help.
                  */}
                  <p className="settings-note settings-verify">
                    This build cannot check its own provenance; a compromised build would simply skip the
                    check. To verify the package you installed, run{" "}
                    <code>npm audit signatures</code> in a terminal — before the first run if you have not
                    started it yet. The startup banner also prints the directory this copy was loaded from,
                    which is how to tell a global install from a checkout.
                  </p>
                </section>

                <section>
                  <h4>Updates</h4>
                  {/*
                    A statement, not a control. Update checking is not built (#55), and a disabled checkbox
                    would imply the feature exists and is merely switched off.
                  */}
                  <p className="settings-note settings-updates">
                    Updates are applied explicitly from a terminal: run <code>pi-central update</code> in an
                    installer-created copy. The dashboard does not check in the background, and nothing is
                    installed without asking; a running orchestrator asks before restarting your sessions.
                  </p>
                </section>
              </>
            )}
          </div>
        </div>

        <div className="dialog-actions">
          <button type="button" className="btn" ref={closeRef} onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * The transcript's text size and measure (issue #134).
 *
 * ## Why these two, and not alignment
 *
 * *"The transcript looks lost on bigger screens"* is a preference — 72ch at 15px is comfortable on a 13"
 * laptop and cramped on a 27" display. Alignment was tried once (#92), produced five defects, and was
 * reverted; it is deliberately not offered here.
 *
 * ## The live sample
 *
 * The choice is judged **in the panel it is made in**, at the same size and measure, so the reader does not
 * have to close Settings to see what they did. It also makes the `ch`/`px` interaction visible: raising the
 * size widens the measure too, because `1ch` is measured in the prose's own font.
 */
/**
 * OS completion notification controls (SN-5).
 *
 * Shown only when preferences live in the installation. A component test that renders Settings without a completion
 * store still gets the non-installation sentence, never a dead checkbox. Permission is requested ONLY from the first
 * checkbox's off→on transition, never on mount or page load.
 */
function NotificationsPanel({
  persistence,
  prefs,
  permission,
  onRequestPermission,
}: {
  persistence: PrefsPersistence | undefined;
  prefs: { get: () => CompletionPrefs; set: (next: CompletionPrefs) => void } | undefined;
  permission: NotificationPermissionState | undefined;
  onRequestPermission:
    | (() => Promise<NotificationPermissionState> | NotificationPermissionState)
    | undefined;
}) {
  const [, rerender] = useState(0);
  const [localPermission, setLocalPermission] = useState<NotificationPermissionState>(permission ?? "default");
  useEffect(() => {
    if (permission !== undefined) setLocalPermission(permission);
  }, [permission]);

  if (persistence !== "installation") {
    return (
      <section>
        <h4>Notifications</h4>
        <p className="settings-note">
          OS notifications require a Pi Central installation or the desktop app.
        </p>
      </section>
    );
  }

  const current = prefs?.get() ?? defaultCompletionPrefs();
  const disabled = prefs === undefined;
  const toggle = (key: keyof CompletionPrefs, value: CompletionToggle): void => {
    if (prefs === undefined) return;
    prefs.set({ ...current, [key]: value });
    rerender((n) => n + 1);
  };

  const requestIfNeeded = (): void => {
    if (localPermission !== "default") return;
    const result = onRequestPermission?.();
    if (result !== undefined && typeof (result as Promise<NotificationPermissionState>).then === "function") {
      void (result as Promise<NotificationPermissionState>).then((state) => {
        if (state !== undefined) setLocalPermission(state);
      });
    } else if (result !== undefined) {
      setLocalPermission(result as NotificationPermissionState);
    }
  };

  return (
    <section>
      <h4>Notifications</h4>
      <p className="settings-note" style={{ marginTop: 0 }}>
        One operating-system notification when a task finishes, while a Pi Central page or installed PWA is running.
      </p>
      <label className="reading-row">
        <span>Task completion</span>
        <span style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
          <input
            type="checkbox"
            checked={current.enabled === "on"}
            disabled={disabled}
            aria-label="Notify when a task finishes"
            onChange={(event) => {
              const next = event.target.checked ? "on" : "off";
              toggle("enabled", next);
              if (current.enabled === "off" && next === "on") requestIfNeeded();
            }}
          />
          Notify when a task finishes
        </span>
        <span />
      </label>
      <label className="reading-row">
        <span>Focus rule</span>
        <span style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
          <input
            type="checkbox"
            checked={current.backgroundOnly === "on"}
            disabled={disabled}
            aria-label="Only when Pi Central is not focused"
            onChange={(event) => toggle("backgroundOnly", event.target.checked ? "on" : "off")}
          />
          Only when Pi Central is not focused
        </span>
        <span />
      </label>
      {localPermission === "unsupported" ? (
        <p className="settings-note">This browser does not provide the Notification API.</p>
      ) : (
        <p className="settings-note">
          Browser permission: <code>{localPermission}</code>
          {localPermission === "denied" ?
            ". The browser must allow notifications for this site; it will not ask again automatically." :
            null}
          {localPermission === "default" ? (
            <>
              {" "}
              <button
                type="button"
                className="btn btn-quiet"
                aria-label="Allow notifications"
                onClick={() => requestIfNeeded()}
              >
                Allow notifications
              </button>
            </>
          ) : null}
        </p>
      )}
    </section>
  );
}

function ReadingPanel({ reading }: { reading?: { get: () => ReadingPrefs; set: (next: ReadingPrefs) => void } }) {
  /*
   * TWO modes, and the fallback is not dead code.
   *
   * In the app (`reading` supplied) the shell's store owns the value, so a panel-local copy would be a second answer
   * that disagrees with the one applied before the first paint — the shape `railPrefs` documents. In a component
   * test, which renders this dialog from installation facts alone, no store exists, so a local copy keeps the panel
   * renderable. That was the point of the optionality.
   */
  const [local, setLocal] = useState<ReadingPrefs>(() =>
    reading === undefined ? defaultReadingPrefs() : reading.get(),
  );
  const prefs = reading === undefined ? local : reading.get();
  /**
   * One setter for both modes.
   *
   * A functional form, because every control here derives its next value from the current one and three sliders can
   * emit inside one frame. In the app it writes through the shell's store, which is what reaches the installation;
   * in a test it moves the local copy so the panel still renders.
   */
  const setPrefs = useCallback(
    (change: (current: ReadingPrefs) => ReadingPrefs) => {
      const next = change(prefs);
      if (reading === undefined) setLocal(next);
      else reading.set(next);
    },
    [prefs, reading],
  );

  // Applied to `:root` so the whole app reads them, and written on every change — a size that did not
  // survive a reload would be a control lying about being a setting.
  useEffect(() => {
    const root = document.documentElement;
    for (const [property, value] of Object.entries(readingStyle(prefs))) {
      root.style.setProperty(property, value);
    }
  }, [prefs]);

  const filled = prefs.measure === READING_MEASURE_FILL;

  return (
    <section>
      <div className="reading-head">
        <h4>Reading</h4>
        {/*
          Reset, because a preference you cannot get back from is a trap: a reader nudges a slider, dislikes
          it, and has no way to know what "normal" was. Disabled when already at the defaults, so the control
          says whether there is anything to undo rather than offering a no-op (issue #142).
        */}
        <button
          type="button"
          className="btn btn-quiet"
          onClick={() => setPrefs(() => defaultReadingPrefs())}
          disabled={
            prefs.sizePx === defaultReadingPrefs().sizePx &&
            prefs.measure === defaultReadingPrefs().measure &&
            prefs.tail === defaultReadingPrefs().tail
          }
          title="Back to what this build ships with"
        >
          Reset to defaults
        </button>
      </div>
      <p className="settings-note" style={{ marginTop: 0 }}>
        Affects the transcript only. Raising the size widens the line too, because the measure is relative
        to the text.
      </p>

      <label className="reading-row">
        <span>Text size</span>
        <input
          type="range"
          min={READING_SIZE_MIN}
          max={READING_SIZE_MAX}
          step={1}
          value={prefs.sizePx}
          aria-label="Transcript text size in pixels"
          onChange={(event) => setPrefs((c) => ({ ...c, sizePx: clampReadingSize(Number(event.target.value)) }))}
        />
        <span className="mono reading-value">{prefs.sizePx}px</span>
      </label>

      <label className="reading-row">
        <span>Line length</span>
        <input
          type="range"
          min={READING_MEASURE_MIN}
          max={READING_MEASURE_MAX}
          step={2}
          value={filled ? READING_MEASURE_MAX : prefs.measure}
          disabled={filled}
          aria-label="Transcript line length in characters"
          onChange={(event) =>
            setPrefs((c) => ({ ...c, measure: clampReadingMeasure(Number(event.target.value)) }))
          }
        />
        <span className="mono reading-value">{filled ? "fill" : `${prefs.measure}ch`}</span>
      </label>

      <label className="reading-row">
        <span />
        <span style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
          <input
            type="checkbox"
            checked={filled}
            onChange={(event) =>
              setPrefs((c) => ({ ...c, measure: event.target.checked ? READING_MEASURE_FILL : READING_MEASURE_DEFAULT }))
            }
          />
          Use the full width
        </span>
        <span />
      </label>

      {/*
        WHERE THE NEWEST LINE SITS (ADR-0017).

        Two radio buttons rather than a slider, because this is not a quantity — it is a choice between "the tail
        is held above the foot" and "the tail sits flush with the foot". A slider would invite a third value at
        the top, which the ADR refuses: it doubles the space under the tail for a complaint nobody made.

        Judged live in the transcript behind the dialog, like the size, rather than by a preview.
      */}
      <fieldset className="reading-row reading-tail">
        <legend>Newest line</legend>
        <label>
          <input
            type="radio"
            name="reading-tail"
            checked={prefs.tail === READING_TAIL_MIDDLE}
            onChange={() => setPrefs((c) => ({ ...c, tail: READING_TAIL_MIDDLE }))}
          />
          Held above the foot
        </label>
        <label>
          <input
            type="radio"
            name="reading-tail"
            checked={prefs.tail === READING_TAIL_FOOT}
            onChange={() => setPrefs((c) => ({ ...c, tail: READING_TAIL_FOOT }))}
          />
          Flush with the foot
        </label>
      </fieldset>

      {/*
        The sample shows the SIZE, and deliberately not the width (issue #142).

        A width preview inside a 440px dialog is a lie twice over: the dialog clamps it, so 82ch and 100ch
        look identical, and it is not the width you will get — the transcript has its own column. The reader
        sees the real width in the transcript behind this dialog, live, which is better than any preview.

        `aria-hidden`: it is decorative, and a screen reader gains nothing from a pangram.
      */}
      <div className="reading-sample" aria-hidden="true">
        <span>
          The quick brown fox jumps over the lazy dog.
        </span>
      </div>
    </section>
  );
}

/**
 * The session rail's own controls (issue #275).
 *
 * ## Why these are preferences and not a layout decision
 *
 * *"it becomes distracting if you see it all the time"* has no single right answer, which is the same conclusion
 * `reading.ts` reached about the transcript's measure. At twelve sessions the rail cost roughly thirty-three lines of
 * chrome beside the conversation; at two it costs six and is the fleet view the product exists for. Only the reader
 * knows which of those they are having.
 *
 * ## Four controls, and what each one is allowed to hide
 *
 *   - **Width** — geometry only. Nothing becomes unreachable.
 *   - **Density** — `calm` keeps the state edge, the name and the chips, and drops the metrics line where it says
 *     nothing (nothing near-full, nothing queued, no failure). The reasons to ACT are never dropped; that is the rule
 *     `showsRowMetrics` states and the row's own comment asks for.
 *   - **Show the session list** — the rail becomes summoned rather than docked, which is the only option that gives the
 *     transcript more room instead of re-arranging what competes for it. The control that hides it is also the one that
 *     brings it back: the activity bar's `☰`.
 *   - **Folded sections** — `Idle` and `Stopped` only. `Needs you`, `Failed` and `Running` are not offered here
 *     because they are not foldable at all: a session blocked on a dialog cannot progress without the reader, and a
 *     session that is spending money must stay on screen.
 */
function RailPanel({
  prefs,
  onChange,
  maxWidth,
}: {
  prefs: RailPrefs;
  onChange: (change: (current: RailPrefs) => RailPrefs) => void;
  maxWidth: number;
}) {
  return (
    <section>
      <div className="reading-head">
        <h4>Session list</h4>
        {/*
          Reset, for the reason the reading panel records: a preference you cannot get back from is a trap, and a reader
          who has nudged four controls has no way to know what "normal" was. Disabled at the defaults, so the control
          says whether there is anything to undo rather than offering a no-op (issue #142).
        */}
        <button
          type="button"
          className="btn btn-quiet"
          onClick={() => onChange(() => defaultRailPrefs())}
          disabled={
            prefs.width === RAIL_DEFAULT_WIDTH &&
            prefs.density === "full" &&
            !prefs.hidden &&
            !prefs.focus &&
            !prefs.collapsed.idle &&
            !prefs.collapsed.stopped
          }
          title="Back to what this build ships with"
        >
          Reset to defaults
        </button>
      </div>
      <p className="settings-note" style={{ marginTop: 0 }}>
        Affects the list of sessions only. A session that is running, failed, or waiting for an answer is always shown.
      </p>

      <label className="reading-row">
        <span>Width</span>
        <input
          type="range"
          min={RAIL_MIN_WIDTH}
          max={maxWidth}
          step={8}
          value={Math.min(prefs.width, maxWidth)}
          aria-label="Session list width in pixels"
          /*
            Clamped to the range THIS dialog offers, not through `clampRailWidth` — which needs a viewport width and
            would have to be given a guess. The slider's own `min`/`max` are `RAIL_MIN_WIDTH` and `railMaxWidth(vw)`, so
            the guard here is only against a value that is not a number at all.
          */
          onChange={(event) => {
            const next = Number(event.target.value);
            if (!Number.isFinite(next)) return;
            onChange((c) => ({ ...c, width: Math.min(maxWidth, Math.max(RAIL_MIN_WIDTH, Math.round(next))) }));
          }}
        />
        <span className="mono reading-value">{prefs.width}px</span>
      </label>

      <label className="reading-row">
        <span>Row density</span>
        <span style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
          <input
            type="checkbox"
            checked={prefs.density === "calm"}
            aria-label="Show one line per session where there is nothing to act on"
            onChange={(event) => onChange((c) => ({ ...c, density: event.target.checked ? "calm" : "full" }))}
          />
          Compact rows where nothing needs doing
        </span>
        <span />
      </label>

      <label className="reading-row">
        <span>Show the session list</span>
        <span style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
          <input
            type="checkbox"
            checked={!prefs.hidden}
            onChange={(event) => onChange((c) => ({ ...c, hidden: !event.target.checked }))}
          />
          {/*
            The consequence is stated where the choice is made, because it is the one control here that moves a surface
            off the page: a reader who unticked it and could not find the list again would have no reason to connect the
            two. Below 1024px this box does nothing — the window has already made the decision — and saying so is
            better than a control that appears inert.
          */}
          {prefs.hidden ? "Hidden — open it from ☰ in the left bar" : "Shown beside the conversation"}
        </span>
        <span />
      </label>

      <label className="reading-row">
        {/*
          "Zen mode", the name the reader used, with the app's own name for it after — `Zen mode (reading focus)`.
          Two names were in play: the code and the ADR say "reading focus", and the request said *"many apps call it Zen
          Mode, and the Option + Shift + Z can toggle Zen mode"*. A reader who learns one and finds the other has to
          decide whether they are the same thing, so the surface a reader meets states both — and the chord, since this
          is the only place the mode is offered by name.
        */}
        <span>Zen mode (reading focus)</span>
        <span style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
          <input
            type="checkbox"
            checked={prefs.focus}
            aria-label="Give the conversation the window"
            onChange={(event) => onChange((c) => ({ ...c, focus: event.target.checked }))}
          />
          {prefs.focus ? "The conversation has the window" : "Step the chrome back around the conversation"}
        </span>
        <span />
      </label>
      <p className="settings-note">
        Folds the window's own chrome — not the conversation. The session's details become a tab on the conversation's
        edge: hover it to peek, click to pin, Escape to unpin. Toggled with the keys in Settings’ own shortcut list (⌘K), and from the keyboard directly.
      </p>

      <label className="reading-row">
        <span>Fold small groups</span>
        <span style={{ display: "flex", gap: 12, alignItems: "center", fontSize: 12, flexWrap: "wrap" }}>
          <span style={{ display: "flex", gap: 4, alignItems: "center" }}>
            <input
              type="checkbox"
              checked={prefs.collapsed.idle}
              onChange={(event) => onChange((c) => ({ ...c, collapsed: { ...c.collapsed, idle: event.target.checked } }))}
            />
            Idle
          </span>
          <span style={{ display: "flex", gap: 4, alignItems: "center" }}>
            <input
              type="checkbox"
              checked={prefs.collapsed.stopped}
              onChange={(event) =>
                onChange((c) => ({ ...c, collapsed: { ...c.collapsed, stopped: event.target.checked } }))
              }
            />
            Stopped
          </span>
        </span>
        <span />
      </label>
      <p className="settings-note">
        A folded group opens itself when a session arrives in it, so a session finishing is still visible without
        expanding anything. Its count stays on the heading either way.
      </p>
    </section>
  );
}
