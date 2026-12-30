/**
 * The file tree (issue #8, ADR-0007).
 *
 * ## What it shows, and what it must not imply
 *
 * This browses **the session's working directory**, and it can reach files the *agent* cannot: the
 * orchestrator reads at the user's UID, deliberately (ADR-0007). ADR-0007 is explicit that the UI
 * must not present this as "what the agent can see":
 *
 *   > If a future feature browses outside the workdir, it must be presented as "your files, as you",
 *   > not as "what the agent can see". Do not imply the browser shows the agent's view.
 *
 * Scope is the session's own `cwd`, so the two coincide here — but the label says *working
 * directory*, never "the agent's view". The distinction matters the moment anything browses wider.
 *
 * ## Directory state has four values, and three of them are not "empty"
 *
 * `unloaded`, `loading`, `loaded` (possibly with zero entries) and `error`. Rendering an error or a
 * pending load as an empty list is the same class of bug as showing a spinner forever for a failed
 * transcript read — a claim about the directory that is not known to be true. Each state gets its own
 * text, and a refusal states the *reason* (too large, binary, permission, escape) rather than a
 * generic failure.
 */
import type { FileEntry } from "@pi-central/protocol";
import {
  childPath,
  directoryAt,
  isBrokenLink,
  isEnterable,
  isExpanded,
  revealNoteAt,
  showsHidden,
  type DirectoryState,
  type FilesState,
} from "../files.ts";
import { formatBytes } from "../format.ts";
import { FileErrorNote } from "./FileErrorNote.tsx";
import { Loader } from "./Loader.tsx";

export function FileTree({
  sessionId,
  state,
  cwd,
  onExpand,
  onCollapse,
  onToggleHidden,
  onOpenFile,
  onReveal,
}: {
  sessionId: string;
  state: FilesState;
  /** The session's working directory, for the header. Absolute, from the orchestrator. */
  cwd: string;
  onExpand: (path: string) => void;
  onCollapse: (path: string) => void;
  onToggleHidden: () => void;
  onOpenFile: (path: string) => void;
  /**
   * Ask the orchestrator to select this path in the platform file manager (issue #255, ADR-0014).
   *
   * `undefined` withholds the control entirely, for a peer that predates `reveal` (`supportsReveal`). A
   * visible control that answers `bad control: unknown kind` is worse than no control: it reads as a bug
   * rather than as a version skew, and the reader cannot tell which it is.
   */
  onReveal?: ((path: string) => void) | undefined;
}) {
  const hidden = showsHidden(state, sessionId);
  const root = directoryAt(state, sessionId, "");

  return (
    <div className="filetree">
      <div className="filetree-head">
        {/*
          The label states WHOSE view this is, not the folder's name (ADR-0007): the browser reads at the
          user's UID and can reach files the agent cannot, so "Working directory" is a claim the panel has
          to keep making. The folder itself is named in `title`, and the tree's `aria-label` names the path.
        */}
        <span className="filetree-scope" title={cwd}>
          Working directory
        </span>
        {/*
          Two controls, and the reveal is deliberately NOT per row only.

          The tree's rows are the CHILDREN of the workspace, so the workspace itself had no reveal at all — and
          an EMPTY directory renders no rows, so *Show in file manager* was missing exactly when "open this folder"
          was the only thing left to do. Here it is always present, for the folder the whole panel is about.

          The empty string IS the cwd: `resolveWithin(root, "")` normalizes it to the root and the containment
          check runs against it like any other path, so this goes through one gatekeeper rather than a second
          one for the workspace.
        */}
        <span className="filetree-head-actions">
          {onReveal !== undefined && (
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => onReveal("")}
              title={`Show ${cwd} in the file manager`}
              aria-label="Show the working directory in the file manager"
            >
              Show in file manager
            </button>
          )}
          {/*
            The toggle says what it will DO, not what is currently true — a button labelled by its
            state is read as a status, and then clicked twice by anyone who reads it as one.
          */}
          <button
            type="button"
            className="btn btn-quiet"
            onClick={onToggleHidden}
            aria-pressed={hidden}
            title={hidden ? "Hide dotfiles" : "Show dotfiles"}
          >
            {hidden ? "Hide dotfiles" : "Show dotfiles"}
          </button>
        </span>
      </div>

      {root.status === "unloaded" || root.status === "loading" ? (
        // The parent requests the root on focus; both frames are a pending read, not an empty directory.
        <Loader size="inline" className="filetree-note" text="Reading…" />
      ) : root.status === "error" ? (
        <FileErrorNote path="" reason={root.reason} code={root.code} message={root.message} />
      ) : root.entries.length === 0 ? (
        // A REAL answer, and worded as one. "No files" is a fact about the directory; it is not the
        // same statement as "we could not read it", which renders above.
        <p className="filetree-note">This directory is empty.</p>
      ) : (
        <ul className="filetree-list" role="tree" aria-label={`Files in ${cwd}`}>
          {root.entries.map((entry) => (
            <TreeNode
              key={entry.name}
              sessionId={sessionId}
              parent=""
              entry={entry}
              state={state}
              depth={0}
              onExpand={onExpand}
              onCollapse={onCollapse}
              onOpenFile={onOpenFile}
              onReveal={onReveal}
            />
          ))}
        </ul>
      )}

      {root.status === "loaded" && root.truncated && (
        // Stated, because a capped list that ended silently would read as a complete one.
        <p className="filetree-note filetree-truncated">
          Showing the first entries only — this directory holds more.
        </p>
      )}
    </div>
  );
}

