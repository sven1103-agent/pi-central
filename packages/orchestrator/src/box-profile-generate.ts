/**
 * The first-run profile: generated once, from the pi environment this machine already has.
 *
 * ## What it is for, and what it is NOT
 *
 * ADR-0021: the Box profile belongs to the operator. Pi Central's only licence to write one is that
 * **the file does not exist yet** — a file it creates is not a file it edited, and ownership passes at
 * creation. So this module runs once, on request, when nothing is configured, and then never again.
 * Nothing here is reachable from a session launch: a session reads what is on disk.
 *
 * ## Why a generated profile is not optional
 *
 * A Box profile is self-contained, and C23 measured what that costs: `@box/pi` copies neither
 * `models.json` nor `auth.json`, so a boxed pi with no projection prints
 * *"No models available. Use /login …"*. Asking a new user to hand-write that projection means asking
 * them to enumerate their providers, pin whatever an extension would have discovered, and put a
 * non-secret stand-in in two files. That is not onboarding, it is a research task.
 *
 * ## Read-only on the host, and what that means concretely
 *
 * This module OPENS `models.json`, `auth.json` and `settings.json` and writes only
 * inside the profile directory it was given. It never runs a `!command` from `auth.json` — the
 * handover records why: those reach the login keychain and put a password dialog in front of a user who
 * asked for a settings screen. Every credential it writes is the stand-in from
 * `box-agent-projection.ts`.
 */
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, realpathSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { BoxProfilePreview } from "@pi-central/protocol";
import {
  preferredModels,
  projectProviders,
  routesFor,
  type PinnedModel,
  type ProviderProjection,
} from "./box-agent-projection.ts";
import { credentialAvailable } from "./box-agent-projection.ts";
import { BASELINE_POLICY } from "./baseline-policy.ts";
import { DEV_PORT_BAND, GENERATED_INGRESS } from "./box-dev-ports.ts";
import { DEFAULT_BOX_PROFILE } from "./config.ts";
import { rulesFor, type ProfileRule } from "./policy-profile.ts";
import { renderToml, type TomlTable } from "./toml.ts";

/** Where Box keeps named profiles. A profile is identified by this location (ADR-0021). */
export function boxProfilesDir(home: string = homedir()): string {
  return join(home, ".strands", "box", "profiles");
}

/** The pack that starts pi. Named once, here, so a generator and a test cannot disagree about it. */
export const GENERATED_AGENT_PACK = "@box/pi";

/** The profile name this generator writes when the operator has not chosen one. */
export const DEFAULT_PROFILE_NAME = DEFAULT_BOX_PROFILE;

/** Input the generator needs. Every one is a choice made by a person, not derived here. */
export interface GenerateProfileInput {
  /** The name of the profile directory. Defaults to DEFAULT_PROFILE_NAME. */
  readonly name?: string;
  /** The pi agent directory to read. Defaults to PI_CODING_AGENT_DIR or ~/.pi/agent. */
  readonly agentDir?: string;
  /** Where ~/.strands/box/profiles is. A parameter so a test names a directory instead of a home. */
  readonly profilesDir?: string;
  /** The home the profile's paths are written against. */
  readonly home?: string;
  /**
   * Where the two provider files live.
   *
   * OUTSIDE `~/.strands/box`, and that is measured rather than tidy. Box refuses a storage source that
   * resolves into its own home — *"a link to … lies in the box home, ~/.strands/box; box copies no file
   * from there"* — and on macOS `/var/folders` IS a link to `/private/var/folders`, so a source placed
   * beside the profile is refused on the very machines a box runs on. Pi Central's own state root is the
   * same answer `scripts/try-box-profile.sh` arrived at independently, with `~/.config/pi-central`.
   */
  readonly stateDir?: string;
  /**
   * Models captured from an endpoint for a provider whose discovery cannot run in a box.
   *
   * Passed rather than fetched: capturing needs a credential, and a credential is read by a person or by
   * a purpose-built reader, never by a settings screen.
   */
  readonly pinned?: Readonly<Record<string, readonly PinnedModel[]>>;
  /**
   * The providers to put in this profile, by name. Absent means every provider the host has.
   *
   * A CHOICE, not a derivation, and the reason it exists is a measured dead end: this machine's providers hold
   * their credentials as keychain `!command` entries, a box cannot run a `!` key (C23), so every one of them
   * arrives here inactive. Without a choice the only options were "create a profile in which nothing works" or
   * "do not create one", and neither is something to show a reader.
   *
   * Selecting a provider does not by itself make its credential available — a route still needs its variable in
   * the environment Pi Central was started with — but it does decide which providers the profile is ABOUT, so a
   * reader who intends to set `OPENROUTER_API_KEY` gets a route written for openrouter instead of a comment.
   */
  readonly include?: readonly string[];
  /** The scheme a route's secret reference uses. env by default, because a rendered profile cannot name a
   * host program (C22) — and ADR-0021 keeps that: the generated profile is a starting point, not a vault
   * integration. */
  readonly secretScheme?: string;
  /**
   * The environment a route's credential is looked up in.
   *
   * A parameter because it decides which routes are ACTIVE, and Box refuses the whole run when an active
   * route's variable is unset (measured). Defaulting to `process.env` means "set when this file was
   * written", which is the only truthful answer a one-time generator can give.
   */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /**
   * The OpenSSL config to grant, or `undefined` for "derive it".
   *
   * An explicit `undefined` and "not given" are different here — one means "this machine needs none" — so
   * the deriving happens in `generateProfile` and the renderer only ever receives a value or nothing.
   */
  readonly opensslConfig?: string;
}

