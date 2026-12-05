/**
 * The provider projection a Box-hosted agent needs, because the pack supplies none (C23, issue #310).
 *
 * ## Why this module exists at all
 *
 * Measured on box 0.3.1 with `@box/pi`: the pack sets `PI_CODING_AGENT_DIR` to a folder that belongs
 * to the box and copies `AGENTS.md`, `skills`, `prompts`, `themes`, `keybindings.json` and a filtered
 * `settings.json` into it. It copies **neither `models.json` nor `auth.json`** — `grep -c` on the pack
 * returns 0 for both — so a boxed agent starts with no provider and prints
 *
 *     No models available. Use /login to log into a provider via OAuth or API key.
 *
 * The pack's own words explain the gap: the 13-key `keep` allowlist on `settings.json` drops
 * `defaultProvider` and `defaultModel` because *"the profile picks the provider"*. A profile that is
 * written by a person can rely on one pack that declares a route. Pi Central renders a profile from a
 * session request, so it has to render the provider side too.
 *
 * ## The three shapes a provider arrives in
 *
 * Measured on one machine and general, because they are pi's own shapes rather than that machine's:
 *
 *   1. **Declared** in `models.json`, with models and a `baseUrl`. A non-secret stand-in as `apiKey`
 *      is enough — measured, pi lists all 26 of them with the provider's environment variable ABSENT.
 *   2. **Built into pi** (`openrouter`, `anthropic`, `openai`, `google`). No `models.json` entry at
 *      all, only an `auth.json` entry — so both files have to be walked to find the provider set.
 *      Omitting one that is only in `auth.json` makes it unusable, which reads as a provider problem.
 *   3. **Discovered at start-up by an extension.** Impossible under this pack: the allowlist drops
 *      `extensions` and `litellm-autodiscover`, so the extension never runs. Such a provider has to be
 *      pinned by hand, and a hand-declared provider `without` `api` reports no models at all — one line,
 *      and it looks like a provider problem rather than a missing field.
 *
 * ## What this module deliberately does NOT do
 *
 * It never reads a secret's value out of the two files, and it never hands one to the box. Every entry
 * it emits NAMES its variable, so the agent resolves the placeholder Box provisioned. Two reasons,
 * both measured:
 *
 *   - A **literal** key would put a real credential inside the box, which is what the profile's denies
 *     spend their effort preventing. A `!` command key cannot run in a box and reports **0 models**, so it
 *     is dropped rather than copied.
 *   - An entry with an **empty** key is worse than no entry: pi reads `auth.json` first, and an empty
 *     key suppresses `models.json` entirely — measured, 0 models instead of 26.
 *
 * The real key reaches the wire through a route's `secret`, which Box substitutes at the gateway. That
 * route belongs to a named profile in `~/.strands/box/profiles/<name>/`, because a profile Pi Central
 * renders cannot name a host program at all (C22) — so a shipped default carries `env://` routes and the
 * reader decides where the value comes from.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The literal every projected credential is replaced with.
 *
 * Exported, because the test that matters asserts no other value can reach a rendered profile — and a
 * constant is what makes that assertion a comparison rather than a search for something that looks
 * key-shaped.
 */
export const BOX_KEY_STANDIN = "pi-central-box-standin";

/**
 * Providers whose models pi carries itself, so `models.json` need not declare them.
 *
 * Measured for `openrouter`: 377 models built in, plus 38 from the catalog, and no `models.json` entry.
 * A provider in this map is one whose `auth.json` entry alone makes it usable — which is exactly why
 * omitting the auth.json half of the projection loses it silently.
 */
export const BUILTIN_PROVIDER_HOSTS: Readonly<Record<string, string>> = {
  anthropic: "api.anthropic.com",
  openai: "api.openai.com",
  openrouter: "openrouter.ai",
  google: "generativelanguage.googleapis.com",
};

/** How a provider reaches a boxed agent. Named rather than a boolean, because each is a different repair. */
export type ProviderArrival = "declared" | "builtin" | "pinned";

