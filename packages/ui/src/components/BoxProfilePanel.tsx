import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { BoxProfileFacts, BoxProfileOperation, BoxProfileOutcome, BoxProfilePreview, Control, Event } from "@pi-central/protocol";
import { CopyButton } from "./CopyButton.tsx";
import { OpenDirectorySheet } from "./OpenDirectorySheet.tsx";
import { useSlowBoxRequest } from "./useSlowBoxRequest.ts";

export type BoxProfileReply = Extract<Event, { kind: "boxProfile" }>;
type PreviewOutcome = Extract<BoxProfileOutcome, { status: "preview" }>;
export type BoxPreviewReply = Pick<BoxProfileReply, "requestId"> & { outcome: PreviewOutcome };
export interface BoxSetupConnection {
  connected: boolean;
  project?: string;
  reply?: BoxProfileReply | undefined;
  send: (control: Control) => boolean | undefined;
}

const BOX_PROFILE_GUIDE = "https://github.com/strands-agents/box/blob/main/docs/cli/profiles.md";
const PROVIDER_MESSAGES = {
  empty: "Choose at least one provider.",
  inactive: "No credential yet. Pi can’t answer prompts.",
  active: "A selected provider has a credential.",
};

export function BoxProfileReview({ preview, onCreate, onCancel, onProviderChange, draft, canSave = true, saving = false, guide = false }: {
  preview: BoxProfilePreview;
  onCreate: () => void;
  onProviderChange?: (name: string, checked: boolean) => void;
  draft?: readonly string[] | undefined;
  canSave?: boolean;
  saving?: boolean;
  /** Leaving the review before anything is written. Safe by definition: a preview writes nothing. */
  onCancel?: (() => void) | undefined;
  guide?: boolean;
}) {
  const Subtitle = guide ? "h3" : "h5";
  const choices = preview.available ?? preview.providers;
  const selected = new Set(draft ?? preview.providers.map(({ name }) => name));
  const hasActiveProvider = preview.providers.some(({ route }) => route === "active");
  const model = preview.model ?? (hasActiveProvider ? "Pi will choose" : "None");
  const started = preview.providers;
  const empty = selected.size === 0 && (onProviderChange !== undefined || preview.problem !== undefined);
  const problem = draft === undefined ? preview.problem : undefined;
  const hasSelectedCredential = choices.some((provider) =>
    selected.has(provider.name) && provider.host !== undefined && !("blocked" in provider && provider.blocked));
  const status = empty ? "empty" : hasSelectedCredential ? "active" : "inactive";
  // A provider whose account already sits behind a credential nobody set: the row keeps its account, the hint says so.
  const slowSave = useSlowBoxRequest(saving);
  return (
    <div className={guide ? "box-profile-review is-step" : "box-profile-review"}>
      {guide ? <BoxStepHeader title="Review the suggested setup" /> : <h4>Review the suggested setup</h4>}
      <dl className="box-profile-summary">
        <div><dt>Starting model</dt><dd className="box-starting-model" title={model}>{model}</dd></div>
      </dl>
      <Subtitle>Model providers</Subtitle>
      {onProviderChange === undefined ? (
        <ul className="box-profile-routes">
          {preview.providers.map((provider) => (
            <li key={provider.name}>
              <strong>{provider.name}</strong>
              <span className={`box-route-label is-${provider.route}`}>
                {provider.route === "active" ? "Will be enabled" : provider.route === "inactive" ? "Needs a credential" : "Not configured"}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <ul className="box-profile-choices">
          {choices.map((provider) => {
            const blocked = "blocked" in provider ? provider.blocked : undefined;
            return (
              <li key={provider.name}>
                <label className="box-provider-choice">
                  <input
                    type="checkbox"
                    checked={selected.has(provider.name)}
                    aria-disabled={saving || undefined}
                    onChange={(event) => { if (!saving) onProviderChange(provider.name, event.target.checked); }}
                  />
                  <span>
                    <strong>{provider.name}</strong>
                    <span className="box-provider-note">
                      {/*
                        "ready" was a claim this screen cannot make. It meant "this provider is in the profile", but
                        read as "this will work", and the two differ for exactly the providers the review is about: a
                        key in the login keychain is unreachable from a box (C23). So a blockable provider states what
                        is missing, and a reachable one states the model count and nothing more.
                      */}
                      {blocked ?? (provider.modelCount > 0 ? `${provider.modelCount} models` : undefined)}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      <p id={`${guide === true ? "box-step" : "box-review"}-status`}
        className={`box-provider-status${empty || problem !== undefined ? " is-blocking" : ""}`} role="status">
        {/*
          A healthy selection says nothing. "A selected provider has a credential" restated the rows above it, and the
          reader is looking at a list of providers precisely to learn that; the line is reserved rather than removed so
          the review does not move when a message does appear.
        */}
        <span>{empty ? PROVIDER_MESSAGES.empty : (problem ?? (status === "active" ? "" : PROVIDER_MESSAGES[status]))}</span>
      </p>
      <details>
        <summary>Technical details</summary>
        {preview.model !== undefined && <><Subtitle>Starting model</Subtitle><p>{preview.model}</p></>}
        {preview.cwd !== undefined && (
          <>
            <Subtitle>Where Box checks it</Subtitle>
            <p className="mono">{preview.cwd}</p>
          </>
        )}
        <Subtitle>Where we’ll save your profile</Subtitle>
        <ul className="box-profile-paths">{preview.files.map((path) => <li key={path}><code>{path}</code></li>)}</ul>
        <Subtitle>Provider connections</Subtitle>
        <ul>
          {preview.providers.map((provider) => (
            <li key={provider.name}>
              {provider.name}: {provider.host ?? "no destination configured"}
              {provider.credential !== undefined && <> (credential: <code>{provider.credential}</code>)</>}
            </li>
          ))}
        </ul>
        {started.length > 0 && (
          <>
            <Subtitle>What this profile makes reachable</Subtitle>
            <ul>{started.map((provider) => <li key={provider.name}>{provider.name}: {
              provider.route === "active" ? "reachable" : "a commented route, because its credential is missing"
            }</li>)}</ul>
          </>
        )}
        {/*
          The unwritable paths as a LIST, not as prose.
          
          They arrived as one long sentence per file — five consecutive notes about `~/.ssh` on the machine that
          prompted this, each repeating the sentence about `deny_write` taking folders. A reader needs the folder and
          what fell back, which is two facts, not five paragraphs.
        */}
        {preview.unwritable !== undefined && preview.unwritable.length > 0 && (
          <>
            <Subtitle>Not writable, so read-only</Subtitle>
            <p>The sandbox denies writing these, but the folder that would express that does not exist here, so each
              falls back to a read-only deny.</p>
            <ul>{preview.unwritable.map(({ folder, paths }) => (
              <li key={folder}>
                <code>{folder}</code>: {paths.length === 1 ? "1 file" : `${paths.length} files`} ({paths.map((path) =>
                  path.startsWith(folder + "/") ? path.slice(folder.length + 1) : path).join(", ")})
              </li>
            ))}</ul>
          </>
        )}
        {preview.notes.length > 0 && (
          <>
            <Subtitle>Setup notes</Subtitle>
            <ul>{preview.notes.map((note, index) => <li key={index}>{note}</li>)}</ul>
          </>
        )}
      </details>
      {slowSave && <p className="box-setup-note" role="status">Saving your profile and checking it with Box…</p>}
      <div className="box-setup-actions">
        <button type="button" className="btn btn-primary" disabled={empty || problem !== undefined}
          aria-disabled={!canSave || undefined} onClick={() => { if (canSave) onCreate(); }}
          aria-describedby={started.length === 0 ? `${guide === true ? "box-step" : "box-review"}-status` : undefined}>Save this profile</button>
        {onCancel !== undefined && (
          <button type="button" className="btn btn-quiet" onClick={onCancel}>Cancel</button>
        )}
      </div>
    </div>
  );
}

interface BoxSetupActions {
  /** The fastest check that the profile works: a session in Pi Central’s own workspace, with no project. */
  onStartFirstSession: (cwd?: string) => void;
  onOpenDashboard: () => void;
  /** Only needed to choose a project after setup; the profile check itself supplies its own folder. */
  picker?: { home?: string | undefined } | undefined;
}

export function BoxProfileGuideLink() {
  return (
    <a className="box-setup-docs" href={BOX_PROFILE_GUIDE} target="_blank" rel="noreferrer">
      Read the Box profile guide<span className="visually-hidden"> (opens in a new tab)</span>
    </a>
  );
}

/**
 * The header every step of the flow shares.
 *
 * It exists because each step used to hand-roll its own: the first screen had an eyebrow and a page-size title, the
 * review had a 13px `<h2>` under a hairline rule, and the checking screen had the title but not the eyebrow. Landing
 * on the review after pressing "Set up Box for me" therefore looked like a fragment of a page rather than the next
 * step of one — the reader had no title telling them where they were in the flow.
 *
 * One `<h1>` per screen, so a heading list reads as the flow rather than as a set of unrelated sections.
 */
function BoxStepHeader({ title, subtitle, lead, children }: {
  title: ReactNode;
  subtitle?: ReactNode;
  /** Activity, above the title. A waiting screen is recognised by its motion before its words are read. */
  lead?: ReactNode;
  children?: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  return (
    <header className="box-setup-intro">
      <p className="box-setup-product">Pi Central</p>
      {lead}
      <h1 ref={heading} tabIndex={-1} className="focus-anchor">{title}</h1>
      {subtitle !== undefined && <p className="box-setup-description">{subtitle}</p>}
      {children !== undefined && <div className="box-setup-header-extra">{children}</div>}
    </header>
  );
}

function BoxSetupIntro() {
  return (
    <BoxStepHeader
      title="Set up Strands Box"
      subtitle="Pi Central sets up a Box profile from your existing Pi settings. The profile tells Box which files, tools, and services a session can access.">
      <BoxProfileGuideLink />
    </BoxStepHeader>
  );
}

export function BoxSetupComplete({ connected, onStartFirstSession, onOpenDashboard, picker }: {
  connected: boolean;
} & BoxSetupActions) {
  const [choosing, setChoosing] = useState(false);
  return (<>
    <BoxStepHeader title="Box is ready"
      subtitle="Start a session and send a message to check your model can reply." />
    <section className="box-setup-next">
      <div className="box-setup-actions">
        <button type="button" className="btn box-setup-start" disabled={!connected} onClick={() => onStartFirstSession()}>Start a scratch session</button>
        <button type="button" className="btn btn-quiet" disabled={!connected} aria-haspopup="dialog" onClick={() => setChoosing(true)}>Open a project folder…</button>
        <button type="button" className="btn btn-quiet" onClick={onOpenDashboard}>Go to dashboard</button>
      </div>
    </section>
    {choosing && <OpenDirectorySheet purpose="session" installationRoot={undefined} home={picker?.home}
      onClose={() => setChoosing(false)}
      onOpen={(directory) => { setChoosing(false); onStartFirstSession(directory); }} />}
  </>);
}

/**
 * The wait while Box checks the chosen profile, which is the only thing between a choice and a session.
 *
 * Measured: there is no other path from a chosen profile to a running session, so a confirmation button here
 * asked the reader to approve a step that had no alternative.
 */
export function BoxSetupChecking({ name, onCancel, showSpinner = true }: {
  name: string; onCancel?: (() => void) | undefined; showSpinner?: boolean;
}) {
  return (
    <BoxStepHeader title={<>Checking <span className="mono">{name}</span>…</>}
      lead={showSpinner && <span className="box-setup-spinner" aria-hidden="true" />}
      subtitle={<span role="status">Box is validating your profile. This takes a moment.</span>}>
      {/*
        A wait with no exit is a trap: a reader who chose the wrong profile, or changed their mind, had to sit
        through the check because this screen offered only the spinner. Cancelling is safe by construction —
        the check writes nothing, and a profile also needs the operator's confirmation before anything is.
      */}
      {onCancel !== undefined && (
        <button type="button" className="btn btn-quiet box-setup-cancel" onClick={onCancel}>Cancel</button>
      )}
    </BoxStepHeader>
  );
}

/** A refusal is a dead end that only the reader can repair, so it says what to fix and where. */
export function BoxSetupRefused({ name, path, message, onBack }: {
  name: string;
  path: string;
  message: string;
  onBack: (() => void) | undefined;
}) {
  return (
    <BoxStepHeader title={<>Box refused <span className="mono">{name}</span></>} subtitle={message}>
      <code className="box-selection-path">{path}</code>
      {/*
        The remedy needs a place to go back to. A REFUSAL reached from the choice screen has one; a saved profile
        checked from Settings does not — there is nothing to choose there, the file is the installation's — so that
        case names the folder instead of offering a button that would do nothing.
      */}
      {onBack === undefined ? (
        <p className="box-setup-note">Edit that file, then check the profile again.</p>
      ) : (
        <button type="button" className="btn btn-quiet" onClick={onBack}>Choose another profile</button>
      )}
    </BoxStepHeader>
  );
}

type SetupSelection = { kind: "starter" | "existing"; initial: boolean; onBack: () => void };

export function BoxSetupPage({ facts, connection, selection, initialPreview, onStartFirstSession, onOpenDashboard, picker }: {
  facts: BoxProfileFacts;
  connection: BoxSetupConnection;
  selection?: SetupSelection | undefined;
  initialPreview?: BoxPreviewReply | undefined;
} & BoxSetupActions) {
  return (
    <main className="box-setup-page">
      <div className="box-setup-flow">
        <BoxProfilePanel facts={facts} connection={connection} initialPreview={initialPreview}
          guide={{ selection, onStartFirstSession, onOpenDashboard, picker }} />
      </div>
    </main>
  );
}

type ProfileRequest = { id: string; operation: BoxProfileOperation };

export function BoxProfilePanel({ facts, connection, guide, initialPreview, allowMissingCreation = true, action }: {
  facts: BoxProfileFacts;
  connection: BoxSetupConnection;
  initialPreview?: BoxPreviewReply | undefined;
  guide?: BoxSetupActions & { selection?: SetupSelection | undefined };
  allowMissingCreation?: boolean;
  /**
   * A control that acts on the profile, rendered in its heading row.
   *
   * A slot rather than a sibling section, because "Use a different Box profile" is about the profile below it: as its
   * own section the button floated above a heading with nothing saying what it changed, which is the shape a reader
   * reads as window chrome.
   */
  action?: ReactNode;
}) {
  const id = useId();
  const sequence = useRef(0);
  const [cwd, setCwd] = useState(guide === undefined ? "" : (connection.project ?? ""));
  const [request, setRequest] = useState<ProfileRequest | undefined>(() => initialPreview === undefined ? undefined
    : { id: initialPreview.requestId, operation: { action: "preview" } });
  const [answer, setAnswer] = useState<Pick<BoxProfileReply, "requestId" | "outcome"> | undefined>(initialPreview);
  const [lastPreview, setLastPreview] = useState(initialPreview?.outcome);
  const [draft, setDraft] = useState<string[]>();
  const folderInput = useRef<HTMLInputElement>(null);
  const reply = connection.reply?.requestId === request?.id ? connection.reply : undefined;
  const outcome = reply?.outcome ?? (answer?.requestId === request?.id ? answer?.outcome : undefined);
  const pending = request !== undefined && outcome === undefined;
  const canAsk = connection.connected && !pending;
  const current = facts.state !== "unavailable" && (facts.state !== "missing" || allowMissingCreation);
  const readyToContinue = guide !== undefined && guide.selection === undefined && facts.state === "present" &&
    outcome?.status === "validated" && outcome.validation.status === "accepted";
  const failure = outcome?.status === "validated" && outcome.validation.status === "refused";
  const sentProviders = request?.operation.action === "preview" ? request.operation.providers : undefined;
  const currentPreview = outcome?.status === "preview" && (draft === undefined || draft === sentProviders) ? outcome : undefined;
  const shownPreview = outcome?.status === "validated" ? undefined : (currentPreview ?? lastPreview);
  const saving = pending && request.operation.action === "create";
  const selection = guide?.selection;
  const checking = selection?.kind === "existing" && outcome === undefined && facts.state !== "unavailable";
  const slowCheck = useSlowBoxRequest(checking && pending);

  // No overlapping requests: the server replaces the previous ticket with each preview.
  const inFlight = useRef(false);
  function ask(operation: BoxProfileOperation): boolean {
    if (!connection.connected || inFlight.current) return false;
    const requestId = `${id}-${++sequence.current}`;
    inFlight.current = true;
    if (!connection.send({ kind: "boxProfile", requestId, operation })) {
      inFlight.current = false;
      return false;
    }
    setRequest({ id: requestId, operation });
    return true;
  }
  useEffect(() => {
    if (!connection.connected) {
      inFlight.current = false;
      setRequest(undefined);
      // Tickets belong to the connection. Keep the review, but get a fresh ticket on reconnect.
      if (lastPreview !== undefined) setDraft((names) => names ?? lastPreview.preview.providers.map(({ name }) => name));
    } else if (reply !== undefined) {
      inFlight.current = false;
      setAnswer(reply);
      if (currentPreview !== undefined) setLastPreview(currentPreview);
      if (sentProviders !== undefined) setDraft((names) => names === sentProviders ? undefined : names);
    }
  }, [connection.connected, currentPreview, lastPreview, reply, sentProviders]);

  const asked = useRef(initialPreview !== undefined);
  useEffect(() => {
    if (selection === undefined || asked.current || facts.state === "unavailable") return;
    asked.current = ask(facts.state === "missing" ? { action: "preview" } : { action: "validate" });
  });
  // Apply every click locally; send only the latest draft once the previous reply has landed.
  useEffect(() => {
    if (draft === undefined || !canAsk || shownPreview === undefined) return;
    if (sentProviders === draft) return;
    ask({ action: "preview", providers: draft });
  });

  if (readyToContinue) {
    return <BoxSetupComplete picker={guide.picker} connected={connection.connected}
      onStartFirstSession={guide.onStartFirstSession} onOpenDashboard={guide.onOpenDashboard} />;
  }
  if (guide !== undefined && guide.selection !== undefined && failure) {
    return <BoxSetupRefused name={facts.name} path={facts.path} message={outcome.validation.message}
      onBack={guide.selection.onBack} />;
  }

  const profileDetails = (
    <dl className="box-profile-summary">
      <div><dt>Profile name</dt><dd><strong>{facts.name}</strong></dd></div>
      <div><dt>Profile file</dt><dd><code>{facts.path}</code><CopyButton text={facts.path} label="profile path" /></dd></div>
    </dl>
  );

  if (checking && selection !== undefined) {
    return <BoxSetupChecking name={facts.name} onCancel={selection.onBack} showSpinner={slowCheck} />;
  }

  return (<>
    {guide !== undefined && selection === undefined && <BoxSetupIntro />}
    {guide !== undefined && !connection.connected && <p role="status">Waiting for the Pi Central server to reconnect…</p>}
    <section className="box-profile-settings" aria-busy={saving || undefined}>
      {guide === undefined && (
        <>
          <div className="reading-head">
            <h4>Configured Box profile</h4>
            {action}
          </div>
          {profileDetails}
        </>
      )}
      {facts.state === "present" ? (
        guide === undefined && <p className="settings-note">This file belongs to you. Pi Central checks it with Box and never edits it.</p>
      ) : facts.state === "missing" ? (
        guide === undefined && <p className="settings-note">{allowMissingCreation
          ? "No profile at this path. Preview a starting profile from your Pi configuration."
          : "The saved profile file is missing. Restore it, or use a different Box profile in Settings."}</p>
      ) : (
        <p role="alert">Could not check the profile. {facts.message}</p>
      )}
      {guide === undefined && facts.state === "present" && facts.canReveal && (
        <button type="button" className="btn btn-quiet" disabled={!canAsk} onClick={() => ask({ action: "reveal" })}>
          Show profile in Finder
        </button>
      )}
      {current && shownPreview === undefined && !failure && guide === undefined && (
        <form className="box-profile-form box-profile-check" onSubmit={(event) => {
          event.preventDefault();
          if (canAsk && cwd.trim() !== "") ask({ action: facts.state === "missing" ? "preview" : "validate", cwd });
        }}>
          <h4>Check this profile in a folder</h4>
          <p id={`${id}-check-help`}>Box checks whether the configured profile can be used in this folder. Checking doesn’t change the profile or start a session.</p>
          <label htmlFor={`${id}-project`}>Project folder to check</label>
          <input ref={folderInput} id={`${id}-project`} className="mono" value={cwd} placeholder="~/projects/my-project"
            aria-describedby={`${id}-check-help`}
            disabled={pending} required onChange={(event) => { setCwd(event.target.value); setRequest(undefined); }} />
          {connection.project !== undefined && (
            <button type="button" className="btn btn-quiet" disabled={pending || cwd === connection.project}
              onClick={() => {
                setCwd(connection.project ?? "");
                setRequest(undefined);
                folderInput.current?.focus();
              }}>
              Use current session’s folder
            </button>
          )}
          <button type="submit" className="btn" disabled={!canAsk || cwd.trim() === ""}>
            {facts.state === "missing" ? "Preview profile" : "Check profile with Box"}
          </button>
        </form>
      )}
      {pending && guide === undefined && shownPreview === undefined && <p role="status">Waiting for Pi Central…</p>}
      {outcome?.status === "validated" && (
        <div className="box-profile-result" role="status">
          {outcome.created && <p>Pi Central saved the profile. It won’t overwrite it.</p>}
          <strong>{outcome.validation.status === "accepted" ? "Accepted by Box" : "Refused by Box"}</strong>
          {guide === undefined && (
            <dl className="box-profile-summary">
              <div><dt>Profile checked</dt><dd>{facts.name}</dd></div>
              <div><dt>Folder checked</dt><dd className="mono">{outcome.cwd}</dd></div>
            </dl>
          )}
          <p>{outcome.validation.message}</p>
          {guide !== undefined && outcome.validation.status === "refused" && (
            <div className="box-profile-repair">
              <p>Edit this file, then check the profile with Box again.</p>
              <code>{facts.path}</code>
              <CopyButton text={facts.path} label="profile path" />
            </div>
          )}
        </div>
      )}
      {shownPreview !== undefined && (
        <BoxProfileReview preview={shownPreview.preview} guide={guide !== undefined}
          draft={draft} saving={saving} canSave={canAsk && draft === undefined && currentPreview !== undefined}
          onCreate={() => ask({ action: "create", ticket: shownPreview.ticket })}
          {...(selection === undefined ? {} : { onCancel: selection.onBack })}
          onProviderChange={(name, checked) => {
            setDraft((names) => {
              const selected = new Set(names ?? shownPreview.preview.providers.map((provider) => provider.name));
              if (checked) selected.add(name);
              else selected.delete(name);
              return [...selected];
            });
          }} />
      )}
      {outcome?.status === "error" && <>
        <p className="box-profile-result" role="alert">{outcome.message}</p>
        {shownPreview !== undefined ? (
          <button type="button" className="btn btn-quiet" disabled={!canAsk} onClick={() => ask({
            action: "preview", providers: shownPreview.preview.providers.map(({ name }) => name),
          })}>Refresh preview</button>
        ) : selection !== undefined && (
          <button type="button" className="btn btn-quiet" onClick={selection.onBack}>Choose another profile</button>
        )}
      </>}
    </section>
  </>);
}
