import { useCallback, useEffect, useId, useRef, useState, type ComponentProps } from "react";
import type { BoxProfileFacts, SandboxSelectionFacts } from "@pi-central/protocol";
import { OpenDirectorySheet } from "./OpenDirectorySheet.tsx";
import { BoxProfileGuideLink, BoxSetupPage, type BoxSetupConnection } from "./BoxProfilePanel.tsx";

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
  const [selection, setSelection] = useState<{ kind: "starter" } | { kind: "existing"; name: string } | { kind: "located"; profile: BoxProfileFacts }>();
  const [profile, setProfile] = useState("");
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [finderOpen, setFinderOpen] = useState(false);
  const [locateRequest, setLocateRequest] = useState<string>();
  const sequence = useRef(0);
  const closeFinder = useCallback(() => setFinderOpen(false), []);
  const box = facts.box;
  const target = selection?.kind === "starter" ? box?.starter : selection?.kind === "located" ? selection.profile
    : box?.profiles.find((entry) => entry.name === selection?.name);
  const located = connection.reply?.requestId === locateRequest ? connection.reply?.outcome : undefined;
  useEffect(() => { heading.current?.focus(); }, [target === undefined, facts.restartRequired]);
  /*
   * Every flow needs an exit that is not the mouse, and this one is reached by a KEYBOARD reader who may have
   * arrived by mistake. Escape is bound at the window because there is no dialog to own it here; when the file
   * picker is open it binds its own handler and closes itself first, so this one must stand aside for that.
   *
   * A required first-run flow leaves via the same exit and simply shows the dashboard — which is what "I changed
   * my mind" has to mean when there is nothing to go back to. Nothing is written by leaving.
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || finderOpen) return;
      event.preventDefault();
      if (selection !== undefined) setSelection(undefined);
      else onExit();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [finderOpen, selection, onExit]);

  useEffect(() => {
    if (!connection.connected) setLocateRequest(undefined);
    else if (located?.status === "located") {
      setSelection({ kind: "located", profile: located.profile });
      setLocateRequest(undefined);
    }
  }, [connection.connected, located]);

  if (target !== undefined && selection !== undefined && !facts.restartRequired) {
    return <BoxSetupPage key={target.name} facts={target} picker={finder}
      selection={{ kind: selection.kind === "starter" ? "starter" : "existing", initial: facts.required,
        onBack: () => setSelection(undefined) }}
      onStartFirstSession={() => onExit()} onOpenDashboard={onExit}
      connection={{ connected: connection.connected, reply: connection.reply, send: (control) => {
        if (control.kind !== "boxProfile") return false;
        const op = control.operation;
        if (op.action === "preview" && selection.kind === "starter") {
          return connection.send({ ...control, operation: { action: "previewSelection" } });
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
          <h1 ref={heading} tabIndex={-1} className="focus-anchor">{facts.restartRequired ? "Box profile saved" : "Choose how to set up Box"}</h1>
          {facts.restartRequired && facts.saved?.kind === "box" ? (
            <p className="box-setup-description">Stop and relaunch Pi Central to use <strong>{facts.saved.profile}</strong>, then reload this page. Running sessions keep their current sandbox. You don’t need to set an environment variable.</p>
          ) : (
            <p className="box-setup-description">Box limits what your sessions can access. Pi Central can prepare a profile from your Pi settings or use one that you already trust.</p>
          )}
          {!facts.restartRequired && <BoxProfileGuideLink />}
        </header>
        {!facts.restartRequired && box !== undefined && (
          <>
            {box.canCreateStarter && box.starter.state === "missing" && (
              <section className="box-selection-option">
                <h2>New to Box?</h2>
                <p>Pi Central prepares a profile from your Pi settings. You review it before anything is written.</p>
                <button className="btn box-setup-start" type="button" disabled={!connection.connected} onClick={() => setSelection({ kind: "starter" })}>Set up Box for me</button>
              </section>
            )}
            <section className="box-selection-option">
              <h2>Use an existing Box profile</h2>
              <p>Use a Box profile that already runs Pi. Pi Central won’t copy or edit it.</p>
              <button className="btn" type="button" aria-haspopup="dialog" disabled={!connection.connected || (locateRequest !== undefined && located === undefined)}
                onClick={() => setFinderOpen(true)}>Browse for profile…</button>
              {locateRequest !== undefined && located === undefined && <p role="status">Looking for the profile…</p>}
              {located?.status === "error" && <p role="alert">{located.message}</p>}
              {existing.length === 0 ? (box.message === undefined ? null
                : <p role="alert">Pi Central could not read the profiles in this Box home. {box.message}</p>) : (
                <form onSubmit={(event) => {
                  event.preventDefault();
                  if (selected !== undefined && connection.connected) setSelection({ kind: "existing", name: selected.name });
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
        {!facts.restartRequired && facts.required && facts.canKeepSafehouse && (
          <button className="btn btn-quiet box-selection-back" type="button" disabled={!connection.connected}
            onClick={() => connection.send({ kind: "boxProfile", requestId: id, operation: { action: "keepSafehouse" } })}>Keep using Safehouse</button>
        )}
        {error !== undefined && <p role="alert">{error}</p>}
        {/*
          Always present, and worded for what it does. On a first run there is no dashboard to go back to, so
          "Skip for now" is the truthful label: the choice is remembered as not-made and the app opens with the
          sessions it has. A reader who redecides must not be stuck on a setup screen with no way out.
        */}
        <button className="btn btn-quiet box-selection-skip" type="button" onClick={onExit}>
          {facts.required ? "Skip for now" : "Back to dashboard"}
        </button>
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