/** One provider the host declares, with everything a route and a stand-in need. */
export interface ProjectedProvider {
  readonly name: string;
  /** The host a route must be allowed to reach, when one could be derived. */
  readonly host: string | undefined;
  readonly arrival: ProviderArrival;
  /** The variable a route's `secret.env` names, when this provider becomes a route. */
  readonly secretEnv: string;
  readonly modelCount: number;
  /**
   * The `!` command `auth.json` stores this provider's credential as, when it does.
   *
   * The host's `auth.json` holds `!security find-generic-password …` for every provider here, and a `!` command cannot
   * run inside a box (C23). Saying such a provider simply has no credential is wrong in the other direction — the
   * credential exists and the operator's own terminal uses it every day — so the row can say where it is and why that
   * is not enough for a box.
   */
  readonly keychain?: string | undefined;
}

/** A model pinned by hand for a provider whose discovery mechanism cannot run in a box. */
export interface PinnedModel {
  readonly id: string;
  /** In tokens. Absent when the endpoint listed ids only, which is the normal case. */
  readonly contextWindow?: number;
}

/**
 * What a boxed agent's provider files should hold, derived from the host's own two files.
 *
 * The three fields are the whole projection: `models` and `auth` are file contents a session writes,
 * and `providers` is what every other caller reads — a route, a status line, and a test.
 */
export interface ProviderProjection {
  readonly providers: readonly ProjectedProvider[];
  /** The content of `models.json`, with a stand-in in place of every secret. */
  readonly models: string;
  /** The content of `auth.json`, with a stand-in in place of every secret. */
  readonly auth: string;
}

/**
 * The models the operator has already chosen, per provider, in their own order.
 *
 * `settings.json` keeps `enabledModels` as `"provider/id"` entries — a shortlist the human arranged. The
 * pack's 13-key allowlist drops the whole key, so a boxed pi has no preference at all and falls back to
 * *the first model the provider declares*. Measured: that was `grok-4.6`, and opencode answered
 * `400 {"type":"server_error","message":"Model grok-4.6 isn't included in OpenCode Go."}` — a provider
 * listing a model it does not serve. pi's fallback is only as good as the order of the file it reads.
 *
 * Read-only, and used only to CHOOSE a default. Nothing from it is written into the profile.
 */
export function preferredModels(agentDir: string): ReadonlyMap<string, readonly string[]> {
  const settings = readJson(join(agentDir, "settings.json")) ?? {};
  const entries = Array.isArray(settings["enabledModels"]) ? (settings["enabledModels"] as unknown[]) : [];
  const byProvider = new Map<string, string[]>();
  for (const entry of entries) {
    if (typeof entry !== "string") continue;
    const slash = entry.indexOf("/");
    if (slash <= 0) continue;
    const provider = entry.slice(0, slash);
    const model = entry.slice(slash + 1);
    const list = byProvider.get(provider) ?? [];
    list.push(model);
    byProvider.set(provider, list);
  }
  return byProvider;
}

/** The variable name a provider's credential is delivered under. */
export function secretEnvFor(provider: string): string {
  return provider.toUpperCase().replace(/[^A-Z0-9]/g, "_") + "_API_KEY";
}

/** The host of a URL, or undefined when there is nothing to parse. */
function hostOf(url: string | undefined): string | undefined {
  if (url === undefined || url === "") return undefined;
  try {
    const host = new URL(url).hostname;
    return host === "" ? undefined : host;
  } catch {
    return undefined;
  }
}

/** Read a JSON file, or undefined when it is absent or unreadable. A session must start without one. */
function readJson(file: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return undefined;
    return parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** The `providers` table of a models file, as a record of one provider each. */
function providerTable(models: Record<string, unknown> | undefined): Record<string, Record<string, unknown>> {
  const raw = models?.["providers"];
  if (typeof raw !== "object" || raw === null) return {};
  const out: Record<string, Record<string, unknown>> = {};
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "object" && value !== null) out[name] = { ...(value as Record<string, unknown>) };
  }
  return out;
}

/**
 * Read captured rows — `provider|model|context` — into the pinned-models map.
 *
 * The shape is deliberately ONE pipe between provider and model. A capture written as `provider||model`
 * puts the model id in a context column and every row is dropped, which is a defect this repository has
 * already paid for; the parser refuses a three-field row whose first field is empty rather than guessing.
 *
 * `context` is optional, size-suffixed (`200K`) or plain, because a `/v1/models` listing carries ids only
 * and pi's own default window is better than a guessed one.
 */