/** What was written, and what a caller must tell the user. */
export interface GeneratedProfile {
  readonly name: string;
  readonly dir: string;
  /** The profile file. */
  readonly profileFile: string;
  /** The Docwin policy file beside it. */
  readonly policyFile: string;
  /** Where the two provider files were written, so a caller can show the path or diff it. */
  readonly sourceDir: string;
  /** The providers the projection carries, so onboarding can show what the box will see. */
  readonly providers: ProviderProjection["providers"];
  /** Notes for the first-run screen: what was found, what was left out, what a user must still do. */
  readonly notes: readonly string[];
}

/** The file the profile is written to. Never written if it already exists. */
export function profileFileFor(name: string = DEFAULT_PROFILE_NAME, profilesDir: string = boxProfilesDir()): string {
  return join(profilesDir, name, "profile.toml");
}

/** Does this installation have a profile yet? The question the first-run prompt asks. */
export function hasProfile(name: string = DEFAULT_PROFILE_NAME, profilesDir: string = boxProfilesDir()): boolean {
  return existsSync(profileFileFor(name, profilesDir));
}

/** A rule from the baseline expressed as a path, or undefined when it has no path form. */
function baselinePath(rule: ProfileRule, home: string): string | undefined {
  // Home-relative kinds carry a leading slash in the profile's own vocabulary.
  if (rule.kind === "home-prefix" || rule.kind === "home-subpath" || rule.kind === "home-literal") {
    return rule.path.startsWith("/") ? join(home, rule.path) : rule.path;
  }
  if (rule.kind === "literal" || rule.kind === "subpath") return rule.path;
  return undefined;
}

/**
 * The deny lists, from the baseline this project holds.
 *
 * The baseline is a PolicyProfile — 19 denies and 1 allow — and this is the seam ADR-0021 describes: the
 * profile a user owns still starts from the deny set that is not a matter of opinion (an agent must not
 * read the user's SSH keys). Everything a person decides — routes, model, provider set — is an argument
 * above, not a default here.
 *
 * ## `deny_write` names FOLDERS, and only folders that exist
 *
 * Measured against box 0.3.1, and each half of it refuted an assumption:
 *
 *   - `deny_write = ["~/.ssh/allowed_signers"]` is refused: *"is not a folder; `deny_write` names a folder,
 *     so list the folder that holds it"*. `deny` accepts the same file, so the two lists are NOT
 *     interchangeable — they take different kinds of path.
 *   - `deny_write = ["~/.ssh/maybe-later"]` (absent) is **accepted**, while an existing file is refused.
 *     The list is checked against the filesystem, so what a generated profile may name depends on what is
 *     on disk, not on what the baseline says.
 *
 * So a write deny is expressed as the folder that holds the file, and only when that folder exists.
 * Saying less than the baseline is the safe direction — a folder grant is broader than a file deny, never
 * narrower — but it has to be said out loud, which is why the caller gets `notes`.
 */
export function denyLists(home: string): {
  deny: string[];
  denyWrite: string[];
  /** Paths the baseline denies for writing that could not be expressed, with the reason. */
  notes: string[];
} {
  return denyListsByFolder(home).folded;
}

