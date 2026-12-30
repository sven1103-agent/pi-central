/**
 * The session overview sheet: a wider, searchable list of the live roster over the transcript column.
 *
 * The rail keeps the attention triage; this sheet answers "what sessions do I have, where do they work, and which can
 * I stop or delete now?" without cramming destructive controls into a 288px row. The left rail remains visible and
 * usable, so choosing another session or closing the sheet returns to the active conversation.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { formatContext, shortenPath } from "../format.ts";

export interface OverviewRow {
  path: string;
  label: string;
  cwd?: string | undefined;
  scratch: boolean;
  scratchId?: string | undefined;
  /** Raw state for tone/active classification. */
  state: string;
  stateWord: string;
  age?: string | undefined;
  contextPercent?: number | null | undefined;
  /** True when a process exists, so Stop and Stop & delete are legal. */
  hasProcess: boolean;
}

function isActive(row: OverviewRow): boolean {
  return row.state === "awaiting-approval" || row.state === "failed" || row.state === "streaming" || row.state === "starting";
}

function toneOf(state: string): string {
  switch (state) {
    case "awaiting-approval":
      return "needs";
    case "failed":
      return "failed";
    case "streaming":
    case "starting":
      return "running";
    case "idle":
      return "idle";
    default:
      return "stopped";
  }
}

export function SessionOverview({
  rows,
  home,
  onSelect,
  onClose,
  onStop,
  onStopAndDelete,
  onDelete,
}: {
  rows: readonly OverviewRow[];
  home?: string | undefined;
  onSelect: (row: OverviewRow) => void;
  onClose: () => void;
  onStop?: ((row: OverviewRow) => void) | undefined;
  onStopAndDelete?: ((row: OverviewRow) => void) | undefined;
  onDelete?: ((row: OverviewRow) => void) | undefined;
}) {
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (needle.length === 0) return rows;
    return rows.filter((row) => {
      const haystack = [row.label, row.cwd ?? "", row.path, row.scratchId ?? "", row.stateWord].join(" ").toLowerCase();
      return haystack.includes(needle);
    });
  }, [rows, query]);

  const active = visible.filter(isActive);
  const rest = visible.filter((row) => !isActive(row));
  const scratch = rest.filter((row) => row.scratch);
  const projects = new Map<string, OverviewRow[]>();
  for (const row of rest) {
    if (row.scratch) continue;
    const key = row.cwd ?? "Directory unknown";
    const list = projects.get(key) ?? [];
    list.push(row);
    projects.set(key, list);
  }

  const actionFor = (row: OverviewRow) => {
    if (row.hasProcess) {
      return (
        <div className="overview-row-actions">
          {onStop !== undefined && (
            <button
              type="button"
              className="btn btn-quiet overview-action"
              title={`Stop ${row.label}. Its transcript stays on disk.`}
              onClick={() => onStop(row)}
            >
              Stop
            </button>
          )}
          {onStopAndDelete !== undefined && (
            <button
              type="button"
              className="btn btn-danger overview-action"
              title={`Stop and delete ${row.label}: transcript, sidecar and scratch workspace, if any. This cannot be undone.`}
              onClick={() => onStopAndDelete(row)}
            >
              Stop &amp; delete
            </button>
          )}
        </div>
      );
    }
    if (onDelete === undefined) return null;
    return (
      <div className="overview-row-actions">
        <button
          type="button"
          className="btn btn-danger overview-action"
          title={`Delete ${row.label}: transcript, sidecar and scratch workspace, if any. This cannot be undone.`}
          onClick={() => onDelete(row)}
        >
          Delete
        </button>
      </div>
    );
  };

  const renderRow = (row: OverviewRow) => {
    const where = row.scratch
      ? `scratch · ${row.scratchId ?? row.path.split("/").pop() ?? "session"}`
      : row.cwd === undefined
        ? "directory unknown"
        : shortenPath(row.cwd, 54, home);
    return (
      <li key={row.path} className={`overview-row state-${toneOf(row.state)}`}>
        <button type="button" className="overview-row-main" onClick={() => onSelect(row)}>
          <span className="r1">
            <span className="overview-row-label">{row.label}</span>
            {row.scratch && <span className="chip chip-scratch">scratch</span>}
            <span className={`chip chip-${row.state === "awaiting-approval" ? "awaiting-approval" : row.state === "streaming" ? "streaming" : row.state === "starting" ? "starting" : row.state === "failed" ? "failed" : row.state === "idle" ? "idle" : "stopped"}`}>
              {row.stateWord}
            </span>
          </span>
          <span className="overview-row-meta">
            <span className="mono" title={row.cwd}>{where}</span>
            {row.age !== undefined && <span>{row.age}</span>}
            {row.contextPercent !== undefined && row.contextPercent !== null && (
              <span>{formatContext(row.contextPercent)}</span>
            )}
          </span>
        </button>
        {actionFor(row)}
      </li>
    );
  };

  return (
    <section className="overview-sheet" role="dialog" aria-modal="false" aria-labelledby="overview-title">
      <div className="overview-head">
        <h2 id="overview-title">Sessions</h2>
        <input
          ref={searchRef}
          type="search"
          className="overview-search"
          value={query}
          placeholder="Search sessions by title, project, or scratch id"
          aria-label="Search sessions"
          onChange={(event) => setQuery(event.target.value)}
        />
        <button type="button" className="btn btn-quiet overview-close" onClick={onClose}>
          Close
        </button>
      </div>

      <div className="overview-body">
        {rows.length === 0 ? (
          <p className="overview-empty">No sessions in the list yet.</p>
        ) : visible.length === 0 ? (
          <p className="overview-empty">No sessions match “{query}”.</p>
        ) : (
          <>
            {active.length > 0 && (
              <section className="overview-group" aria-label="Active sessions">
                <h3 className="overview-group-title">Active <span className="count">{active.length}</span></h3>
                <ul className="overview-list">{active.map(renderRow)}</ul>
              </section>
            )}
            {[...projects.entries()].map(([cwd, group]) => (
              <section key={cwd} className="overview-group" aria-label={`Project ${cwd}`}>
                <h3 className="overview-group-title" title={cwd}>
                  <span>{cwd === "Directory unknown" ? cwd : shortenPath(cwd, 42, home)}</span>
                  <span className="count">{group.length}</span>
                </h3>
                <ul className="overview-list">{group.map(renderRow)}</ul>
              </section>
            ))}
            {scratch.length > 0 && (
              <section className="overview-group" aria-label="Scratch sessions">
                <h3 className="overview-group-title">Scratch <span className="count">{scratch.length}</span></h3>
                <ul className="overview-list">{scratch.map(renderRow)}</ul>
              </section>
            )}
          </>
        )}
      </div>
    </section>
  );
}