export function parseCapturedModels(rows: string): Record<string, PinnedModel[]> {
  const out: Record<string, PinnedModel[]> = {};
  for (const row of rows.split("\n")) {
    const parts = row.split("|");
    if (parts.length < 2) continue;
    const provider = (parts[0] ?? "").trim();
    const id = (parts[1] ?? "").trim();
    if (provider === "" || id === "") continue;
    const text = (parts[2] ?? "").trim();
    const match = /^(\d+(?:\.\d+)?)\s*([KkMm])?$/.exec(text);
    const scale = match?.[2]?.toLowerCase() === "k" ? 1000 : match?.[2]?.toLowerCase() === "m" ? 1_000_000 : 1;
    const value = match === null ? undefined : Math.round(Number(match[1]) * scale);
    const model: PinnedModel = value === undefined ? { id } : { id, contextWindow: value };
    (out[provider] ??= []).push(model);
  }
  return out;
}

/** What to project, and where from. */
export interface ProjectionInput {
  /** The agent directory pi reads on this host — `~/.pi/agent` unless `PI_CODING_AGENT_DIR` says otherwise. */
  readonly agentDir: string;
  /**
   * Models captured for a provider whose discovery cannot run in a box, keyed by provider.
   *
   * Passed rather than fetched: this module makes no network call and runs no program. A caller that
   * captured them at install time — one authenticated `GET /v1/models`, ids only — hands them over here,
   * which keeps the reader of a secret out of the renderer.
   */
  readonly pinned?: Readonly<Record<string, readonly PinnedModel[]>>;
  /**
   * The environment a route's credential is looked up in, which decides which providers get one.
   *
   * Absent means "credential everything", which is right for a status screen and wrong for a run. When
   * given, a provider whose variable is unset gets NO `auth.json` entry, and that is a measured
   * requirement rather than tidiness:
   *
   *   - pi resolves a model in four steps, and step 3 is "the first provider in its built-in
   *     `defaultModelPerProvider` map that it has credentials for, else the first available one".
   *     `openrouter` is in that map and `opencode-go-private` is not, so an unrouted openrouter holding a
   *     stand-in wins the pick — and the session then dies at the box's proxy with
   *     `Proxy response (403) !== 200 when HTTP Tunneling`, naming no host.
   *   - Measured, the same profile with only its routed provider credentialed falls through to the
   *     routed provider and reaches the real endpoint (401 "Invalid credential" from opencode, which is
   *     the stand-in arriving where it should).
   *
   * `models.json` still declares every provider. That is deliberate: a model list is not a claim about
   * reachability, and dropping an unrouted provider's models would hide the fact that the profile is
   * one route short rather than one provider short.
   */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /**
   * The providers the reader chose to put in this profile; absent means every provider the host has.
   *
   * Filtered HERE rather than by the caller so that one decision produces `models.json`, `auth.json` and the
   * `[egress]` routes together. C23's measurement is the reason: a provider credentialed WITHOUT a route wins pi's
   * fallback pick and dies at the proxy with a 403 that names no host, so "which providers are in" has to be one
   * list applied once.
   *
   * Excluding a provider leaves it with no route and no `auth.json` entry, which is what keeps it out for good —
   * the projection refresh may add models back to `models.json`, and the projection alone never grants reach.
   */
  readonly include?: readonly string[];
}

/**
 * Build the provider projection for a boxed session.
 *
 * Pure: two file reads, no write, no spawn, no network. An absent `models.json` is normal and yields an
 * empty projection rather than a throw, because a session that cannot start because the host has no
 * provider file is a worse failure than one that starts and says "no models".
 */
