/**
 * Read which providers an operator's profile actually routes.
 *
 * ## Why a text scan and not a TOML parser
 *
 * The question is exactly one: which `[egress.<name>]` tables does this file declare. A parser would be a
 * dependency in the launch path and would still not answer it better — Box's TOML dialect has keys this
 * repository does not model, and a parse failure would have to be treated as "no routes", which is the
 * one wrong answer (it would report every provider as unrouted).
 *
 * So this reads the SHAPE and nothing else: a table header starts a new section, and only the section
 * whose path begins with `egress` names a routed provider. Everything about the route — destinations,
 * secret, inject — is the operator's and is never interpreted here.
 *
 * ## Why it is needed at all
 *
 * A refresh can add a provider to the projection; it must not add a route to the profile, because that is
 * governance (ADR-0021). The useful statement is therefore a comparison: "these providers are in the box
 * and your profile has no route for them", which names the remedy — open the profile — without editing it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface RoutedProviders {
  /** Provider names the profile declares an `[egress.<name>]` table for. */
  readonly routed: readonly string[];
  /** True when the file could not be read, so the answer is unknown rather than empty. */
  readonly unreadable: boolean;
}

/**
 * A conservative reading of `[egress.<name>]` and `[[egress.<name>]]` table headers.
 *
 * Quoted names are accepted because TOML allows them, and a quoted name is exactly the case a naive
 * split-on-dot would mangle. The first segment after `egress` is the provider; a nested
 * `[egress.<name>.secret]` table still names the same provider.
 */
export function routedProvidersFrom(toml: string): RoutedProviders {
  const routed = new Set<string>();
  for (const raw of toml.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("[")) continue;
    const match = /^\[\[?\s*egress\s*\.\s*("([^"]+)"|'([^']+)'|[A-Za-z0-9_-]+)/.exec(line);
    if (match === null) continue;
    const name = match[2] ?? match[3] ?? match[1] ?? "";
    if (name !== "") routed.add(name);
  }
  return { routed: [...routed].sort(), unreadable: false };
}

/**
 * Where an operator's named profile lives — `~/.strands/box/profiles/<name>/profile.toml`, or the same
 * layout under another Box home.
 *
 * Declared here rather than in the generator so the launch path does not have to import the module that
 * WRITES profiles. The supervisor reads routes from this file and writes nothing; an import that also
 * carried `generateProfile` would make that distinction invisible to a reader and to the invariant test
 * that keeps profile generation out of the session path.
 */
export function profileFileIn(boxHome: string | undefined, home: string, name: string): string {
  const profiles = boxHome === undefined ? join(home, ".strands", "box", "profiles") : join(boxHome, "profiles");
  return join(profiles, name, "profile.toml");
}

/** The same answer from the file on disk, distinguishing "unreadable" from "no routes". */
export function readRoutedProviders(profileFile: string): RoutedProviders {
  try {
    return routedProvidersFrom(readFileSync(profileFile, "utf8"));
  } catch {
    return { routed: [], unreadable: true };
  }
}