export function denyListsByFolder(home: string): {
  folded: { deny: string[]; denyWrite: string[]; notes: string[] };
  /**
   * The paths a folder-only deny could not cover, grouped by the folder that would have held them.
   *
   * Folded, because the raw form produced a line per FILE — on one machine five consecutive notes about
   * `~/.ssh`, each repeating the same sentence about `deny_write` taking folders. The reader learns nothing from
   * the second line onward, and the repetition buries the notes that ARE distinct.
   */
  uncovered: { folder: string; paths: string[] }[];
} {
  const view = rulesFor(BASELINE_POLICY, "session");
  const deny = new Set<string>();
  const denyWrite = new Set<string>();
  const folders = new Set<string>();
  const uncovered = new Map<string, string[]>();

  for (const rule of view.deny) {
    const path = baselinePath(rule, home);
    if (path === undefined) continue;
    deny.add(path);
    if (!rule.operations.includes("write")) continue;

    // The folder that holds the path. For a path that IS a folder, that is the path.
    const folder = isDirectory(path) ? path : dirname(path);
    if (!isDirectory(folder)) {
      uncovered.set(folder, [...(uncovered.get(folder) ?? []), path]);
      continue;
    }
    folders.add(folder);
  }

  for (const folder of folders) denyWrite.add(folder);
  const grouped = [...uncovered].map(([folder, paths]) => ({ folder, paths: paths.sort() }));
  const notes = grouped.map(({ folder, paths }) =>
    paths.length === 1
      ? "the baseline denies writing " + paths[0] + ", and `deny_write` takes folders only — the folder that " +
        "would hold it (" + folder + ") does not exist on this machine, so it is denied for READING only. " +
        "Create the folder and re-generate, or add it by hand."
      : paths.length + " files the baseline denies writing sit in " + folder + ", which does not exist on this " +
        "machine, so `deny_write` cannot name it and they are denied for READING only: " + paths.join(", ") + ". " +
        "Create the folder and re-generate, or add it by hand.",
  );
  return { folded: { deny: [...deny].sort(), denyWrite: [...denyWrite].sort(), notes }, uncovered: grouped };
}

/**
 * The OpenSSL config a Homebrew `node` opens at startup, if this machine has one.
 *
 * Measured the hard way, twice over — it is §3.3 report 3 of the handover, and the generated profile hit it
 * because nothing wrote the grant:
 *
 *     node: OpenSSL configuration error:
 *     4062E7F801000000:error:80000001:system library:BIO_new_file:Operation not permitted:
 *     crypto/bio/bss_file.c:73:calling fopen(/opt/homebrew/etc/openssl@4/openssl.cnf, rb)
 *
 * Node dies at STARTUP on a missing config, so the box never gets as far as pi. The path carries four local
 * facts — the Homebrew prefix, the formula name, the formula's major, and this build's compiled OPENSSLDIR —
 * which is exactly the class of path `scripts/check-profile-portability.mjs` refuses in a SHIPPED profile.
 * A generated one is different: it is produced on the machine that will run it, so it may name that
 * machine's furniture. That is the distinction POLICY.md draws, applied at generation time.
 *
 * Derived rather than hard-coded, and derived from `process.versions.openssl` rather than from a directory
 * listing, because two `openssl@N` formulae can be installed at once and only the one `node` links will be
 * opened. Returns undefined when there is nothing to grant — every non-Homebrew machine, and Linux.
 */