export function projectProviders(input: ProjectionInput): ProviderProjection {
  const models = readJson(join(input.agentDir, "models.json"));
  const auth = readJson(join(input.agentDir, "auth.json")) ?? {};
  const settings = readJson(join(input.agentDir, "settings.json")) ?? {};

  const declared = providerTable(models);
  const providers: ProjectedProvider[] = [];
  const outModels: Record<string, Record<string, unknown>> = {};

  // A provider an extension discovers at start-up. Its baseUrl can live in settings because the extension
  // is what reads it there, so that is a second place to look and not an invention.
  const discovered = (settings["litellm-autodiscover"] ?? {}) as Record<string, unknown>;
  const discoveredBase = typeof discovered["baseUrl"] === "string" ? (discovered["baseUrl"] as string) : "";

  const wanted = input.include === undefined ? undefined : new Set(input.include);

  /**
   * The `!` command the host stores a provider's credential as, if any.
   *
   * Read, never run: the value is a shell command and this module's job is to move names around, not secrets. Naming
   * it is how a row can distinguish "nobody configured this" from "configured where a box cannot look".
   */
  const keychainFor = (name: string): string | undefined => {
    const entry = auth[name];
    const key = entry !== null && typeof entry === "object" ? (entry as Record<string, unknown>)["key"] : undefined;
    return typeof key === "string" && key.startsWith("!") ? key.slice(1).trim() : undefined;
  };

  for (const [name, entry] of Object.entries(declared)) {
    const baseUrl = typeof entry["baseUrl"] === "string" ? (entry["baseUrl"] as string) : discoveredBase;
    const host = hostOf(baseUrl);
    const modelsOf = Array.isArray(entry["models"]) ? (entry["models"] as unknown[]) : [];
    if (host === undefined) continue;

    if (modelsOf.length > 0) {
      if (wanted !== undefined && !wanted.has(name)) continue;
      // Shape 1. `apiKey` becomes pi's environment interpolation, `$VAR`, and NOT a literal.
      //
      // This is the difference between a request Box forwards and one it refuses, measured against Box's
      // own documentation rather than guessed. A route's `secret.inject` defaults to `phantom`: the box
      // puts a *placeholder* in `secret.env` and *"adds the credential only to a request that carries the
      // placeholder, and refuses any other request to the destinations"*. A literal in `apiKey` is exactly
      // such a request, and the gateway answers `403 blocked by egress control` — which the agent then
      // reports as a provider error, because the gateway's refusal looks like one.
      //
      // pi's own schema is what makes `$VAR` the right spelling: `apiKey` takes *"Literal key, \"$NAME\"
      // environment interpolation, or \"!command\" output"*. Interpolation reads the placeholder Box
      // provisioned, so the request carries it and the gateway substitutes the real key on the wire. The
      // agent still holds nothing — which is the property the projection exists to keep.
      outModels[name] = { ...entry, apiKey: "$" + secretEnvFor(name) };
      providers.push({ name, host, arrival: "declared", secretEnv: secretEnvFor(name), modelCount: modelsOf.length,
        ...(keychainFor(name) === undefined ? {} : { keychain: keychainFor(name) }) });
      continue;
    }

    // Shape 3. No models declared and no extension to discover them, so they are pinned by hand. `api`
    // is the field that makes a hand-declared provider report models at all: without it, measured, zero.
    const pinned = input.pinned?.[name] ?? [];
    if (pinned.length === 0) continue;
    if (wanted !== undefined && !wanted.has(name)) continue;
    const pinnedEntry: Record<string, unknown> = {
      ...entry,
      api: entry["api"] ?? "openai-completions",
      apiKey: "$" + secretEnvFor(name),
      models: pinned.map((model) =>
        model.contextWindow === undefined
          ? { id: model.id }
          : { id: model.id, contextWindow: model.contextWindow },
      ),
    };
    // `/v1/models` answers on the API root, and a discovered baseUrl is often written without it.
    const base = typeof pinnedEntry["baseUrl"] === "string" ? (pinnedEntry["baseUrl"] as string) : discoveredBase;
    if (base !== "") pinnedEntry["baseUrl"] = base.replace(/\/+$/, "");
    outModels[name] = pinnedEntry;
    providers.push({ name, host, arrival: "pinned", secretEnv: secretEnvFor(name), modelCount: pinned.length,
      ...(keychainFor(name) === undefined ? {} : { keychain: keychainFor(name) }) });
  }

  // Shape 2. Named only in auth.json, because pi carries the models itself.
  for (const name of Object.keys(auth)) {
    if (name in outModels) continue;
    const host = BUILTIN_PROVIDER_HOSTS[name];
    if (host === undefined) continue;
    if (wanted !== undefined && !wanted.has(name)) continue;
    providers.push({ name, host, arrival: "builtin", secretEnv: secretEnvFor(name), modelCount: 0,
      ...(keychainFor(name) === undefined ? {} : { keychain: keychainFor(name) }) });
  }

  // Both files, one entry per provider, every one holding the stand-in. One entry per provider rather than
  // only the ones models.json declares: pi reads auth.json FIRST, and a provider with no entry there is one
  // pi may consider unusable even when its models are declared.
  //
  // Except a provider the box cannot reach. A credential is what pi resolves a model AGAINST, so a
  // stand-in on an unrouted provider is not a harmless extra: it wins pi's fallback pick and sends the
  // session into a proxy refusal that names no host. See `routed` on the input for the measurement.
  //
  // The value is the same `$VAR` interpolation for the same reason as `models.json`: a literal here is a
  // request that lacks Box's placeholder. One spelling, so the two files cannot disagree about how the
  // credential is found.
  const outAuth: Record<string, unknown> = {};
  for (const provider of providers) {
    if (input.env !== undefined && !credentialAvailable(provider.secretEnv, input.env)) continue;
    outAuth[provider.name] = { type: "api_key", key: "$" + provider.secretEnv };
  }

  return {
    providers,
    models: JSON.stringify({ providers: outModels }, null, 2) + "\n",
    auth: JSON.stringify(outAuth, null, 2) + "\n",
  };
}

