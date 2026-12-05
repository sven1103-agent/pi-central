/**
 * The provider projection a boxed pi needs, and the profile shape that carries it (C23, issue #310).
 *
 * ## What this test is evidence about
 *
 * The handover records the measurement the whole slice rests on: `@box/pi` copies `AGENTS.md`, `skills`,
 * `prompts`, `themes`, `keybindings.json` and a filtered `settings.json` into the box's own agent
 * directory, and copies **neither `models.json` nor `auth.json`** — `grep -c` on the pack returns 0 for
 * both. A boxed agent therefore starts with no provider and prints "No models available".
 *
 * So the shape is checked here in three places, each one able to fail on its own:
 *
 *   1. **The projection.** Every provider the host declares is reachable in the box, by the route it
 *      actually arrives by: declared with models, built into pi, or pinned by hand.
 *   2. **No secret.** Every credential in both files is the stand-in, and the real key never appears — the
 *      property the profile's denies exist to keep.
 *   3. **The profile.** It names the pack, the storage directory, both rows, and a route per provider.
 *
 * The falsification for the load-bearing ones is written beside them, because a test that passes either way
 * is not evidence.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { boxOracleEnv } from "./box-oracle-env.ts";
import {
  BOX_AGENT_PACK,
  BOX_POLICY_FILE,
  BOX_PROJECTION_TOKEN,
  boxBackend,
  makeBoxBackend,
  type BoxConfinement,
  type BoxProfileUse,
} from "../src/box-backend.ts";
import {
  BOX_KEY_STANDIN,
  parseCapturedModels,
  projectProviders,
  renderRoutes,
  routesFor,
} from "../src/box-agent-projection.ts";

const dir = mkdtempSync(join(tmpdir(), "pi-central-projection-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));

/**
 * A host agent directory with the three shapes of provider in it.
 *
 * Written as FILES rather than as objects, because the module reads files and a fixture that skipped that
 * step would be testing a parser the product does not have. The numbers are the ones measured on the
 * operator's machine, which is why they are recognisable: 26 declared models, openrouter built into pi, and
 * a `litellm` that only an extension could discover.
 */
function agentDir(name: string): string {
  const root = join(dir, name);
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(root, "models.json"),
    JSON.stringify({
      providers: {
        "opencode-go-private": {
          name: "OpenCode Go",
          baseUrl: "https://opencode.ai/zen/go/v1",
          api: "openai-completions",
          authHeader: true,
          apiKey: "$OPENCODE_GO_PRIVATE_API_KEY",
          models: Array.from({ length: 26 }, (_, index) => ({ id: "m" + index })),
        },
        litellm: { modelOverrides: {} },
      },
    }),
  );
  writeFileSync(
    join(root, "auth.json"),
    JSON.stringify({
      openrouter: { type: "api_key", key: "!security find-generic-password -s openrouter" },
      "opencode-go-private": { type: "api_key", key: "sk-real-do-not-copy" },
    }),
  );
  writeFileSync(
    join(root, "settings.json"),
    JSON.stringify({
      defaultProvider: "litellm",
      defaultModel: "deepseek-ai/DeepSeek-V4.1-Flash-1017",
      "litellm-autodiscover": { baseUrl: "http://127.0.0.1:4000" },
    }),
  );
  return root;
}

const HOST = agentDir("host");
const PINNED = parseCapturedModels("litellm|deepseek-ai/DeepSeek-V4.1-Flash-1017|200K\nlitellm|gpt-4o-mini");

const workdir = join(dir, "project");
mkdirSync(workdir, { recursive: true });

const permit = (path: string) => ({
  effect: "permit" as const,
  operations: ["read", "write"] as const,
  target: { kind: "literal" as const, path },
});