export function opensslConfigFor(nodeVersion: string = process.versions.openssl): string | undefined {
  const major = /^(\d+)\./.exec(nodeVersion)?.[1];
  // Homebrew's prefix is the one running node; on a Homebrew install it is the parent chain of the
  // executable. Asked of the filesystem rather than assumed to be /opt/homebrew, because an Intel Mac uses
  // /usr/local and a custom prefix is legal.
  // Anchored on the Cellar/opt marker, not on the first path segment: an eager `.*?` stops at `/opt/`,
  // which is a legal Homebrew prefix and also the first thing a lazy match finds.
  const marked = /^(.*)\/(?:Cellar|opt)\//.exec(process.execPath)?.[1];
  const prefix = marked ?? (process.execPath.startsWith("/usr/local/") ? "/usr/local" : undefined);
  if (prefix === undefined || prefix === "") return undefined;
  const candidates = major === undefined ? [] : [join(prefix, "etc", "openssl@" + major, "openssl.cnf")];
  // The unversioned name is what an older Homebrew installs.
  candidates.push(join(prefix, "etc", "openssl.cnf"));
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

/** Does this path exist and is it a directory? Asked, never assumed — `deny_write` is checked against disk. */
function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * A generated profile's TOML.
 *
 * Separated from the writing so a test can assert the SHAPE — the ordering rule C22 paid for, the two
 * storage rows, the route per provider — without a filesystem in the way.
 */
export function profileDocument(input: {
  readonly name: string;
  readonly home: string;
  readonly projection: ProviderProjection;
  readonly secretScheme: string;
  readonly sourceDir: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /**
   * The model a boxed session starts on, as `provider/id`, or undefined to let pi choose.
   *
   * Named here because the pack DROPS the operator's `enabledModels` and `defaultModel` (its 13-key
   * allowlist), so a boxed pi has no preference and takes the first model its provider file declares.
   * Measured: `grok-4.6`, which opencode lists but does not serve —
   * `400 "Model grok-4.6 isn't included in OpenCode Go."` A default is the profile's job, and
   * `agent-args` is the documented top-level key for it.
   */
  readonly model?: string;
  /**
   * The OpenSSL config to grant `node` read on, or undefined.
   *
   * Passed rather than derived here so the renderer stays a pure function of its input, and so a test can
   * name a path instead of describing this machine.
   */
  readonly opensslConfig?: string;
}): string {
  const { deny, denyWrite } = denyLists(input.home);
  const routes = routesFor(input.projection, input.env ?? process.env);


  // The one machine-specific grant a Homebrew node needs to start at all. Absent everywhere else, so the
  // table stays empty rather than carrying a path that does not exist.
  const openssl = input.opensslConfig;
  const tables: TomlTable[] = [
    // [agent.filesystem] precedes the pack's own list and Box APPENDS to it, measured. It carries no
    // command: a profile that names the agent pack must not name a program (C23, measured three ways).
    { path: ["agent", "filesystem"], entries: [["read", openssl === undefined ? [] : [openssl]]] },
    { path: ["profile"], entries: [["name", input.name]] },
    { path: ["filesystem"], entries: [["deny", deny], ["deny_write", denyWrite]] },
    { path: ["project"], entries: [["access", "write"]] },
    { path: ["storage"], entries: [["directories", ["agent"]]] },
  ];

  // The dev-server ports the agent may bind inside the box. Measured: with a row present an ordinary
  // server bound the workload port and the host reached it through the relay; without one the bind is
  // EPERM and Box records no denial. The ports are literal because Box requires it, and the workload
  // ports sit inside the loopback band policy.dw permits so the agent's own browser can reach them.
  for (const pair of GENERATED_INGRESS) {
    tables.push({
      path: ["agent", "ingress"],
      array: true,
      entries: [
        ["listen", "127.0.0.1:" + pair.listenPort],
        ["workload_port", pair.workloadPort],
      ],
    });
  }

  // The projection, pointed at from the profile's OWN folder so the profile stays movable as one unit.
  // Measured: a storage source inside the profile directory is accepted.
  for (const file of ["models.json", "auth.json"]) {
    tables.push({
      path: ["storage", "files"],
      array: true,
      entries: [
        ["source", join(input.sourceDir, file)],
        ["target", "agent/" + file],
        // sync: an ordinary copy is taken ONCE, so a provider change would otherwise keep the first
        // run's file and pi would report the new model as missing (C23).
        ["sync", true],
      ],
    });
  }

  // ONLY the routes whose credential is present. Measured: Box refuses the WHOLE run when one route's
  // variable is unset — "credential setup failed: credential variable OPENROUTER_API_KEY is not set" —
  // even for a session that only ever uses a different provider. So an unavailable route is written as a
  // commented record instead, with the instruction that activates it.
  const active = routes.filter((route) => route.available);
  const inactive = routes.filter((route) => !route.available);
  for (const route of active) {
    tables.push({
      path: ["egress", route.provider],
      entries: [
        ["destinations", [route.destination]],
        ["secret.ref", input.secretScheme + "://" + route.secretEnv],
        ["secret.env", route.secretEnv],
      ],
    });
  }

  const opensslNote =
    openssl === undefined
      ? []
      : [
          "#",
          "# [agent.filesystem] read grants " + openssl + ", which is this machine's Homebrew",
          "# node opening its own TLS config at startup. Without it node dies before pi runs. Four local",
          "# facts live in that path (prefix, formula, major, compiled OPENSSLDIR), so it is generated",
          "# rather than shipped — see POLICY.md on why a SHIPPED profile may not name one.",
        ];

  return [
    "# Written once by Pi Central, from the pi environment on this machine.",
    ...opensslNote,
    "#",
    "# THIS FILE IS YOURS NOW. Pi Central will not edit it again, and will report rather than repair a",
    "# drift between it and your pi environment. What a session may reach is your governance decision:",
    "# add routes, remove providers, change the deny lists freely.",
    "#",
    "# Verify it with:  box profile show " + input.name,
    renderToml({
      // Bare keys FIRST: TOML sinks a bare key into the table declared last, and a plugins written
      // after [profile] becomes [profile] plugins (C22, measured).
      bare: [
        ["packs", [GENERATED_AGENT_PACK]] as const,
        // `agent-args` appends to the args the pack compiled, and `box run <profile> -- …` appends after
        // it too — so the operator's own `--` arguments still win, and this only supplies what nothing
        // else names.
        ...(input.model === undefined
          ? []
          : ([["agent-args", ["--model", input.model]]] as const)),
      ] as (readonly [string, string | readonly string[]])[],
      tables,
    }),
    ...(inactive.length === 0
      ? []
      : [
          "",
          "# --- routes found but NOT active ---------------------------------------------------------",
          "#",
          "# These providers are configured in your pi environment and their models are in the box.",
          "# Each route below is commented out because Box REFUSES THE WHOLE RUN when a route's",
          "# credential variable is unset, even for a session that only uses another provider",
          "# (measured). Put the value in the environment named, then uncomment the four lines.",
          "",
          ...inactive.map(
            (route) =>
              "# [egress." +
              route.provider +
              "]\n# destinations = [" +
              JSON.stringify(route.destination) +
              "]\n# secret.ref   = " +
              JSON.stringify(input.secretScheme + "://" + route.secretEnv) +
              "\n# secret.env   = " +
              JSON.stringify(route.secretEnv),
          ),
        ]),
  ].join("\n");
}

/**
 * The generated profile's Dogwood policy.
 *
 * No DENY is written here: every deny for this profile is in `[filesystem]`, which is the surface that binds
 * the agent's own file tools — a deny written in this policy confines the box's shell and nothing else.
 *
 * The two permits ARE the one thing this file adds: the loopback band the profile's `[[agent.ingress]]`
 * ports sit in, so the agent's own browser and HTTP client can reach the dev server it starts. Both halves
 * are needed — a CONNECT alone leaves the HTTP request refused by the gateway's `http:request` check, with
 * a `403 blocked by egress control` that names the URL and not the missing rule (measured, and the shape
 * the reference profile records in its own policy).
 */
export function profilePolicy(): string {
  const loopback = [
    "  (context.input.host == \"localhost\" || context.input.host == \"127.0.0.1\" || context.input.host == \"::1\") &&",
    "  context.input.port >= " + DEV_PORT_BAND.from + " && context.input.port <= " + DEV_PORT_BAND.to,
  ];
  return [
    "// No deny is written here: every deny for this profile is in [filesystem], which is the surface that",
    "// binds the agent's own file tools. A deny written here would confine the box's shell and nothing else.",
    "//",
    "// The two permits below open the loopback band the profile's [[agent.ingress]] ports live in, so the",
    "// agent's own browser and HTTP client can reach the dev server it started inside the box.",
    "",
    '@id("devserver_loopback_connect")',
    "permit (principal, action == Box::Action::\"net:connect\", resource)",
    "when {",
    ...loopback,
    "};",
    "",
    '@id("devserver_loopback_request")',
    "permit (principal, action == Box::Action::\"http:request\", resource)",
    "when {",
    ...loopback,
    "};",
    "",
  ].join("\n");
}

export function previewableModels(models: string, notes: string[] = []): string {
  let omittedHeaders = false;
  const safe = JSON.stringify(JSON.parse(models), (key, value: unknown) => {
    // Pi resolves custom headers just like keys, including literals and command indirections.
    if (key === "headers" && typeof value === "object" && value !== null) {
      omittedHeaders ||= Object.keys(value).length > 0;
      return undefined;
    }
    if (key === "baseUrl" && typeof value === "string") {
      const url = URL.parse(value);
      if (url !== null && (url.username || url.password || url.search)) {
        throw new Error("A provider or model URL includes user information or query parameters. Create its Box profile by hand to avoid copying a credential.");
      }
    }
    return value;
  }, 2);
  if (omittedHeaders) notes.push("Custom request headers are not copied. Review the profile before using a provider that requires them.");
  return safe + "\n";
}

function canonicalTarget(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    const parent = dirname(path);
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === path) throw error;
    return join(canonicalTarget(parent), basename(path));
  }
}