/** One entry, and its children when it is an open directory. */
function TreeNode({
  sessionId,
  parent,
  entry,
  state,
  depth,
  onExpand,
  onCollapse,
  onOpenFile,
  onReveal,
}: {
  sessionId: string;
  parent: string;
  entry: FileEntry;
  state: FilesState;
  depth: number;
  onExpand: (path: string) => void;
  onCollapse: (path: string) => void;
  onOpenFile: (path: string) => void;
  onReveal?: ((path: string) => void) | undefined;
}) {
  const path = childPath(parent, entry.name);
  // Whether the entry can be expanded is a question about what it means, so it is answered in the
  // state module (`isEnterable`) rather than inline — see there for why the naive `kind === "directory"`
  // form is wrong. Safety is still decided on ENTRY, by `resolveWithin`.
  const isDirectory = isEnterable(entry);
  const open = isDirectory && isExpanded(state, sessionId, path);
  const children = isDirectory && open ? directoryAt(state, sessionId, path) : undefined;
  const revealNote = revealNoteAt(state, sessionId, path);

  return (
    <li
      className={`filetree-node${entry.unreadable ? " is-unreadable" : ""}`}
      role="treeitem"
      aria-expanded={isDirectory ? open : undefined}
      style={{ paddingLeft: `${depth * 12}px` }}
    >
      {/*
        The row and its reveal control are SIBLINGS, not nested.

        The row's click opens or expands, so an affordance inside it would be an interactive element
        inside another one — invalid HTML, and unreachable by keyboard because the outer button consumes
        the Enter/Space that would reach it. Two buttons side by side is the composition that a keyboard
        and a screen reader can both use, and it is what the component test counts.
      */}
      <div className="filetree-line">
        <button
          type="button"
          className="filetree-row"
          onClick={() => {
            if (isDirectory) {
              if (open) onCollapse(path);
              else onExpand(path);
            } else {
              onOpenFile(path);
            }
          }}
          // The full path, because the tree is indented and a name alone is ambiguous when two
          // directories hold the same one.
          title={path}
        >
          <span className="filetree-mark" aria-hidden="true">
            {isDirectory ? (open ? "▾" : "▸") : entry.kind === "symlink" ? "↗" : "·"}
          </span>
          <span className={`filetree-name${entry.hidden ? " is-hidden" : ""}`}>{entry.name}</span>
          {entry.kind === "symlink" && !isBrokenLink(entry) && <span className="filetree-kind">link</span>}
          {isBrokenLink(entry) && (
            // Said, rather than shown as an ordinary file: clicking it would produce "not found" from
            // the orchestrator, which reads as a bug in the app rather than as a broken link on disk.
            <span className="filetree-kind filetree-bad">broken</span>
          )}
          {entry.unreadable && <span className="filetree-kind filetree-bad">unreadable</span>}
          {entry.size !== undefined && <span className="filetree-size">{formatBytes(entry.size)}</span>}
        </button>

        {onReveal !== undefined && (
          /*
            Labelled for a screen reader with the NAME, not "Reveal": forty rows reading "Reveal" are
            indistinguishable in a list of controls. The visible glyph carries the same information in
            words on hover, so a sighted reader is not guessing from an icon either.
          */
          <button
            type="button"
            className="filetree-reveal"
            onClick={() => onReveal(path)}
            aria-label={`Reveal ${entry.name} in the file manager`}
            title="Show in file manager"
          >
            <span aria-hidden="true">⤴</span>
          </button>
        )}
      </div>

      {revealNote !== undefined && (
        /*
          Under the row, not in a tooltip or a status strip: the refusal is about THIS path, and a
          reader who clicked twice needs to see that the answer changed. A success has no note at all
          (ADR-0014 rule 6) — absence means no stated problem, never "it worked".

          `depth` is 0 rather than this node's depth, and that is the C20 reading of the same addition:
          the note is a child of the same `<li>` that already carries this row's indentation, so passing
          `depth` would add it a SECOND time and set the note one step right of the row it describes
          (measured in the rendered markup: row at 12px, note at 24px, for a row at depth 1). The note
          aligns with its row when it adds no indentation of its own.
        */
        <FileErrorNote path={path} reason={revealNote.reason} code={revealNote.code} message={revealNote.message} />
      )}

      {children !== undefined && (
        <ChildList
          files={state}
          directory={children}
          sessionId={sessionId}
          parent={path}
          depth={depth + 1}
          onExpand={onExpand}
          onCollapse={onCollapse}
          onOpenFile={onOpenFile}
          onReveal={onReveal}
        />
      )}
    </li>
  );
}