/** A route this projection needs, before a caller decides where its secret comes from. */
export interface ProjectedRoute {
  readonly provider: string;
  readonly destination: string;
  readonly secretEnv: string;
  /**
   * Is this route's credential available right now?
   *
   * Load-bearing, and measured the hard way: a Box route whose credential variable is unset **aborts the
   * whole run** — "credential setup failed: credential variable OPENROUTER_API_KEY is not set" — even
   * when the session only ever uses a different provider. So an unavailable route may not be written as
   * an active table; it is recorded as a comment so the operator can see what was found and why it is
   * off. A $VAR reference in the profile is not consulted at profile time, which is why the caller has to
   * decide this from its own environment.
   */
  readonly available: boolean;
}

/** Does this environment hold a usable value for a route's credential? An empty string is not one. */
export function credentialAvailable(secretEnv: string, env: Readonly<Record<string, string | undefined>>): boolean {
  const value = env[secretEnv];
  return typeof value === "string" && value.trim() !== "";
}

/**
 * The routes a projection needs, one per provider.
 *
 * One route per provider rather than one route for the default provider, for a reason the handover records
 * as a session failure: pinning one provider at start-up locks the session to it, and a host that goes
 * offline mid-session leaves nothing to switch to. The routes put every provider in the picker.
 */
export function routesFor(
  projection: ProviderProfileLike,
  env: Readonly<Record<string, string | undefined>> = process.env,
): ProjectedRoute[] {
  return projection.providers
    .filter((provider) => provider.host !== undefined)
    .map((provider) => ({
      provider: provider.name,
      destination: provider.host as string,
      secretEnv: provider.secretEnv,
      available: credentialAvailable(provider.secretEnv, env),
    }));
}

/** The part of a projection this module needs. Narrower than the whole thing so a test can name it. */
interface ProviderProfileLike {
  readonly providers: ProviderProjection["providers"];
}

/**
 * The `[egress.<name>]` rows, as profile text.
 *
 * `scheme` is a parameter and the default is `env://` on purpose: a scheme backed by a host program cannot
 * appear in a profile that runs by its path (C22), so a renderer whose scheme needs a plugin produces a
 * profile that will not load on any machine. An installation that wants a vault edits the profile it owns.
 */
export function renderRoutes(routes: readonly ProjectedRoute[], scheme = "env"): string {
  const lines: string[] = [];
  for (const route of routes) {
    if (!route.available) {
      // Written but not read: a route whose credential is missing would abort the run, so it is kept as
      // a record with the instruction that turns it on.
      lines.push(
        "# --- " + route.provider + " — route NOT active: " + route.secretEnv + " is unset.",
        "# Set it and uncomment these four lines (or re-run the generator, which writes them only when",
        "# the variable is present):",
        "# [egress." + route.provider + "]",
        '# destinations = ["' + route.destination + '"]',
        '# secret.ref   = "' + scheme + "://" + route.secretEnv + '"',
        '# secret.env   = "' + route.secretEnv + '"',
        "",
      );
      continue;
    }
    lines.push(
      "[egress." + route.provider + "]",
      'destinations = ["' + route.destination + '"]',
      'secret.ref   = "' + scheme + "://" + route.secretEnv + '"',
      'secret.env   = "' + route.secretEnv + '"',
      "",
    );
  }
  return lines.join("\n");
}