/** Derive exactly what a confirmed creation would write, without making any directories. */
function planProfile(input: GenerateProfileInput) {
  const home = resolve(input.home ?? homedir());
  const name = input.name ?? DEFAULT_PROFILE_NAME;
  const profilesDir = input.profilesDir ?? boxProfilesDir(home);
  const dir = join(profilesDir, name);
  const profileFile = join(dir, "profile.toml");

  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) {
    throw new Error(
      "refusing a profile name " + JSON.stringify(name) + ": use lowercase letters, digits and dashes, " +
        "because the name is also a directory under ~/.strands/box/profiles",
    );
  }
  if (existsSync(profileFile)) {
    throw new Error(
      "a profile already exists at " + profileFile + ". Pi Central generates a first-run profile ONCE " +
        "and never rewrites one: the file is yours. Open it to make any changes yourself.",
    );
  }

  const agentDir = input.agentDir ?? process.env["PI_CODING_AGENT_DIR"] ?? join(home, ".pi", "agent");
  // The SAME environment decides which routes are active and which providers are credentialed, and that
  // has to be one decision rather than two. A provider credentialed without a route is worse than absent:
  // pi resolves a model against its credentials, so the stand-in wins its fallback pick and the session
  // dies at the proxy with a 403 that names no host (measured — see `env` on ProjectionInput).
  const env = input.env ?? process.env;
  const projection = projectProviders({
    agentDir,
    env,
    ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
    ...(input.include === undefined ? {} : { include: input.include }),
  });

  const denyNotes = denyListsByFolder(home);
  /*
   * The folder-grouped deny notes are NOT copied into `notes` when they can travel as data.
   *
   * On the screen this was two renderings of one fact: a clean line ("~/.ssh: 5 files (…)") and then the same five
   * paths again as a paragraph. The data form is the better one, so the prose is only used by callers that have no
   * place to put a list — the profile's own generator, which writes it into the policy's leading comment.
   */
  const notes: string[] = [];
  /*
   * An empty SELECTION is not an empty host, and only the second is an error.
   *
   * This threw for both, so unticking the last provider in the review replaced the whole screen with a red
   * paragraph — including the checkboxes, which were the way back. That is the lock-out shape: the control that
   * undoes the mistake went away with the consequence of the mistake. The host question is answered separately,
   * below, from a projection made WITHOUT the selection.
   */
  const hostHasProviders = projectProviders({
    agentDir,
    env,
    ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
  }).providers.length > 0;
  /*
   * A HOST with no providers is a dead end, and it is the only one that belongs here.
   *
   * An empty SELECTION is a state of the review, not a failed request: the reader unticked the last box on a screen
   * they are still looking at. Throwing for it answered a question by deleting the screen that asked it — the
   * checkboxes and the way back went with it, and the reader was left with a paragraph and no controls. Twice
   * reported from use, both times as a lock-out, so the selection rule now lives in `selectionProblem`, which the
   * caller turns into a sentence BESIDE the checkboxes, and which refuses only the WRITE.
   */
  if (!hostHasProviders) {
    throw new Error(
      "no provider was found in " + agentDir + ", so a generated profile would start pi with none and " +
        "print 'No models available'. That is the defect the projection exists to close, so nothing was " +
        "written. Configure a provider in pi first, or write a profile by hand.",
    );
  }
  for (const provider of projection.providers) {
    if (provider.arrival === "pinned") {
      notes.push(
        provider.name + " is discovered by a pi extension at start-up, and a box filters that extension " +
          "out — so " + provider.modelCount + " models were pinned into models.json instead.",
      );
    }
    if (provider.arrival === "builtin") {
      notes.push("Pi already knows the model list for " + provider.name + ".");
    }
  }
  notes.push("Active routes read credentials through " + (input.secretScheme ?? "env") + "://. No credential value is written.");
  notes.push(
    "Three dev-server ports are granted inside the box (" +
      GENERATED_INGRESS.map((pair) => pair.workloadPort).join(", ") +
      "), reachable from this machine as " +
      GENERATED_INGRESS.map((pair) => "127.0.0.1:" + pair.listenPort).join(", ") +
      ". A session claims one by binding it.",
  );

  // Resolve the existing prefix without writing: Box sees /private/var where macOS exposes /var.
  const stateDir = canonicalTarget(resolve(input.stateDir ?? join(home, ".config", "pi-central")));
  const sourceDir = join(stateDir, "box", name);
  for (const target of [dir, sourceDir]) {
    if (existsSync(target)) throw new Error(`The directory ${target} already exists. Pi Central will not write into it.`);
  }
  const models = previewableModels(projection.models, notes);
  const routes = routesFor(projection, env);
  for (const route of routes) {
    if (!route.available) {
      /*
       * The same fact the provider row states, and it used to state it differently — and worse.
       *
       * The old wording said to "restart with the variable set", which is advice an operator whose key is in the login
       * keychain cannot take: the value is not in their shell to export (C23, and measured on the machine that
       * prompted this). The row already had it right, so the note says what the row says rather than inventing a
       * second, misleading instruction for the same situation.
       */
      notes.push(
        route.provider + ": route written but not active, because " + route.secretEnv + " was not set when Pi " +
          "Central started. The key may be in your login keychain, which a box cannot read. To activate it, set " +
          route.secretEnv + " in the environment Pi Central starts from, then review and enable the route in the " +
          "profile.",
      );
    }
  }

  const opensslConfig = input.opensslConfig ?? opensslConfigFor();
  if (opensslConfig !== undefined) {
    notes.push(
      "the profile grants read on " + opensslConfig + ", because this machine's node opens its TLS config " +
        "at startup and dies without it. An upstream fix belongs in @box/pi; until then it is generated.",
    );
  }

  // Which model a boxed session starts on. This is not a preference of Pi Central's, and it is not
  // cosmetic: the pack drops the operator's `defaultModel` and `enabledModels`, so a boxed pi falls back
  // to the FIRST model its provider declares. On this machine that was `grok-4.6`, which opencode lists
  // and does not serve, and the first real prompt answered
  //   400 {"type":"server_error","message":"Model grok-4.6 isn't included in OpenCode Go."}
  //
  // So the order is: what the operator already chose in `enabledModels`, restricted to a provider that
  // has an ACTIVE route and a model the projection carries; else nothing, and pi's own choice stands.
  // A model that is not in the projection is never written — naming one would be a guess, and a guess in
  // the key that decides whether a session can answer.
  const preferred = preferredModels(agentDir);
  let model: string | undefined;
  for (const route of routes) {
    if (!route.available) continue;
    const provider = projection.providers.find((p) => p.name === route.provider);
    if (provider === undefined) continue;
    const curated = preferred.get(route.provider) ?? [];
    const candidate = curated[0];
    if (candidate === undefined) continue;
    model = route.provider + "/" + candidate;
    notes.push(
      route.provider + " starts on " + candidate + ", the first model your pi settings list for it. The " +
        "pack drops enabledModels and defaultModel, so a boxed pi would otherwise take whatever model " +
        "the provider file lists first. Change it in this file's agent-args, or on the command line.",
    );
    break;
  }
  if (model === undefined) {
    const first = routes.find((route) => route.available);
    notes.push(
      first === undefined
        ? "No model was pinned because no provider route is active. The profile needs an active route before Pi can call a model."
        : first.provider + ": no model was pinned from your Pi settings. Pi will choose from the available models.",
    );
  }

  const text = profileDocument({
    name,
    home,
    projection,
    secretScheme: input.secretScheme ?? "env",
    sourceDir,
    env,
    ...(model === undefined ? {} : { model }),
    ...(opensslConfig === undefined ? {} : { opensslConfig }),
  });
  const policyFile = join(dir, "policy.dw");
  const policy = profilePolicy();
  const files = [
    [join(sourceDir, "models.json"), models],
    [join(sourceDir, "auth.json"), projection.auth],
    /*
     * What this projection was generated FROM, so a later refresh can only pick up what changed on disk.
     *
     * Written here rather than derived later because the environment this ran in is the one the
     * projection's route decisions belong to; a refresh run from a different shell would otherwise
     * silently re-decide which providers get a credential entry.
     */
    [join(sourceDir, "projection.json"), JSON.stringify({
      /*
       * The providers whose credential variable was available AT CREATION, so a later refresh can pick up
       * what changed on disk without re-deciding route activation from a different shell.
       *
       * NO TIMESTAMP HERE. These file contents are part of the approved fingerprint, and a `new Date()` in
       * one of them makes two calls to `planProfile` disagree a millisecond apart — measured: it turned
       * every confirmation into `The profile preview has changed`, because preview and create each compute
       * their own clock. The refresh writes `refreshedAt` afterwards, when there is no fingerprint to keep.
       */
      credentialProviders: routes.filter((route) => route.available).map((route) => route.provider),
      secretScheme: input.secretScheme ?? "env",
    }, null, 2) + "\n"],
    [policyFile, policy],
    [profileFile, text], // Publish the profile only after everything it refers to is in place.
  ] as const;
  /*
   * Every provider the host has, so the screen can OFFER the ones this preview left out.
   *
   * Recomputed without the selection rather than filtered back out of `projection`: the choice is among what the
   * host has, and a preview that only knew what it had already included could never widen. `blocked` is the same
   * measurement the routes use — a credential that is not in this server's environment — stated per provider so a
   * reader learns what to do instead of meeting a disabled row.
   */
  const allProviders = projectProviders({
    agentDir,
    env,
    ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
  }).providers.map<BoxProfilePreview["available"][number]>((provider) => ({
    name: provider.name,
    ...(provider.host === undefined ? {} : { host: provider.host }),
    modelCount: provider.modelCount,
    credential: provider.secretEnv,
    ...(credentialAvailable(provider.secretEnv, env) ? {} : {
      /*
       * TWO HONEST ANSWERS, and conflating them was a lie in both directions.
       *
       * Measured on an operator's machine: no `*_API_KEY` variable is exported anywhere, yet their own `pi` talks to
       * every provider, because `auth.json` stores each key as `!security find-generic-password …` and pi runs that
       * command on the host. A box cannot (C23), so this profile genuinely cannot reach the provider — but saying
       * "set the variable where Pi Central starts" was advice that could never be followed, since the value is in the
       * keychain and not in their shell.
       */
      blocked: provider.keychain === undefined
        ? "No credential is configured for this provider."
        : "Key in your login keychain. A box can’t run that lookup, so this needs " + provider.secretEnv + " instead.",
    }),
  }));

  const preview: BoxProfilePreview = {
    files: [profileFile, policyFile, files[0][0], files[1][0]],
    available: allProviders,
    providers: projection.providers.map((provider) => {
      const route = routes.find((candidate) => candidate.provider === provider.name);
      return {
        name: provider.name,
        ...(provider.host === undefined ? {} : { host: provider.host }),
        modelCount: provider.modelCount,
        route: route === undefined ? "unavailable" : route.available ? "active" : "inactive",
        ...(route === undefined ? {} : { credential: route.secretEnv }),
      };
    }),
    ...(model === undefined ? {} : { model }),
    notes,
    ...(denyNotes.uncovered.length === 0 ? {} : {
      unwritable: denyNotes.uncovered.map(({ folder, paths }) => ({ folder, paths })),
    }),
  };
  const generated: GeneratedProfile = { name, dir, profileFile, policyFile, sourceDir, providers: projection.providers, notes };
  return { generated, files, preview, fingerprint: createHash("sha256").update(JSON.stringify([preview, files])).digest("hex") };
}

