/**
 * A minimal TOML writer, because a Box profile is TOML and hand-built strings are how a `[[storage.files]]`
 * row ends up after a table header it silently belongs to (C22).
 *
 * ## Why not a dependency
 *
 * The orchestrator's only runtime dependency is `ws`. A general TOML library is a parser as well as
 * a writer, and this needs the writer for a shape it produces itself — no dates, no floats, no
 * multiline strings, no nested arrays of tables. Everything it does not support it REFUSES, which is the
 * only safe direction: a writer that silently floored a value would produce a profile Box rejects and a
 * user cannot explain.
 *
 * ## Ordering is the whole point
 *
 * TOML sinks a bare key into the table declared last. C22 records that a `plugins` key written after
 * `[profile]` became `[profile] plugins` and Box reported it as an unknown key in
 * `[agent.filesystem]`. So bare keys go first, before any table, and the emitter enforces that
 * rather than trusting every caller to remember it.
 */

/** A value this writer can emit. Anything else is refused rather than coerced. */
export type TomlValue = string | number | boolean | readonly TomlValue[];

/** One table, or one array-of-tables row, in the order its keys were declared. */
export interface TomlTable {
  /** The header path, e.g. `["filesystem"]` or `["storage", "files"]` for `[[storage.files]]`. */
  readonly path: readonly string[];
  /**
   * True for `[[name]]`, a row of an array of tables.
   *
   * Load-bearing rather than cosmetic: a `[[storage.files]]` written as `[storage.files]` is a
   * single table, and a second row would then be a duplicate key rather than a second copy.
   */
  readonly array?: boolean;
  readonly entries: ReadonlyArray<readonly [string, TomlValue]>;
}

/** A document: bare keys first, then tables in the order given. */
export interface TomlDocument {
  readonly bare?: ReadonlyArray<readonly [string, TomlValue]>;
  readonly tables?: readonly TomlTable[];
}

/**
 * A dotted key, as TOML writes one: bare when it can be, quoted when it cannot.
 *
 * A DOT is allowed bare, because `secret.ref` is a dotted path — Box's route table nests `[egress.x.secret]`
 * and a quoted `"secret.ref"` is a single key with a dot in its name, which Box reports as an unknown key
 * in the route. That mistake is the same class as C22's sunk `plugins`: it loads, and it does not mean
 * what the author read.
 */
function key(name: string): string {
  return /^[A-Za-z0-9_.-]+$/.test(name) && !name.startsWith(".") && !name.endsWith(".") ? name : JSON.stringify(name);
}

/**
 * A string value.
 *
 * `JSON.stringify` is the correct escaping for a TOML basic string for the characters that matter —
 * quote, backslash, the control set — and it refuses nothing TOML accepts here. It is not correct for a
 * literal string, which is why basic strings are used everywhere rather than the prettier `'...'` form:
 * one escaping path, one set of tests.
 */
function value(input: TomlValue): string {
  if (typeof input === "string") return JSON.stringify(input);
  if (typeof input === "boolean") return input ? "true" : "false";
  if (typeof input === "number") {
    if (!Number.isFinite(input)) {
      throw new Error("a TOML number must be finite; refusing " + JSON.stringify(input));
    }
    return String(input);
  }
  if (Array.isArray(input)) return "[" + input.map(value).join(", ") + "]";
  throw new Error(
    "this writer emits strings, numbers, booleans and arrays of them; refusing " +
      JSON.stringify(input) +
      ". An inline table is not supported on purpose: a nested structure is a table, and a table has a " +
      "header so its position in the document is visible",
  );
}

/**
 * Render a document, or refuse.
 *
 * Two refusals are structural rather than stylistic: a bare key declared after a table cannot be
 * expressed in TOML at all, and a table path with an unsafe component would emit a header Box reads as
 * something else.
 */
/**
 * Render a table, then comment every line of it out.
 *
 * Needed because a Box route whose credential is unavailable FAILS THE WHOLE RUN, not just itself:
 * measured, "credential setup failed: credential variable OPENROUTER_API_KEY is not set" aborts a session
 * that only ever uses another provider. A generator therefore has to keep an unavailable route in the
 * document as a record of what was found, while making sure Box does not read it.
 */
export function commentedTable(table: TomlTable): string {
  return renderToml({ tables: [table] })
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => "# " + line)
    .join("\n");
}

export function renderToml(document: TomlDocument): string {
  const out: string[] = [];

  for (const [name, input] of document.bare ?? []) out.push(key(name) + " = " + value(input));
  if ((document.bare ?? []).length > 0 && (document.tables ?? []).length > 0) out.push("");

  let first = true;
  for (const table of document.tables ?? []) {
    if (table.path.length === 0) {
      throw new Error("a table needs a header path; a table with none is not TOML");
    }
    for (const component of table.path) {
      if (component === "" || /[\s.[\]]/.test(component)) {
        throw new Error(
          "refusing a table header component " +
            JSON.stringify(component) +
            ": a component with a space, dot or bracket would emit a header that means something else",
        );
      }
    }
    if (!first) out.push("");
    first = false;
    const header = table.path.map(key).join(".");
    out.push((table.array === true ? "[[" : "[") + header + (table.array === true ? "]]" : "]"));
    for (const [name, input] of table.entries) out.push(key(name) + " = " + value(input));
  }

  return out.length === 0 ? "" : out.join("\n") + "\n";
}
