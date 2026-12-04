/**
 * What the sidecar will agree to do (ADR-0018 §2, §7, §8).
 *
 * This module is deliberately pure: no process, no socket, no browser. It holds the two decisions that
 * make the sidecar safe rather than merely convenient, and both are decisions a reviewer can read in one
 * screen:
 *
 *   1. **Which URLs may be opened at all.** Registered loopback dev-server origins, nothing else.
 *      `file:`, `chrome:`, `data:`, `javascript:` and any `https:` host are refused with a structured
 *      error. This is the real boundary — what was dangerous about giving an agent a browser was never the
 *      screenshot, it was a *logged-in* session with the user's cookies and network position.
 *   2. **What a verb may be asked to do.** A closed union of five verbs, none of which accepts a CDP method
 *      name or a filesystem path. Every caller-supplied string that reaches a page — a selector, an
 *      expression — arrives as a value and is bounded before it gets there.
 *
 * ## `eval` is a deliberate widening, and the sentence that used to cover it is gone
 *
 * Until [#322] this module's own rule was "none of which accepts an arbitrary expression", and the rejection
 * of Playwright's MCP server leaned on it: 25 tools including `browser_evaluate`, no host-side narrowing.
 * `eval` gives that capability back on purpose, because the four fixed verbs could not answer a question
 * about the box model and — measured in the issue — `probe`'s `contrast` check returned "broken" on an
 * untouched page with nothing a caller could cross-examine. **A fixed measurement that is wrong is
 * unfalsifiable by the agent that must trust it**; an expression the agent wrote is not.
 *
 * So the invariant is narrower and still true: **the agent may compose an operation inside the registered
 * origin.** It may not name a filesystem path, a CDP method, or a second origin, and the process that would
 * honour any of those is not in the session (ADR-0018 amendment, [#322]). What `eval` costs is stated where
 * it is paid: the "an injected instruction has no tool to name" argument is weaker now, and the README says so.
 *
 * The absence of a parameter was the control; the **shape** of the parameter is the control now. `parseVerb`
 * returns a discriminated union, so a caller cannot reach the CDP layer with anything this module did not name.
 *
 * [#322]: https://github.com/sven1103-agent/pi-central/issues/322
 */

/** A refusal the model is allowed to see. Structured, so it is not mistaken for a crash. */
export interface Refusal {
  kind: "refused";
  reason:
    | "origin-not-registered"
    | "scheme-not-allowed"
    | "not-loopback"
    | "unknown-verb"
    | "bad-argument";
  /** One sentence naming what to do, not merely what failed. */
  message: string;
}

export interface AllowedTarget {
  kind: "allowed";
  url: string;
  origin: string;
}

export type TargetDecision = AllowedTarget | Refusal;

const ALLOWED_SCHEMES = new Set(["http:", "https:"]);

/** The loopback host spellings a dev server may legitimately answer on. */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * Decide whether the sidecar may open a URL.
 *
 * `registered` is the set of origins this sidecar was started for — one per session, because egress is
 * pinned to one port (ADR-0018 §5). The check is against the *parsed* origin, never a string prefix:
 * `http://localhost:4173.evil.com` starts with `http://localhost:4173` and is a different host.
 *
 * Every branch returns a `Refusal` rather than throwing, because a refusal is a normal answer the model
 * should be able to read and act on.
 */
export function decideTarget(raw: string, registered: ReadonlySet<string>): TargetDecision {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { kind: "refused", reason: "bad-argument", message: `not a URL: ${JSON.stringify(raw)}` };
  }

  if (!ALLOWED_SCHEMES.has(parsed.protocol)) {
    // Named explicitly: `file:` reads the disk as the user, `chrome:` reaches the browser's own UI, and
    // `javascript:`/`data:` execute caller-supplied script in an origin we are pretending is inert.
    return {
      kind: "refused",
      reason: "scheme-not-allowed",
      message: `only http and https reach the browser; ${parsed.protocol} is refused`,
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(host) && !LOOPBACK_HOSTS.has(`[${host}]`)) {
    return {
      kind: "refused",
      reason: "not-loopback",
      message: `the sidecar reaches loopback only; ${host} is refused`,
    };
  }

  if (!registered.has(parsed.origin)) {
    const known = [...registered].sort().join(", ") || "(none)";
    return {
      kind: "refused",
      reason: "origin-not-registered",
      message: `this sidecar serves ${known}; ${parsed.origin} is not registered`,
    };
  }

  return { kind: "allowed", url: parsed.toString(), origin: parsed.origin };
}

/** The closed verb set. A fifth verb is a decision; a sixth needs an ADR amendment. */
export const VERB_NAMES = ["capture", "probe", "act", "info", "eval"] as const;
export type VerbName = (typeof VERB_NAMES)[number];

export interface CaptureVerb {
  kind: "capture";
  url: string;
  /** Crop to a region, which is the escalation path: the full page is the expensive default. */
  clip?: { x: number; y: number; width: number; height: number } | undefined;
  fullPage: boolean;
}

