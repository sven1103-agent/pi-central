import { useCallback, useEffect, useId, useRef, useState, type ComponentProps } from "react";
import type { BoxProfileFacts, SandboxSelectionFacts } from "@pi-central/protocol";
import { OpenDirectorySheet } from "./OpenDirectorySheet.tsx";
import { BoxProfileGuideLink, BoxSetupPage, type BoxPreviewReply, type BoxSetupConnection } from "./BoxProfilePanel.tsx";
import { useSlowBoxRequest } from "./useSlowBoxRequest.ts";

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
  const selected = existing.find((entry) => entry.name === profile) ?? (existing.length === 1 ? existing[0] : undefined);
  const error = connection.reply?.requestId === id && connection.reply.outcome.status === "error" ? connection.reply.outcome.message : undefined;
  return (
    <main className="box-setup-page box-choice-page">
      <div className="box-setup-flow" inert={finderOpen}>
        <header className="box-setup-intro">
          <p className="box-setup-product">Pi Central</p>
          <h1 ref={heading} tabIndex={-1} className="focus-anchor">
            {facts.restartRequired ? "Box profile saved" : "Choose how to set up Box"}
          </h1>
          {facts.restartRequired && facts.saved?.kind === "box" ? (
            <p className="box-setup-description">Stop and relaunch Pi Central to use <strong>{facts.saved.profile}</strong>, then reload this page. Running sessions keep their current sandbox. You don’t need to set an environment variable.</p>
          ) : (
            <p className="box-setup-description">Box limits what your sessions can access. Pi Central can prepare a profile from your Pi settings or use one that you already trust.</p>
          )}
          {!facts.restartRequired && <BoxProfileGuideLink />}
        </header>
        {!facts.restartRequired && box !== undefined && (
          <>
            {/*
              Offered whenever Pi Central may create one — not only when the default name happens to be free.
              
              The old gate was `starter.state === "missing"`, so a reader who already had a `pi-central` profile was
              shown only "use the profile you already have": the one answer they had come to replace. It is written
              under a free name instead, which is why the name is stated here rather than left to the review.
            */}
            {box.starterName !== undefined && (
              <section className="box-selection-option">
                <h2>New to Box?</h2>
                <p>
                  Pi Central prepares a profile from your Pi settings, saved as{" "}
                  <strong className="mono">{box.starterName}</strong>
                  {box.starterName === box.starter.name ? "" : ", beside the profile you already have — it is never replaced"}
                  . You review it before anything is written.
                </p>
                <button className="btn box-setup-start" type="button" disabled={!connection.connected}
                  aria-disabled={preparing && !slowPreparation ? true : undefined}
                  onClick={() => {
                    if (preparing) {
                      if (slowPreparation) setStarterRequest(undefined);
                      return;
                    }
                    const requestId = `${id}-starter-${++sequence.current}`;
                    if (connection.send({ kind: "boxProfile", requestId, operation: {
                      action: "previewSelection", ...(starterName === undefined ? {} : { name: starterName }),
                    } })) {
                      setStarterRequest(requestId);
                    }
                  }}>{slowPreparation ? "Cancel preparation" : "Set up Box for me"}</button>
                {slowPreparation && <p role="status">Preparing your Box profile for review…</p>}
                {starterReply?.outcome.status === "error" && <p role="alert">{starterReply.outcome.message}</p>}
              </section>
            )}
            <section className="box-selection-option">
              <h2>Use an existing Box profile</h2>
              <p>Use a Box profile that already runs Pi. Pi Central won’t copy or edit it.</p>
              <button className="btn" type="button" aria-haspopup="dialog" disabled={!connection.connected || (locateRequest !== undefined && located === undefined)}
                onClick={() => { setStarterRequest(undefined); setFinderOpen(true); }}>Browse for profile…</button>
              {locateRequest !== undefined && located === undefined && <p role="status">Looking for the profile…</p>}
              {located?.status === "error" && <p role="alert">{located.message}</p>}
              {existing.length === 0 ? (box.message === undefined ? null
                : <p role="alert">Pi Central could not read the profiles in this Box home. {box.message}</p>) : (
                <form onSubmit={(event) => {
                  event.preventDefault();
                  if (selected !== undefined && connection.connected) {
                    setStarterRequest(undefined);
                    setSelection({ kind: "existing", name: selected.name });
                  }
                }}>
                  <label htmlFor={`${id}-profile`}>Or choose a profile from this Box home</label>
                  <select id={`${id}-profile`} value={selected?.name ?? ""} onChange={(event) => setProfile(event.target.value)}>
                    <option value="">Choose a profile</option>
                    {existing.map((entry) => <option key={entry.name} value={entry.name}>{entry.name}</option>)}
                  </select>
                  <button className="btn" type="submit" disabled={!connection.connected || selected === undefined}>Use existing profile</button>
                </form>
              )}
            </section>
          </>
        )}
        {error !== undefined && <p role="alert">{error}</p>}
        {/*
          The exits, in their own band under a rule.

          They used to sit INSIDE the "use an existing profile" section, so two controls that leave this flow read as
          part of the option above them. And a first run offered "Skip for now", which is the one thing it must not
          offer: the sandbox has not been chosen, so every session started afterwards runs against a decision nobody
          made. There are exactly two ways out of a first run, and both are decisions —
          "Set up Box for me" or "Use an existing Box profile" — plus "Keep using Safehouse" where this machine has a
          Safehouse to keep.
        */}
        {!facts.restartRequired && (
          <footer className="box-selection-exits">
            {/*
              The escape hatch, offered whenever Safehouse exists on this machine — including when the saved
              choice is ALREADY Box. It used to be gated on `facts.required`, so a reader whose Box setup had
              started refusing launches could not see the one control that gets them working again. The moment
              you need a way back is the moment the way back must still be on screen.
            */}
            {facts.canKeepSafehouse && (
              <button className="btn btn-quiet" type="button" disabled={!connection.connected || facts.restartRequired}
                onClick={() => {
                  setStarterRequest(undefined);
                  connection.send({ kind: "boxProfile", requestId: id, operation: { action: "keepSafehouse" } });
                }}>
                Use Safehouse instead
              </button>
            )}
            {/*
              Ending the choice needs somewhere to end it TO. A configured installation has a dashboard behind
              this screen; a first run does not, which is why its exits are decisions.
            */}
            {!facts.required && (
              <button className="btn btn-quiet" type="button" onClick={onExit}>Back to dashboard</button>
            )}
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
        onClose={closeFinder} onOpen={(path) => {
          const requestId = `${id}-locate-${++sequence.current}`;
          if (connection.send({ kind: "boxProfile", requestId, operation: { action: "locateProfile", path } })) setLocateRequest(requestId);
          closeFinder();
        }} />}
    </main>
  );
}
