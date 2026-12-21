import { useCallback, useEffect, useId, useRef, useState, type ComponentProps } from "react";
import type { BoxProfileFacts, SandboxSelectionFacts } from "@pi-central/protocol";
import { OpenDirectorySheet } from "./OpenDirectorySheet.tsx";
import { BoxProfileGuideLink, BoxSetupPage, type BoxPreviewReply, type BoxSetupConnection } from "./BoxProfilePanel.tsx";
import { useSlowBoxRequest } from "./useSlowBoxRequest.ts";
import { Loader } from "./Loader.tsx";

export function BoxProfileSelectionPage({ facts, connection, finder, onExit }: {
  facts: SandboxSelectionFacts;
  connection: BoxSetupConnection;
  /** Only to locate an existing profile; the profile check itself supplies its own folder. */
  finder?: {
    home?: string | undefined;
    places?: ComponentProps<typeof OpenDirectorySheet>["places"] | undefined;
    onListPlaces?: ComponentProps<typeof OpenDirectorySheet>["onListPlaces"];
  } | undefined;
  onExit: () => void;
}) {
  const [selection, setSelection] = useState<{ kind: "starter"; preview: BoxPreviewReply } | { kind: "existing"; name: string } | { kind: "located"; profile: BoxProfileFacts }>();
  const [starterRequest, setStarterRequest] = useState<string>();
  // Which path is selected. Above the review's early return, because a hook below it would change order per render.
  const [chosePath, setPath] = useState<"starter" | "existing" | "safehouse" | undefined>();
  const [profile, setProfile] = useState("");
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [finderOpen, setFinderOpen] = useState(false);
  const [locateRequest, setLocateRequest] = useState<string>();
  const sequence = useRef(0);
  const closeFinder = useCallback(() => setFinderOpen(false), []);
  const box = facts.box;
  /*
   * The starter is the profile at the name Pi Central was configured with, which is NOT necessarily the one it
   * would generate now: a generated profile goes to the first free name, announced on the choice screen.
   */
  const starterName = box?.starterName;
  const target = selection?.kind === "starter" ? box?.starter : selection?.kind === "located" ? selection.profile
    : box?.profiles.find((entry) => entry.name === selection?.name);
  const located = connection.reply?.requestId === locateRequest ? connection.reply?.outcome : undefined;
  const starterReply = connection.reply?.requestId === starterRequest ? connection.reply : undefined;
  const preparing = connection.connected && starterRequest !== undefined && starterReply === undefined;
  const slowPreparation = useSlowBoxRequest(preparing);
  useEffect(() => { heading.current?.focus(); }, [target === undefined, facts.restartRequired]);

  // Keep the choice page until the review can render in full. A read does not need its own page.
  useEffect(() => {
    if (!connection.connected) setStarterRequest(undefined);
    else if (starterReply?.outcome.status === "preview") {
      setSelection({ kind: "starter", preview: { requestId: starterReply.requestId, outcome: starterReply.outcome } });
      setStarterRequest(undefined);
    }
  }, [connection.connected, starterReply]);
  /*
   * Escape steps back one screen, and only LEAVES a flow there is somewhere to leave to.
   *
   * On a required first run it deliberately stops at this screen. It used to dismiss the prompt onto a dashboard
   * whose sandbox had never been chosen — a state the rest of the app has no answer for: the first session would
   * be started against a decision that was never made, and the next launch would ask again. An exit that produces
   * an install nobody can use is not an exit.
   *
   * Bound at the window because no dialog owns it here; when the file picker is open it binds its own handler and
   * closes itself first, so this one stands aside for it.
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || finderOpen) return;
      event.preventDefault();
      if (selection !== undefined) setSelection(undefined);
      else if (preparing) setStarterRequest(undefined);
      else if (!facts.required) onExit();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [finderOpen, selection, onExit, facts.required, preparing]);

  useEffect(() => {
    if (!connection.connected) setLocateRequest(undefined);
    else if (located?.status === "located") {
      setSelection({ kind: "located", profile: located.profile });
      setLocateRequest(undefined);
    }
  }, [connection.connected, located]);

  if (target !== undefined && selection !== undefined && !facts.restartRequired) {
    return <BoxSetupPage key={target.name} facts={target} picker={finder}
      initialPreview={selection.kind === "starter" ? selection.preview : undefined}
      selection={{ kind: selection.kind === "starter" ? "starter" : "existing", initial: facts.required,
        onBack: () => setSelection(undefined) }}
      onStartFirstSession={() => onExit()} onOpenDashboard={onExit}
      connection={{ connected: connection.connected, reply: connection.reply, send: (control) => {
        if (control.kind !== "boxProfile") return false;
        const op = control.operation;
        if (op.action === "preview" && selection.kind === "starter") {
          return connection.send({ ...control, operation: {
            action: "previewSelection",
            ...(starterName === undefined ? {} : { name: starterName }),
            ...(op.providers === undefined ? {} : { providers: op.providers }),
          } });
        }
        if (op.action === "create" && selection.kind === "starter") {
          return connection.send({ ...control, operation: { action: "createSelection", ticket: op.ticket } });
        }
        if (op.action === "validate") {
          return connection.send({ ...control, operation: selection.kind === "located"
            ? { action: "useProfilePath", path: target.path }
            : { action: "useExisting", profile: target.name } });
        }
        return false;
      } }} />;
  }

  const currentName = facts.active.kind === "box" ? facts.active.profile : undefined;
  const existing = box?.profiles.filter((entry) => entry.name !== currentName) ?? [];
  const chosen = existing.find((entry) => entry.name === profile) ?? (existing.length === 1 ? existing[0] : undefined);
  const error = connection.reply?.requestId === id && connection.reply.outcome.status === "error" ? connection.reply.outcome.message : undefined;
  /*
   * ONE RADIO GROUP, and the controls for the chosen path underneath it.
   *
   * The screen used to be a document: "New to Box?" was heading-plus-paragraph-plus-primary, "Use an existing Box
   * profile" was heading-plus-paragraph-plus-a-select-and-a-submit, and Safehouse was a bare button with no statement
   * of what it was or that it is what runs today. Three options in three shapes cannot be read as a choice — and the
   * two ways forward looked like different KINDS of thing, so the primary sat above a path that looked secondary.
   *
   * Radios rather than a menu of three buttons, decided with the layout review:
   *   - all three stay on screen and comparable after the reveal, so changing your mind costs nothing;
   *   - each label carries its one-line reason and the evidence that informs the choice ("2 in this Box home",
   *     "installed"), which a menu cannot without becoming the same list;
   *   - they are the correct control for mutually exclusive backends and are one keyboard group;
   *   - selection IS the reveal, so only confirming costs a click.
   *
   * The cost is one extra press on the commonest path, and it buys the thing the old screen lacked: the reader can
   * see what they are choosing between.
   */
  const paths = [
    ...(box?.starterName === undefined ? [] : [{
      id: "starter" as const,
      label: <>Set up Box for me</>,
      reason: "Builds a profile from your Pi settings. You review it before anything is written.",
    }]),
    ...(box === undefined ? [] : [{
      id: "existing" as const,
      label: <>Use an existing Box profile</>,
      reason: "Links a profile you already run. Pi Central never copies or edits it.",
      meta: existing.length === 0 ? undefined : `${existing.length} in this Box home`,
    }]),
    ...(facts.canKeepSafehouse ? [{
      id: "safehouse" as const,
      label: <>Use Safehouse instead</>,
      reason: "Keeps the backend your sessions run on today. Nothing changes on disk.",
      meta: facts.active.kind === "safehouse" ? "in use" : undefined,
    }] : []),
  ];
  type PathId = typeof paths[number]["id"];
  const chosenPath = chosePath ?? paths[0]?.id;
  /*
   * The label states what the press will do, and states the one thing that would stop it.
   *
   * "Use existing profile" on a disabled button was a dead end with no reason on it: with two profiles in the Box home
   * nothing is chosen yet, so the control waited for a selection the reader had to infer. The button now says which
   * profile it will use, or says what is missing.
   */
  const actionLabel = chosenPath === "existing"
    ? (chosen === undefined ? "Choose a profile above" : `Use ${chosen.name}`)
    : chosenPath === "safehouse" ? "Use Safehouse instead" : "Set up Box for me";
  const act = () => {
    if (!connection.connected || chosenPath === undefined) return;
    if (chosenPath === "safehouse") {
      setStarterRequest(undefined);
      connection.send({ kind: "boxProfile", requestId: id, operation: { action: "keepSafehouse" } });
      return;
    }
    if (chosenPath === "existing") {
      if (chosen !== undefined) {
        setStarterRequest(undefined);
        setSelection({ kind: "existing", name: chosen.name });
      }
      return;
    }
    if (preparing) {
      if (slowPreparation) setStarterRequest(undefined);
      return;
    }
    const requestId = `${id}-starter-${++sequence.current}`;
    if (connection.send({ kind: "boxProfile", requestId, operation: {
      action: "previewSelection", ...(starterName === undefined ? {} : { name: starterName }),
    } })) setStarterRequest(requestId);
  };
  return (
    <main className="box-setup-page box-choice-page">
      <div className="box-setup-flow" inert={finderOpen}>
        <header className="box-setup-intro">
          <p className="box-setup-product">Pi Central</p>
          <h1 ref={heading} tabIndex={-1} className="focus-anchor">
            {facts.restartRequired ? "Box profile saved" : "How should Pi Central sandbox your sessions?"}
          </h1>
          {facts.restartRequired && facts.saved?.kind === "box" ? (
            <p className="box-setup-description">Stop and relaunch Pi Central to use <strong>{facts.saved.profile}</strong>, then reload this page. Running sessions keep their current sandbox. You don’t need to set an environment variable.</p>
          ) : (
            <p className="box-setup-description">Box limits what a session can reach on your machine.</p>
          )}
        </header>
        {!facts.restartRequired && paths.length > 0 && (
          <fieldset className="box-paths">
            <legend className="visually-hidden">How should Pi Central sandbox your sessions?</legend>
            {paths.map((entry) => (
              <div key={entry.id} className={entry.id === chosenPath ? "box-path is-chosen" : "box-path"}>
                <label className="box-path-label">
                  <input type="radio" name={`${id}-path`} checked={entry.id === chosenPath}
                    onChange={() => { setPath(entry.id); setStarterRequest(undefined); }} />
                  <span>
                    <strong>{entry.label}</strong>
                    {entry.meta !== undefined && <span className="box-path-meta">{entry.meta}</span>}
                    <span className="box-path-reason">{entry.reason}</span>
                  </span>
                </label>
                {/*
                  The chosen path's own controls, inside its option. Revealed rather than shown for all three: the
                  review asked for one primary action, and the folder picker under an option nobody chose is the
                  shape this screen had. Nothing here is a second primary — the footer holds the one action.
                */}
                {entry.id === chosenPath && entry.id === "existing" && box !== undefined && (
                  <div className="box-path-detail">
                    {existing.length === 0 ? (
                      box.message === undefined ? (
                        <p className="box-setup-note">No profiles are in this Box home yet. Browse for a profile file anywhere on this machine.</p>
                      ) : <p role="alert">Pi Central could not read the profiles in this Box home. {box.message}</p>
                    ) : (
                      /*
                        A SELECT, not a radio per profile.
                        
                        A radio list was tried and reverted: this Box home holds ten profiles, so the group grew the
                        option to a full screen and every row below it moved — the page's height became a function of
                        state the reader did not control. A select is one row whatever the home holds. It is also the
                        right shape for a set that can be long rather than a pair of alternatives, which is why the
                        three PATHS stay radios and the profiles inside one path do not.
                      */
                      <>
                        <label className="box-path-detail-label" htmlFor={`${id}-profile`}>Which profile</label>
                        <select id={`${id}-profile`} value={chosen?.name ?? ""} onChange={(event) => setProfile(event.target.value)}>
                          <option value="">Choose a profile</option>
                          {existing.map((entry) => <option key={entry.name} value={entry.name}>{entry.name}</option>)}
                        </select>
                      </>
                    )}
                    <button className="btn btn-quiet" type="button" aria-haspopup="dialog"
                      disabled={!connection.connected || (locateRequest !== undefined && located === undefined)}
                      onClick={() => { setStarterRequest(undefined); setFinderOpen(true); }}>Browse for a file…</button>
                    {locateRequest !== undefined && located === undefined && <Loader size="inline" text="Looking for the profile…" />}
                    {located?.status === "error" && <p role="alert">{located.message}</p>}
                  </div>
                )}
              </div>
            ))}
          </fieldset>
        )}
        {error !== undefined && <p role="alert">{error}</p>}
        {preparing && <Loader className="box-setup-note" text="Preparing your profile…" />}
        {starterReply?.outcome.status === "error" && <p role="alert">{starterReply.outcome.message}</p>}
        {!facts.restartRequired && (
          <footer className="box-paths-footer">
            {/* The guide is reading material, not a decision, so it sits beside the action rather than above it. */}
            <BoxProfileGuideLink />
            <div className="box-paths-actions">
              {/*
                The one action. Its label names what it will do, and it changes with the selection — "Set up Box for
                me" against a path that was never running is a promise; it is the honest word for this one.
              */}
              <button className="btn box-setup-start" type="button"
                disabled={!connection.connected || chosenPath === undefined ||
                  (chosenPath === "existing" && chosen === undefined)}
                aria-disabled={preparing && !slowPreparation ? true : undefined} onClick={act}>{actionLabel}</button>
              {/*
                Ending the choice needs somewhere to end it TO. A configured installation has a dashboard behind this
                screen; a first run does not, which is why its exits are decisions.
              */}
              {!facts.required && (
                <button className="btn btn-quiet" type="button" onClick={onExit}>Back to dashboard</button>
              )}
            </div>
            {facts.required && !facts.canKeepSafehouse && (
              <p className="box-setup-note" role="status">
                This machine has no Safehouse to fall back on, so Pi Central needs one of these two before it can
                start a session.
              </p>
            )}
          </footer>
        )}
      </div>
      {finderOpen && <OpenDirectorySheet home={finder?.home} installationRoot={undefined} purpose="box-profile"
        recent={[]} places={finder?.places === undefined ? undefined : { ...finder.places, resumeAt: undefined }}
        {...(finder?.onListPlaces === undefined ? {} : { onListPlaces: finder.onListPlaces })}
        onClose={closeFinder} onOpen={(directory) => {
          const requestId = `${id}-locate-${++sequence.current}`;
          if (connection.send({ kind: "boxProfile", requestId, operation: { action: "locateProfile", path: directory } })) setLocateRequest(requestId);
          closeFinder();
        }} />}
    </main>
  );
}