export interface ProbeVerb {
  kind: "probe";
  url: string;
  /**
   * WHICH checks to run, never how they work.
   *
   * The agent may choose from a fixed battery (ADR-0018 §3, #276 open question 2). It cannot pass a
   * selector-driven assertion, a script, or a threshold — so "broken" stays a property the sidecar
   * defines. That is the difference between a reviewer and a defendant.
   */
  checks?: readonly ProbeCheck[];
  viewport: { width: number; height: number };
}

export const PROBE_CHECKS = ["overflow", "contrast", "overlap", "console"] as const;
export type ProbeCheck = (typeof PROBE_CHECKS)[number];

export interface InfoVerb {
  kind: "info";
}

export interface ActVerb {
  kind: "act";
  url: string;
  /** The one interaction: click an element the *sidecar* located, then capture. */
  clickSelector: string;
}

export interface EvalVerb {
  kind: "eval";
  url: string;
  /**
   * The caller's own expression, evaluated in the loaded page and returned as JSON.
   *
   * This IS arbitrary code in the renderer, and it is bounded rather than sandboxed: no ambient authority to
   * inherit (no cookies, no session, one origin, one pinned port, no keychain, no path), a wall-clock bound,
   * and a cap on what may come back. Sandboxing JavaScript inside the page it is already running in is not a
   * thing this repository can do, so the bound is stated instead of implied (ADR-0018 amendment, [#322]).
   */
  expression: string;
  /** How long the page may spend on it before the call is refused as unfinished. */
  timeoutMs: number;
}

export type Verb = CaptureVerb | ProbeVerb | InfoVerb | ActVerb | EvalVerb;

export interface ParsedVerb {
  kind: "ok";
  verb: Verb;
}

/**
 * Turn an untrusted `{name, arguments}` pair into a `Verb`, or refuse it.
 *
 * The union below is exhaustive over `VERB_NAMES`, so adding a name without a case is a type error rather
 * than a runtime surprise. Note what no case accepts: a `method`, a `script`, a `code` or a `cdp` field.
 * `expression` is accepted by exactly ONE case — `eval`, where it is the verb — so a `capture` carrying an
 * `expression` is still refused as an unknown argument. `exactKeys` rejects unknown fields instead of
 * ignoring them, because an ignored field is how a `method` reaches a dispatcher that later grows a branch
 * for it.
 */
export function parseVerb(name: string, args: Record<string, unknown>): ParsedVerb | Refusal {
  switch (name as VerbName) {
    case "capture": {
      const bad = exactKeys(args, ["url", "clip", "fullPage"]);
      if (bad) return bad;
      const url = str(args, "url");
      if (url === undefined) return badArg("capture needs a url string");
      const clip = args["clip"] === undefined ? undefined : rect(args["clip"]);
      if (args["clip"] !== undefined && clip === undefined) return badArg("clip must be {x,y,width,height}");
      if (args["fullPage"] !== undefined && typeof args["fullPage"] !== "boolean") {
        return badArg("fullPage must be a boolean");
      }
      const fullPage = args["fullPage"] === true;
      // Refused rather than resolved by picking one. A caller naming both is asking for two different
      // pictures, and either answer would be a guess the caption then reports as fact (issue #321).
      if (fullPage && clip !== undefined) {
        return badArg("clip and fullPage cannot be combined: capture the region, or the whole page");
      }
      return { kind: "ok", verb: { kind: "capture", url, clip, fullPage } };
    }
    case "probe": {
      const bad = exactKeys(args, ["url", "checks", "viewport"]);
      if (bad) return bad;
      const url = str(args, "url");
      if (url === undefined) return badArg("probe needs a url string");
      const viewport = args["viewport"] === undefined ? DEFAULT_VIEWPORT : rect(args["viewport"]);
      if (viewport === undefined) return badArg("viewport must be {width,height}");
      const checks = checksArg(args["checks"]);
      if (checks === undefined) {
        return badArg(`checks must be a subset of ${PROBE_CHECKS.join(", ")}`);
      }
      return {
        kind: "ok",
        verb: {
          kind: "probe",
          url,
          checks,
          viewport: { width: viewport.width, height: viewport.height },
        },
      };
    }
    case "act": {
      const bad = exactKeys(args, ["url", "clickSelector"]);
      if (bad) return bad;
      const url = str(args, "url");
      const clickSelector = str(args, "clickSelector");
      if (url === undefined || clickSelector === undefined) {
        return badArg("act needs a url and a clickSelector");
      }
      return { kind: "ok", verb: { kind: "act", url, clickSelector } };
    }
    case "eval": {
      const bad = exactKeys(args, ["url", "expression", "timeoutMs"]);
      if (bad) return bad;
      const url = str(args, "url");
      const expression = str(args, "expression");
      if (url === undefined) return badArg("eval needs a url string");
      if (expression === undefined || expression.trim() === "") {
        return badArg("eval needs an expression string, and an empty one measures nothing");
      }
      if (expression.length > MAX_EXPRESSION_CHARS) {
        return badArg(
          `the expression is ${expression.length} characters; this verb accepts up to ${MAX_EXPRESSION_CHARS}. ` +
            "Send the measurement, not the whole module.",
        );
      }
      const timeoutMs = args["timeoutMs"] === undefined ? DEFAULT_EVAL_TIMEOUT_MS : args["timeoutMs"];
      if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs)) {
        return badArg("timeoutMs must be a number of milliseconds");
      }
      if (timeoutMs < MIN_EVAL_TIMEOUT_MS || timeoutMs > MAX_EVAL_TIMEOUT_MS) {
        return badArg(
          `timeoutMs must be between ${MIN_EVAL_TIMEOUT_MS} and ${MAX_EVAL_TIMEOUT_MS}; ` +
            `${timeoutMs} was asked for`,
        );
      }
      return { kind: "ok", verb: { kind: "eval", url, expression, timeoutMs } };
    }
    case "info": {
      // `info` was the one case that never called `exactKeys`, so it accepted ANY argument and returned nothing
      // about it — the exact shape this module's own comment says is how a `method` survives until a later
      // branch honours it. Found while adding `eval`: the new "only one verb takes an expression" test asked
      // `info` to refuse one and it happily said ok.
      const bad = exactKeys(args, []);
      if (bad) return bad;
      return { kind: "ok", verb: { kind: "info" } };
    }
    default:
      return {
        kind: "refused",
        reason: "unknown-verb",
        message: `the sidecar offers ${VERB_NAMES.join(", ")}; ${JSON.stringify(name)} is not one`,
      };
  }
}