/**
 * What stops this profile being written, as a sentence to show BESIDE the controls.
 *
 * Not an exception, because this is not a failure: the review is a screen the reader edits, and an empty selection is
 * a normal intermediate state of editing one. Returning the sentence keeps them on that screen with the checkboxes in
 * front of them, which is the only place the mistake can be undone.
 *
 * The two cases are different questions with different remedies, and saying so is the whole point:
 *
 *   - the HOST declares no providers → nothing on this screen can fix it; go and configure pi
 *   - the SELECTION is empty        → tick a box, right here
 */
export function selectionProblem(input: GenerateProfileInput): string | undefined {
  const home = input.home ?? homedir();
  const agentDir = input.agentDir ?? process.env["PI_CODING_AGENT_DIR"] ?? join(home, ".pi", "agent");
  const env = input.env ?? process.env;
  const hostHasProviders = projectProviders({
    agentDir, env,
    ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
  }).providers.length > 0;
  if (!hostHasProviders) {
    return "no provider was found in " + agentDir + ", so a generated profile would start pi with none and " +
      "print 'No models available'. That is the defect the projection exists to close. " +
      "Configure a provider in pi first, or write a profile by hand.";
  }
  const anySelected = projectProviders({
    agentDir, env,
    ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
    ...(input.include === undefined ? {} : { include: input.include }),
  }).providers.length > 0;
  return anySelected ? undefined : "Choose at least one provider. A profile with none would start pi with no models.";
}

