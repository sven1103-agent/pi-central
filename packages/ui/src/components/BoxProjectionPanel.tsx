import type { BoxProjectionFacts } from "@pi-central/protocol";
import { ageOf } from "../age.ts";

/**
 * What the provider projection is doing, said plainly.
 *
 * ## Why this is on screen at all
 *
 * The projection is the one place Pi Central writes derived data the operator never asked for: two files
 * under its own state root, refreshed from `~/.pi/agent` before each launch so a new provider reaches a
 * boxed session without anyone regenerating a profile. That is convenient and, if silent, indistinguishable
 * from magic — and the frustration it prevents ("my box has the wrong models") is replaced by a different
 * one ("why does my box have models I never added") the moment it is invisible.
 *
 * So the report is a fact, not a warning: when it last ran, how many providers the box can see, and the two
 * things Pi Central deliberately does NOT fix — a provider with no route in the operator's profile, and a
 * route whose credential is missing right now. Both name the remedy without taking it, because a route is
 * governance (ADR-0021).
 */
export function BoxProjectionPanel({ facts }: { facts: BoxProjectionFacts }) {
  const problems = facts.unrouted.length > 0 || facts.missingCredentials.length > 0 || facts.problem !== undefined;
  return (
    <section>
      <h4>Provider projection</h4>
      <p className="settings-note">
        Pi Central writes the provider and credential files the profile points at, and refreshes them from
        your Pi settings before each session. Your profile is never edited.
      </p>
      <dl className="kv">
        <div><dt>Last refreshed</dt><dd>{describeWhen(facts.refreshedAt)}</dd></div>
        <div><dt>Providers in the box</dt><dd>{facts.providerCount}</dd></div>
        <div><dt>Changed</dt><dd>{facts.changed ? "yes, at that refresh" : "no, already current"}</dd></div>
      </dl>
      {facts.routesUnknown && (
        <p role="status" className="box-projection-note">
          Pi Central could not read your profile, so it cannot say which providers have a route.
        </p>
      )}
      {facts.problem !== undefined && <p role="alert" className="box-projection-note">{facts.problem}</p>}
      {facts.unrouted.length > 0 && (
        <p role="status" className="box-projection-note">
          No route in your profile for {list(facts.unrouted)}. Your Pi settings declare {facts.unrouted.length === 1 ? "it" : "them"},
          so a boxed session can see the models but cannot reach the provider until you add an <code>egress</code> entry.
        </p>
      )}
      {facts.missingCredentials.length > 0 && (
        <p role="status" className="box-projection-note">
          No credential in this server’s environment for {list(facts.missingCredentials)}. A route needs its variable set
          where Pi Central was started, not in another shell.
        </p>
      )}
      {!problems && facts.providerCount > 0 && (
        <p className="settings-note">Every provider in the box has a route and a credential.</p>
      )}
    </section>
  );
}

/**
 * When the refresh ran, in the same words the file tree uses for an mtime — "now", "4 min", "2 h".
 *
 * An unparseable stamp is reported as unknown rather than as the epoch: a date of 1970 would read as a
 * refresh that never happened, which is a claim the orchestrator did not make.
 */
function describeWhen(iso: string): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "unknown";
  const age = ageOf(at);
  return age === "now" ? "just now" : `${age} ago`;
}

function list(names: readonly string[]): string {
  if (names.length === 1) return names[0] ?? "";
  return names.slice(0, -1).join(", ") + " and " + names[names.length - 1];
}