export const DEFAULT_VIEWPORT = { width: 1280, height: 800 } as const;

/**
 * The bounds on `eval`, and why each is a number rather than a policy.
 *
 * The timeout ceiling is set by the CDP transport's own default (20 s): a caller who asks for more than the
 * pipe will wait is answered "CDP Runtime.evaluate did not answer within 20000 ms" instead of by the verb, so
 * the ceiling is where the layer beneath stops being able to honour the request. The expression cap is a size
 * at which a real measurement fits (the box-model script in [#322] is ~900 characters) and a whole module does
 * not; it exists so a pathological request is refused *before* a browser is launched for it.
 */
export const DEFAULT_EVAL_TIMEOUT_MS = 5_000;
export const MIN_EVAL_TIMEOUT_MS = 50;
export const MAX_EVAL_TIMEOUT_MS = 20_000;
export const MAX_EXPRESSION_CHARS = 20_000;

/**
 * How much of `eval`'s JSON may come back, in characters.
 *
 * Enforced by the driver, on the serialised result, because the size is only known once the page has answered.
 * 256 KiB is far more than a measurement and far less than a heap dump, which is the shape this refuses.
 */
export const MAX_EVAL_RESULT_CHARS = 256 * 1024;

const str = (args: Record<string, unknown>, key: string): string | undefined =>
  typeof args[key] === "string" ? (args[key] as string) : undefined;

function rect(value: unknown): { x: number; y: number; width: number; height: number } | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const v = value as Record<string, unknown>;
  const num = (key: string, fallback: number): number | undefined =>
    v[key] === undefined ? fallback : typeof v[key] === "number" && Number.isFinite(v[key]) ? (v[key] as number) : undefined;
  const x = num("x", 0);
  const y = num("y", 0);
  const width = num("width", Number.NaN);
  const height = num("height", Number.NaN);
  if (x === undefined || y === undefined || width === undefined || height === undefined) return undefined;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return undefined;
  return { x, y, width, height };
}

function checksArg(value: unknown): readonly ProbeCheck[] | undefined {
  if (value === undefined) return PROBE_CHECKS;
  if (!Array.isArray(value)) return undefined;
  const out: ProbeCheck[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") return undefined;
    if (!(PROBE_CHECKS as readonly string[]).includes(entry)) return undefined;
    out.push(entry as ProbeCheck);
  }
  return out;
}

/**
 * Reject an argument object carrying a key this verb does not name.
 *
 * Ignoring an unknown key is how a `method` or `script` field survives until somebody adds a branch for it.
 * The refusal names the offending key, because a caller sending `method` is telling us something.
 */
function exactKeys(args: Record<string, unknown>, allowed: readonly string[]): Refusal | undefined {
  for (const key of Object.keys(args)) {
    if (allowed.includes(key)) continue;
    return {
      kind: "refused",
      reason: "bad-argument",
      message: `unknown argument ${JSON.stringify(key)}; this verb accepts ${allowed.join(", ")}`,
    };
  }
  return undefined;
}

const badArg = (message: string): Refusal => ({ kind: "refused", reason: "bad-argument", message });
