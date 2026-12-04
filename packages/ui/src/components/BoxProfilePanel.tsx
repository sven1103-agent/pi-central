import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { BoxProfileFacts, BoxProfileOperation, BoxProfilePreview, Control, Event } from "@pi-central/protocol";
import { CopyButton } from "./CopyButton.tsx";
import { OpenDirectorySheet } from "./OpenDirectorySheet.tsx";

export type BoxProfileReply = Extract<Event, { kind: "boxProfile" }>;
export interface BoxSetupConnection {
  connected: boolean;
  project?: string;
  reply?: BoxProfileReply | undefined;
  send: (control: Control) => boolean | undefined;
}

const BOX_PROFILE_GUIDE = "https://github.com/strands-agents/box/blob/main/docs/cli/profiles.md";

export function BoxProfileReview({ preview, onCreate, onCancel, onProviders, guide = false }: {
  preview: BoxProfilePreview;
  onCreate: () => void;
  /** The chosen provider names, in the order shown. Absent when the screen cannot change the selection. */
  onProviders?: ((names: string[]) => void) | undefined;
  /** Leaving the review before anything is written. Safe by definition: a preview writes nothing. */
  onCancel?: (() => void) | undefined;
  guide?: boolean;
}) {
  const Title = guide ? "h2" : "h4";
  const Subtitle = guide ? "h3" : "h5";
  const hasActiveProvider = preview.providers.some((provider) => provider.route === "active");
  return (
    <div className={guide ? "box-profile-review is-step" : "box-profile-review"}>
      {guide ? (
        <BoxStepHeader title="Review the suggested setup"
          subtitle="Pi Central prepared this from your Pi settings. Nothing has been written yet." />
      ) : (
        <>
          <Title>Review the suggested setup</Title>
          <p>Pi Central prepared this from your Pi settings. Nothing has been written yet.</p>
        </>
      )}
      <dl className="box-profile-summary">
        <div><dt>Starting model</dt><dd>{preview.model ?? (hasActiveProvider ? "Pi will choose" : "None")}</dd></div>
      </dl>
      <Subtitle>Model providers</Subtitle>
      {/*
        A CHECKLIST, not a status report.

        Reported from use, with a screenshot: "we also have openrouter and litellm as providers in the global Pi
        config. Why is Pi Central not offering a way to select which providers they want included? Don't show users
        what they can't do, give them a way of enabling things."

        The old list was whatever the projection happened to produce, each row labelled Enabled / Needs a credential
        / Not configured — facts about a decision the reader never made and could not change. Two of the host's
        providers were missing from it entirely, so the screen was also incomplete.

        Every provider the host has is now listed and every one can be ticked. A provider whose credential is not in
        this server's environment says so on its own row, with the variable name, because that is the next step and
        it is not something the reader could have guessed.
      */}
      {!hasActiveProvider && (
        <p role="status">No selected provider has a credential in this server’s environment yet. Pi won’t answer prompts until one does.</p>
      )}
      {onProviders === undefined ? (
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
          {(preview.available.length > 0 ? preview.available : preview.providers).map((provider) => {
            const chosen = preview.providers.some((entry) => entry.name === provider.name);
            const blocked = "blocked" in provider ? provider.blocked : undefined;
            return (
              <li key={provider.name}>
                <label className="box-provider-choice">
                  <input
                    type="checkbox"
                    checked={chosen}
                    onChange={(event) => {
                      const names = new Set(preview.providers.map((entry) => entry.name));
                      if (event.target.checked) names.add(provider.name);
                      else names.delete(provider.name);
                      // Keep the host's order so a re-preview renders the same list in the same places.
                      const order = (preview.available.length > 0 ? preview.available : preview.providers).map((entry) => entry.name);
                      onProviders(order.filter((name) => names.has(name)));
                    }}
                  />
                  <span>
                    <strong>{provider.name}</strong>
                    {/*
                      The remedy, on the row it applies to. A provider without its variable can still be selected —
                      the route is then written as a comment the operator uncomments after setting it — so the
                      sentence explains the consequence rather than disabling the checkbox.
                    */}
                    <span className="box-provider-note">
                      {blocked ?? (provider.modelCount > 0 ? `${provider.modelCount} models` : "pi knows this provider")}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      <details>
        <summary>Technical details</summary>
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
        {preview.notes.length > 0 && (
          <>
            <Subtitle>Setup notes</Subtitle>
            <ul>{preview.notes.map((note, index) => <li key={index}>{note}</li>)}</ul>
          </>
        )}
      </details>
      <p>Pi Central will save the profile and ask Box to check it. It won’t replace a profile that already exists.</p>
      <div className="box-setup-actions">
        <button type="button" className="btn btn-primary" onClick={onCreate}>Save this profile</button>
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
  useEffect(() => { heading.current?.focus(); }, []);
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
export function BoxSetupChecking({ name, onCancel }: { name: string; onCancel?: (() => void) | undefined }) {
  return (
    <BoxStepHeader title={<>Checking <span className="mono">{name}</span>…</>}
      lead={<span className="box-setup-spinner" aria-hidden="true" />}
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

export function BoxSetupPage({ facts, connection, selection, onStartFirstSession, onOpenDashboard, picker }: {
  facts: BoxProfileFacts;
  connection: BoxSetupConnection;
  selection?: SetupSelection | undefined;
} & BoxSetupActions) {
  return (
    <main className="box-setup-page">
      <div className="box-setup-flow">
        <BoxProfilePanel facts={facts} connection={connection} guide={{ selection, onStartFirstSession, onOpenDashboard, picker }} />
      </div>
    </main>
  );
}

export function BoxProfilePanel({ facts, connection, guide, allowMissingCreation = true, action }: {
  facts: BoxProfileFacts;
  connection: BoxSetupConnection;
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
  const [request, setRequest] = useState<string>();
  const folderInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!connection.connected) setRequest(undefined);
  }, [connection.connected]);
  /*
   * A chosen profile is checked on arrival, because there is no other way to reach a session.
   *
   * The prefilled request is avoided rather than sent after the first try: `send` reads the request id out of state,
   * which is not yet updated on the first render, so the answer would be filed against an id nothing is waiting for.
   */
  const asked = useRef(false);
  useEffect(() => {
    if (guide === undefined || guide.selection === undefined || asked.current) return;
    if (facts.state === "unavailable" || !connection.connected || request !== undefined) return;
    asked.current = true;
    ask(facts.state === "missing" ? { action: "preview" } : { action: "validate" });
  });
  const outcome = connection.reply?.requestId === request ? connection.reply?.outcome : undefined;
  const pending = request !== undefined && outcome === undefined;
  const canAsk = connection.connected && !pending;
  const current = facts.state !== "unavailable" && (facts.state !== "missing" || allowMissingCreation);
  const readyToContinue = guide !== undefined && guide.selection === undefined && facts.state === "present" &&
    outcome?.status === "validated" && outcome.validation.status === "accepted";
  const failure = outcome?.status === "validated" && outcome.validation.status === "refused";
  const reviewing = facts.state === "missing" && outcome?.status === "preview";

  function ask(operation: BoxProfileOperation): boolean {
    const requestId = `${id}-${++sequence.current}`;
    if (!connection.send({ kind: "boxProfile", requestId, operation })) return false;
    setRequest(requestId);
    return true;
  }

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

  /*
   * A step of the flow shows ONE screen, and the wait replaces the review rather than sitting above it.
   *
   * Measured on a real first run with a real `box`: pressing "Set up Box for me" rendered the spinner, "Checking
   * pi-central…" AND the finished review underneath it — two page titles, two "Pi Central" lines, and a Cancel
   * beside a Save. The cause is that this block only ever added the checking header; the review below renders as
   * soon as the preview answers, and nothing removed the wait when it did.
   *
   * Returning early is the fix rather than an extra condition: while a request is in flight there is exactly one
   * true statement about this step, which is that the reader is waiting for it.
   */
  const step = guide !== undefined && guide.selection !== undefined;
  /*
   * `pending` is derived from state, and the request is started from an effect — so on the first render of a step
   * there is neither an answer nor a request id yet, and neither is it "not waiting". Rendering only on `pending`
   * therefore produced one frame of an empty page (and an empty string under server rendering, which is how this was
   * caught). A chosen step is ALWAYS waiting for Box until it has an answer; `outcome === undefined` is that fact,
   * stated once instead of depending on which render we are in.
   */
  if (step && outcome === undefined) {
    return <BoxSetupChecking name={facts.name} onCancel={() => { setRequest(undefined); guide?.selection?.onBack(); }} />;
  }

  return (<>
    {guide !== undefined && guide.selection === undefined && <BoxSetupIntro />}
    {guide !== undefined && !connection.connected && <p role="status">Waiting for the Pi Central server to reconnect…</p>}
    <section className="box-profile-settings" aria-busy={pending}>
      {guide === undefined && (
        <>
          <div className="reading-head">
            <h4>Configured Box profile</h4>
            {action}
          </div>
          {profileDetails}
          <p>Pi Central uses this profile for every Box session on this server.</p>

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
      {current && !reviewing && !failure && guide === undefined && (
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
      {pending && guide === undefined && <p role="status">Waiting for Pi Central…</p>}
      {outcome?.status === "error" && <p className="box-profile-result" role="alert">{outcome.message}</p>}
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
      {canAsk && reviewing && outcome?.status === "preview" && (
        <BoxProfileReview preview={outcome.preview} guide={guide !== undefined}
          onCreate={() => ask({ action: "create", ticket: outcome.ticket })}
          {...(guide?.selection === undefined ? {} : { onCancel: guide.selection.onBack })}
          onProviders={(names) => { ask({ action: "preview", providers: names }); }} />
      )}
    </section>
  </>);
}