export function previewProfile(input: GenerateProfileInput): { preview: BoxProfilePreview; fingerprint: string } {
  const { preview, fingerprint } = planProfile(input);
  /*
   * An empty selection is reported, never refused.
   *
   * The preview exists to answer "what would this write". Refusing to answer it is what removed the checkboxes and
   * locked the reader out; the sentence travels with the preview instead, and `generateProfile` is what finally
   * declines to write. A preview writes nothing, so there is nothing to protect here.
   */
  const problem = selectionProblem(input);
  return { preview: problem === undefined ? preview : { ...preview, problem }, fingerprint };
}

/** ADR-0021: reserve new directories and create new files exclusively; never replace operator files. */
export function generateProfile(input: GenerateProfileInput = {}, approvedFingerprint?: string): GeneratedProfile {
  // The only place an empty selection refuses anything: at the moment of writing. See `selectionProblem`.
  const problem = selectionProblem(input);
  if (problem !== undefined) throw new Error(problem + " Nothing was written.");
  const { generated, files, fingerprint } = planProfile(input);
  if (approvedFingerprint !== undefined && approvedFingerprint !== fingerprint) {
    throw new Error("The profile preview has changed. Review it again before creating the profile.");
  }

  const dirs: string[] = [];
  const written: string[] = [];
  try {
    for (const dir of [generated.dir, generated.sourceDir]) {
      mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
      mkdirSync(dir, { mode: 0o700 });
      dirs.push(dir);
    }
    for (const [path, content] of files) {
      const fd = openSync(path, "wx", 0o600);
      written.push(path);
      try { writeFileSync(fd, content); } finally { closeSync(fd); }
    }
  } catch (error) {
    // Remove only entries made by this attempt, never a pre-existing directory or its contents.
    for (const path of written.reverse()) {
      try { unlinkSync(path); } catch { /* best effort */ }
    }
    for (const dir of dirs.reverse()) {
      try { rmdirSync(dir); } catch { /* if no longer empty, leave it alone */ }
    }
    throw error;
  }
  return generated;
}