/**
 * A directory's children, in whichever of the four states it is in.
 *
 * Takes the whole `FilesState` as well as this directory's resolved state: each child is a `TreeNode`,
 * which needs the full state to look up ITS children. Passing only the resolved directory here forced
 * a cast at the call site to satisfy the type, and that cast is exactly the kind of thing that hides a
 * real mismatch — so the state is threaded properly instead.
 */
function ChildList({
  files,
  directory,
  sessionId,
  parent,
  depth,
  onExpand,
  onCollapse,
  onOpenFile,
  onReveal,
}: {
  files: FilesState;
  directory: DirectoryState;
  sessionId: string;
  parent: string;
  depth: number;
  onExpand: (path: string) => void;
  onCollapse: (path: string) => void;
  onOpenFile: (path: string) => void;
  onReveal?: ((path: string) => void) | undefined;
}) {
  if (directory.status === "loading" || directory.status === "unloaded") {
    return (
      <Loader
        size="inline"
        className="filetree-note"
        text="Reading…"
        style={{ paddingLeft: `${depth * 12}px` }}
      />
    );
  }
  if (directory.status === "error") {
    return (
      <FileErrorNote
        path={parent}
        reason={directory.reason}
        code={directory.code}
        message={directory.message}
        depth={depth}
      />
    );
  }
  if (directory.entries.length === 0) {
    return (
      <p className="filetree-note" style={{ paddingLeft: `${depth * 12}px` }}>
        Empty.
      </p>
    );
  }
  return (
    <>
      <ul className="filetree-list" role="group">
        {directory.entries.map((entry) => (
          <TreeNode
            key={entry.name}
            sessionId={sessionId}
            parent={parent}
            entry={entry}
            state={files}
            depth={depth}
            onExpand={onExpand}
            onCollapse={onCollapse}
            onOpenFile={onOpenFile}
            onReveal={onReveal}
          />
        ))}
      </ul>
      {directory.truncated && (
        // Stated per directory, not only at the root. A nested directory that was capped would
        // otherwise end silently and read as complete — and the root's notice only ever spoke for
        // the root.
        <p className="filetree-note filetree-truncated" style={{ paddingLeft: `${depth * 12}px` }}>
          Showing the first entries only — this directory holds more.
        </p>
      )}
    </>
  );
}
