/**
 * The topbar session tabs: a view preference over the sessions the reader has open.
 *
 * ## Why this is not session lifecycle
 *
 * A tab is a shortcut to a conversation, not a process. Closing a tab keeps the session, its transcript and its
 * running work untouched; stopping or deleting is the separate, deliberate controls in the HUD and overview. The
 * persisted value therefore stores paths only — never a status, transcript or `LiveSession`.
 *
 * The session FILE is the identity, for the same reason `roster.ts` uses it: orchestrator handles are reused across
 * restarts (`s1` after a restart is a different session), so a tab keyed by handle would point at the wrong
 * conversation after the next launch.
 */
export const TABS_KEY = "pi-central.tabs";

/** Upper bound for corrupt or runaway storage; far above the number of tabs a window can show at once. */
export const TABS_MAX = 24;

export interface SessionTabs {
  /** Open session paths, in stable insertion order. */
  paths: string[];
  /** The focused/open tab, when one exists. */
  activePath: string | undefined;
}

function isPlausiblePath(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > 4096) return false;
  if (value.includes("\u0000")) return false;
  return value.startsWith("/");
}

/** Parse stored tabs, degrading corrupt input to an empty strip rather than breaking the topbar. */
export function parseTabs(raw: string | null): SessionTabs {
  if (raw === null || raw === "") return { paths: [], activePath: undefined };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { paths: [], activePath: undefined };
  }
  if (typeof parsed !== "object" || parsed === null) return { paths: [], activePath: undefined };
  const record = parsed as Record<string, unknown>;
  const rawPaths = Array.isArray(record["paths"]) ? record["paths"] : [];
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const item of rawPaths) {
    if (paths.length >= TABS_MAX) break;
    if (!isPlausiblePath(item) || seen.has(item)) continue;
    seen.add(item);
    paths.push(item);
  }
  const active = record["activePath"];
  const activePath = isPlausiblePath(active) && paths.includes(active) ? active : undefined;
  return { paths, activePath };
}

export function serializeTabs(tabs: SessionTabs): string {
  const paths = tabs.paths.slice(0, TABS_MAX);
  const activePath = tabs.activePath !== undefined && paths.includes(tabs.activePath) ? tabs.activePath : undefined;
  return JSON.stringify({ paths, ...(activePath === undefined ? {} : { activePath }) });
}

/** Open a path at the end of the strip (stable order: focusing an existing tab never moves it). */
export function openTab(tabs: SessionTabs, path: string): SessionTabs {
  if (!isPlausiblePath(path)) return tabs;
  if (tabs.paths.includes(path)) {
    return tabs.activePath === path ? tabs : { ...tabs, activePath: path };
  }
  const paths = [...tabs.paths, path];
  if (paths.length > TABS_MAX) {
    const dropAt = paths.findIndex((candidate) => candidate !== path && candidate !== tabs.activePath);
    if (dropAt >= 0) paths.splice(dropAt, 1);
  }
  return { paths, activePath: path };
}

/** Focus an existing tab; an unknown path is ignored (reconciliation owns removal, not selection). */
export function activateTab(tabs: SessionTabs, path: string): SessionTabs {
  if (!tabs.paths.includes(path) || tabs.activePath === path) return tabs;
  return { ...tabs, activePath: path };
}

/** Close a tab as a view operation. The previous tab receives focus; the last close leaves no active tab. */
export function closeTab(tabs: SessionTabs, path: string): SessionTabs {
  const index = tabs.paths.indexOf(path);
  if (index < 0) return tabs;
  const paths = tabs.paths.filter((candidate) => candidate !== path);
  let activePath = tabs.activePath;
  if (activePath === path) {
    activePath = index > 0 ? tabs.paths[index - 1] : paths[0];
  }
  if (activePath !== undefined && !paths.includes(activePath)) activePath = undefined;
  return { paths, activePath };
}

/** Drop tabs whose session no longer exists in the roster/live join. */
export function reconcileTabs(tabs: SessionTabs, validPaths: Iterable<string>): SessionTabs {
  const valid = new Set(validPaths);
  const paths = tabs.paths.filter((path) => valid.has(path));
  const activePath = tabs.activePath !== undefined && paths.includes(tabs.activePath) ? tabs.activePath : undefined;
  if (paths.length === tabs.paths.length && activePath === tabs.activePath) return tabs;
  return { paths, activePath };
}