/** Is Box on PATH? Asked once, so a skip is a statement rather than a silent pass. */
const hasBox = ((): boolean => {
  try {
    execFileSync("box", ["--version"], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
})();

const render = (use: BoxProfileUse, projection: { agentDir: string } | undefined): BoxConfinement =>
  makeBoxBackend("node", {
    use,
    ...(projection === undefined ? {} : { agent: { projection } }),
  }).confine({ workdir: join(dir, "project"), home: "/home/u", rules: [] }) as BoxConfinement;


/**
 * A profile in the AGENT shape, staged where Box will accept it.
 *
 * Two refusals decide this shape, and the first one was found by writing this test:
 *
 *   1. **A profile may not sit in a directory the agent can write**, unless it is in that project's
 *      `.box` folder. Measured: "…/s1.toml is in the project … which the agent can write; keep the
 *      profile and its policy files outside the project, or in its `.box` folder". So the profile is
 *      copied into `<outer>/.box/` and Box is pointed at it there.
 *   2. **A `[[storage.files]]` source may not be missing.** The agent shape's rows point at the files
 *      `materialize` wrote, by absolute path, so those stay where they are and only the profile moves.
 *
 * Returns the directory to run Box in, with the profile at `.box/profile.toml`.
 */
function stageAgent(projection: { readonly agentDir: string }): string {
  const backend = makeBoxBackend("node", { use: "agent", agent: { projection } });
  const state = mkdtempSync(join(dir, "agent-state-"));
  const rendered = backend.confine({ workdir, home: homedir(), rules: [permit(workdir)] });
  const file = backend.materialize(rendered, state, "s1");
  const outer = mkdtempSync(join(dir, "agent-outer-"));
  mkdirSync(join(outer, ".box"), { recursive: true });
  cpSync(file, join(outer, ".box", "profile.toml"));
  cpSync(join(state, BOX_POLICY_FILE), join(outer, ".box", BOX_POLICY_FILE));
  return outer;
}

/** A host agent directory with one declared provider and one that exists only in auth.json. */
function hostAgentDir(): string {
  const root = mkdtempSync(join(dir, "host-agent-"));
  writeFileSync(
    join(root, "models.json"),
    JSON.stringify({
      providers: {
        "opencode-go-private": {
          baseUrl: "https://opencode.ai/zen/go/v1",
          api: "openai-completions",
          apiKey: "$OPENCODE_GO_PRIVATE_API_KEY",
          models: [{ id: "m1" }, { id: "m2" }],
        },
      },
    }),
  );
  writeFileSync(join(root, "auth.json"), JSON.stringify({ openrouter: { type: "api_key", key: "!security x" } }));
  return root;
}

test("Box ACCEPTS the AGENT profile — the pack, its grants, and the projected providers", { skip: !hasBox }, () => {
  // THE test this slice was missing, and the reason it was missing is worth recording: the check above
  // renders through `boxBackend`, which is the CONFINED shape (packs = []), so a green suite said nothing
  // about the shape that actually runs pi. This one renders the agent shape and hands it to Box.
  //
  // Falsified three ways, each of which makes Box refuse the profile rather than this test guessing:
  //   - drop the [agent] command        -> "missing field `command` in `agent`"
  //   - drop [storage] directories      -> the [[storage.files]] target names an undeclared directory
  //   - drop a [[storage.files]] row    -> pi starts with no provider, which Box cannot see; that half is
  //                                        asserted in box-agent-projection.test.ts instead
  const outer = stageAgent({ agentDir: hostAgentDir() });
  const args = ["profile", "show", ".box/profile.toml"];
  const env = boxOracleEnv(join(dir, "box-oracle"));
  const summary = execFileSync("box", args, { cwd: outer, encoding: "utf8", env });
  assert.match(summary, /Resolves for this directory/);

  // The routes are only printed under --full, which is where Box compiles what a profile DECLARED into
  // policy. Asking for the summary and asserting the hosts would have failed against a profile Box had
  // accepted, which is the "a probe that masks a value cannot measure it" shape in a different costume.
  const full = execFileSync("box", [...args, "--full"], { cwd: outer, encoding: "utf8", env });
  // Measured: a route whose credential variable is UNSET aborts the whole run, so an unavailable route is
  // written as a comment and never compiles into a permit. The fixture has no OPENCODE_GO_PRIVATE_API_KEY,
  // so what must appear here is the record of it, not the route.
  // Both providers are in the fixture and neither variable is set for this run, so BOTH routes are
  // inactive — which is the state that used to abort the whole session with "credential setup failed".
  //
  // The record is asserted on the FILE, not on Box's output: `--full` prints the resolved configuration,
  // and a commented-out line is not configuration, so it does not survive. Asserting it there would have
  // been a test of Box's comment handling rather than of this renderer.
  const written = readFileSync(join(outer, ".box", "profile.toml"), "utf8");
  assert.match(written, /route NOT active/);
  assert.ok(
    !/route_opencode-go-private_connect/.test(full),
    "an unavailable route must not compile into a permit, or Box fails the run on it",
  );
});

// --- 1. The projection ----------------------------------------------------------------------------

test("every provider the host declares is projected, by each of the three ways one arrives", () => {
  // The failure this replaces is a projection built from models.json alone: openrouter has no entry there
  // and its models are carried by pi, so it would disappear from the picker with no error anywhere.
  const projection = projectProviders({ agentDir: HOST, pinned: PINNED });
  const byName = new Map(projection.providers.map((provider) => [provider.name, provider]));

  assert.deepEqual([...byName.keys()].sort(), ["litellm", "opencode-go-private", "openrouter"]);
  assert.equal(byName.get("opencode-go-private")?.arrival, "declared");
  assert.equal(byName.get("opencode-go-private")?.modelCount, 26);
  assert.equal(byName.get("opencode-go-private")?.host, "opencode.ai");
  assert.equal(byName.get("openrouter")?.arrival, "builtin");
  assert.equal(byName.get("openrouter")?.host, "openrouter.ai");
  assert.equal(byName.get("litellm")?.arrival, "pinned");
  assert.equal(byName.get("litellm")?.modelCount, 2);
});

test("a provider discovered by an extension is pinned WITH api, because without it there are no models", () => {
  // Measured: a hand-declared provider with no "api" reports no models at all. One missing field, and it
  // reads as a provider problem rather than as a missing key — so the field is asserted, not assumed.
  const models = JSON.parse(projectProviders({ agentDir: HOST, pinned: PINNED }).models) as {
    providers: Record<string, Record<string, unknown>>;
  };
  const litellm = models.providers["litellm"];
  assert.equal(litellm?.["api"], "openai-completions");
  assert.deepEqual(litellm?.["models"], [
    { id: "deepseek-ai/DeepSeek-V4.1-Flash-1017", contextWindow: 200_000 },
    { id: "gpt-4o-mini" },
  ]);
  // The baseUrl comes from settings.json, because the extension is what reads it there. Its trailing slash
  // is removed, so a request is not sent to //v1/models.
  assert.equal(litellm?.["baseUrl"], "http://127.0.0.1:4000");
});

test("a provider with no pinned models and no extension is left out rather than projected empty", () => {
  // An entry with no models is an entry pi reports as broken. The omission is what the handover says to do
  // instead, so it is asserted: the projection without the capture has no litellm at all.
  const projection = projectProviders({ agentDir: HOST });
  assert.deepEqual(projection.providers.map((p) => p.name).sort(), ["opencode-go-private", "openrouter"]);
});

test("no secret from either host file reaches the projection", () => {
  // THE property the profile's denies exist to keep, one layer along: the box must not hold a credential.
  // Falsified by copying the entry instead of replacing apiKey — the literal key below then appears.
  const projection = projectProviders({ agentDir: HOST, pinned: PINNED });
  const files = projection.models + projection.auth;
  assert.ok(!files.includes("sk-real-do-not-copy"), "a literal host key must never be projected");
  assert.ok(!files.includes("!security"), "a host command cannot run in a box and reports 0 models");

  // Every provider names its variable in BOTH files — not only in models.json. pi reads auth.json FIRST,
  // and an entry with an EMPTY key suppresses models.json entirely: measured, 0 models instead of 26.
  //
  // The value is pi's `$NAME` interpolation, and this assertion used to demand a literal instead. That
  // was the defect: a literal is a value pi SENDS, and a route's `secret.inject` defaults to `phantom`,
  // so the gateway adds the credential *only to a request carrying its placeholder* and refuses every
  // other request to the destination with `403 blocked by egress control`. Box's egress docs state both
  // halves; `--list-models` never noticed because it makes no request at all.
  const auth = JSON.parse(projection.auth) as Record<string, { key: string }>;
  for (const provider of projection.providers) {
    assert.equal(
      auth[provider.name]?.key,
      "$" + provider.secretEnv,
      provider.name + " must name its variable, not carry a value",
    );
  }
  const models = JSON.parse(projection.models) as { providers: Record<string, { apiKey?: string }> };
  assert.equal(models.providers["opencode-go-private"]?.apiKey, "$OPENCODE_GO_PRIVATE_API_KEY");

  // And the placeholder is never written as a value anywhere, in either file.
  assert.ok(!files.includes(BOX_KEY_STANDIN), "a literal placeholder is a request the gateway refuses");
});

test("an absent models.json is an empty projection, not a throw", () => {
  // A host with no provider file must not make a session unable to start: it starts and says no models,
  // which is a report. Throwing here would turn a configuration gap into a crash in the renderer.
  const empty = join(dir, "empty");
  mkdirSync(empty, { recursive: true });
  const projection = projectProviders({ agentDir: empty });
  assert.deepEqual(projection.providers, []);
  assert.deepEqual(JSON.parse(projection.models), { providers: {} });
  assert.equal(projection.auth.trim(), "{}");
});

test("captured rows are one pipe apart, and a two-pipe row is refused rather than guessed at", () => {
  // provider||model puts the model id in a context column and every row is dropped — a defect this
  // repository has already paid for. So a row with an empty first field contributes nothing.
  assert.deepEqual(parseCapturedModels("litellm||gpt-4o"), {});
  assert.deepEqual(parseCapturedModels("litellm|gpt-4o"), { litellm: [{ id: "gpt-4o" }] });
  assert.deepEqual(parseCapturedModels("litellm|gpt-4o|128k"), {
    litellm: [{ id: "gpt-4o", contextWindow: 128_000 }],
  });
});

// --- 2. The routes --------------------------------------------------------------------------------

test("one route per provider, so a host that goes down mid-session has a replacement", () => {
  // Pinning one provider at start-up locks the session to it, which the handover records as a session
  // failure. The routes are what put every provider in the picker.
  const routes = routesFor(projectProviders({ agentDir: HOST, pinned: PINNED }), {
    OPENCODE_GO_PRIVATE_API_KEY: "x",
    OPENROUTER_API_KEY: "x",
  });
  assert.deepEqual(
    routes.map((route) => [route.provider, route.destination]),
    [
      ["opencode-go-private", "opencode.ai"],
      ["litellm", "127.0.0.1"],
      ["openrouter", "openrouter.ai"],
    ],
  );
});

test("a route's secret reference defaults to env, the one scheme that names no host program", () => {
  // C22: a profile Pi Central renders cannot name a program that runs outside the box, so a vault-backed
  // scheme in a rendered default would produce a profile that refuses to load on every machine.
  const text = renderRoutes(routesFor(projectProviders({ agentDir: HOST, pinned: PINNED })));
  assert.match(text, /\[egress\.openrouter\]/);
  assert.match(text, /secret\.ref   = "env:\/\/OPENROUTER_API_KEY"/);
  assert.match(text, /secret\.env   = "OPENROUTER_API_KEY"/);
});

// --- 3. The profile -------------------------------------------------------------------------------

test("an agent profile names the pack, the storage directory and both provider rows", () => {
  // Falsified by removing either [[storage.files]] row: the boxed pi then starts with no provider and
  // prints "No models available", which is the whole defect this slice closes.
  const rendered = render("agent", { agentDir: HOST });
  assert.ok(rendered.text.includes('packs = ["' + BOX_AGENT_PACK + '"]'));
  assert.match(rendered.text, /\[storage\][\s\S]*directories = \["agent"\]/);
  // Counted as TABLE HEADERS, not as substrings: the [storage] comment mentions [[storage.files]] to say
  // what the directory declaration is for, and a substring count would call that a third row.
  assert.deepEqual(rendered.text.match(/^\[\[storage\.files\]\]$/gm)?.length, 2, "both rows must be present");
  assert.match(rendered.text, /target = "agent\/models\.json"/);
  assert.match(rendered.text, /target = "agent\/auth\.json"/);
  // sync = true on both: an ordinary copy is taken ONCE, so a provider change would otherwise keep the
  // first run's file and pi would report the new model as missing, silently.
  assert.equal(rendered.text.split("sync   = true").length - 1, 2);
  assert.ok(rendered.routes.length >= 2);
});

test("an agent profile names NO [agent] command, because the pack compiles one", () => {
  // This assertion was the opposite until Box was actually asked. Measured against box 0.3.1, twice:
  //
  //   command = ["pi"]                  -> accepted, and pi is then run with NO arguments: the pack's
  //                                        [run] is the thing that adds cli.js, box-shell.ts and the
  //                                        run's own profile path, and a profile command replaces it
  //   command = ["pi", "${{ root }}/cli.js"] -> REFUSED: agent.command.0 = "pi" is not an absolute path
  //
  // So silence is the correct answer here, and the falsification is that adding either spelling back
  // breaks this test — the second by making the profile unloadable.
  const rendered = render("agent", { agentDir: HOST });
  assert.ok(!/\[agent\]\n[\s\S]*?^command = /m.test(rendered.text), "an agent profile must not name a command");
  assert.match(rendered.text, /\[agent\.filesystem\]/);
});

test("the confined shape is unchanged: no pack, its own command, and no projection", () => {
  // The spike ported this shape and its measurements depend on it. A backend that silently became the agent
  // shape would change what every existing rendered profile means.
  const rendered = render("confined", { agentDir: HOST });
  assert.ok(rendered.text.includes("packs = []"));
  assert.match(rendered.text, /command = \["node"\]/);
  assert.ok(!rendered.text.includes("[[storage.files]]"));
  assert.equal(rendered.projection, undefined);
  assert.deepEqual(rendered.routes, []);
});

test("an agent profile with no projection SAYS the session will have no models", () => {
  // A caller's omission is stated where a reader will see it, rather than discovered as an empty picker.
  const rendered = render("agent", undefined);
  assert.match(rendered.text, /NO PROVIDER PROJECTION/);
  assert.match(rendered.text, /No models available/);
  assert.equal(rendered.projection, undefined);
});

// --- 4. materialize -------------------------------------------------------------------------------

test("materialize writes both provider files beside the profile and points the rows at them", () => {
  // The rows point at host files, so a row whose source does not exist fails the run. This is what makes
  // the source exist, and the answer is an absolute path because that is the shape measured to work.
  const state = join(dir, "state");
  const backend = makeBoxBackend("node", { use: "agent", agent: { projection: { agentDir: HOST } } });
  const rendered = backend.confine({ workdir: join(dir, "project"), home: "/home/u", rules: [] });
  const file = backend.materialize(rendered, state, "s1");

  const sources = join(state, "s1.d");
  assert.deepEqual(readdirSync(sources).sort(), ["auth.json", "models.json"]);
  assert.equal(statSync(join(sources, "auth.json")).mode & 0o777, 0o600);
  assert.equal(statSync(join(sources, "models.json")).mode & 0o777, 0o600);

  const text = readFileSync(file, "utf8");
  assert.ok(!text.includes(BOX_PROJECTION_TOKEN), "the token must be replaced, never written out");
  assert.ok(text.includes('source = "' + sources + '/models.json"'));
  assert.ok(text.includes('source = "' + sources + '/auth.json"'));
});

test("two sessions in one state directory do not overwrite each other's provider files", () => {
  // The folder is suffixed with the id for this reason: an unsuffixed name would make the second session's
  // compose silently reuse the first's models, which is the class of defect sync already exists for.
  const state = join(dir, "state-shared");
  const backend = makeBoxBackend("node", { use: "agent", agent: { projection: { agentDir: HOST } } });
  const rendered = backend.confine({ workdir: join(dir, "project"), home: "/home/u", rules: [] });
  backend.materialize(rendered, state, "s1");
  backend.materialize(rendered, state, "s2");
  assert.deepEqual(readdirSync(state).filter((entry) => entry.endsWith(".d")).sort(), ["s1.d", "s2.d"]);
});

test("an AVAILABLE route compiles into a connect and a request permit", () => {
  // The other half of the pair above: when the variable IS present, the route is written and Box expands
  // it. Held as a shape test rather than a Box one so it runs everywhere — the permits themselves are
  // asserted against the real binary by the generated-profile test.
  // Only the provider whose variable is set: openrouter is in HOST's auth.json and is legitimately
  // inactive here, so the assertion is about THIS route's own lines, not about the absence of the marker
  // anywhere in the text.
  const routes = routesFor(projectProviders({ agentDir: HOST }), { OPENCODE_GO_PRIVATE_API_KEY: "x" });
  const byName = new Map(routes.map((route) => [route.provider, route]));
  assert.equal(byName.get("opencode-go-private")?.available, true);
  assert.equal(byName.get("openrouter")?.available, false);

  const text = renderRoutes(routes);
  assert.match(text, /^\[egress\.opencode-go-private\]$/m, "an available route is written as a table");
  assert.match(text, /secret\.ref   = "env:\/\/OPENCODE_GO_PRIVATE_API_KEY"/);
  assert.match(text, /^# \[egress\.openrouter\]$/m, "an unavailable route is kept, commented out");
});

test("a provider whose route is NOT active holds no credential, because pi would pick it", () => {
  // THE test that would have caught the 403, and the reason no test did: every assertion about the
  // projection asked what it CONTAINS, never what it grants. A credential is not content — it is what pi
  // resolves a model against.
  //
  // Measured on box 0.3.3: pi resolves in four steps, and step 3 is "the first provider in the built-in
  // defaultModelPerProvider map that has credentials, else the first available". openrouter is in that
  // map and opencode-go-private is not, so a stand-in riding on an unrouted openrouter WINS the pick.
  // The session then reaches openrouter.ai, finds no route, and the box's proxy answers
  //    Proxy response (403) !== 200 when HTTP Tunneling (UND_ERR_ABORTED)
  // naming no host. Two agent directories were built by hand to prove it: with both providers
  // credentialed pi dialled 18082 (openrouter), with only the routed one it dialled 18081 (opencode).
  //
  // So the projection and the routes must be decided by ONE environment. This test is the pair:
  const host = hostAgentDir();

  const inactive = projectProviders({ agentDir: host, env: {} });
  const inactiveAuth = JSON.parse(inactive.auth) as Record<string, unknown>;
  assert.equal(
    inactiveAuth["openrouter"],
    undefined,
    "openrouter's route is not active, so it must hold NO credential — pi would resolve its " +
      "fallback to openrouter and walk into the box proxy with a 403 that names no host",
  );

  // And its models are still declared: a model list is not a claim about reachability, so dropping them
  // would hide that the profile is one route short rather than one provider short.
  const inactiveModels = JSON.parse(inactive.models) as { providers: Record<string, unknown> };
  assert.ok(inactiveModels.providers["opencode-go-private"], "the unrouted provider keeps its models");

  // When its variable IS set, the route is active and the credential appears — the same rule, other way.
  const active = projectProviders({ agentDir: host, env: { OPENROUTER_API_KEY: "x" } });
  const activeAuth = JSON.parse(active.auth) as Record<string, unknown>;
  assert.deepEqual(
    Object.keys(activeAuth),
    ["openrouter"],
    "only the provider whose route is active is credentialed",
  );

  // Absent env means "credential everything", which is what a status screen asks and what the shape test
  // above asserts. Stated here so the two behaviours cannot silently collapse into one.
  const both = projectProviders({ agentDir: host });
  assert.deepEqual(
    Object.keys(JSON.parse(both.auth) as object).sort(),
    ["opencode-go-private", "openrouter"],
    "with no environment given, every provider is credentialed — the status-screen answer",
  );
});

test("the confined shape writes no provider files, so it leaves nothing behind it did not have before", () => {
  const state = join(dir, "state-confined");
  boxBackend.materialize(render("confined", undefined), state, "s1");
  assert.deepEqual(readdirSync(state).sort(), ["pi-central-policy.dw", "s1.toml"]);
});

test("the agent shape is still deterministic, so two renders of one session are diffable", () => {
  assert.equal(render("agent", { agentDir: HOST }).text, render("agent", { agentDir: HOST }).text);
});
