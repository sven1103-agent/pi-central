/**
 * The dev-server ports a Box profile grants: read back, told to the session, and probed.
 *
 * Falsification for each property:
 *
 *   1. **Parsing.** Remove a `listen` or a `workload_port` from the fixture and the pair disappears — a row
 *      missing either number is skipped rather than completed with a guess.
 *   2. **The prompt is what the agent is told.** Delete the `--append-system-prompt` argument from
 *      `composePolicy` and the policy test fails; the wording names the bind as the claim, because that is
 *      how two sessions share one list without a coordinator.
 *   3. **The probe is a real bind.** Hold a port, probe it: it must come back in use. Return "free" for
 *      everything and test 4 below fails.
 *   4. **The generated profile declares the rows.** Drop them from `profileDocument` and the row count is 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEV_PORT_BAND,
  GENERATED_INGRESS,
  devPortPrompt,
  ingressPairsFrom,
  probeDevPorts,
  readIngressPairs,
} from "../src/box-dev-ports.ts";
import { profileDocument, profilePolicy } from "../src/box-profile-generate.ts";
import { projectProviders } from "../src/box-agent-projection.ts";

const dir = mkdtempSync(join(tmpdir(), "pi-central-dev-ports-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));

const PROFILE = `
packs = ["@box/pi"]

[profile]
name = "example"

[[storage.files]]
source = "/tmp/x"
target = "agent/x"

[[agent.ingress]]
listen        = "127.0.0.1:47990"
workload_port = 3140

# a comment between rows
[[agent.ingress]]
listen = "127.0.0.1:47991"
workload_port = 3141

[[agent.ingress]]
listen = "127.0.0.1:47999"
`;

test("reads every [[agent.ingress]] row that carries both a relay and a workload port", () => {
  const pairs = ingressPairsFrom(PROFILE);
  assert.deepEqual(pairs, [
    { listenPort: 47990, workloadPort: 3140 },
    { listenPort: 47991, workloadPort: 3141 },
  ]);
});

test("a profile with no ingress row reads as no ports, not as an error", () => {
  assert.deepEqual(ingressPairsFrom('packs = ["@box/pi"]\n[profile]\nname = "x"\n'), []);
});

test("an unreadable profile is distinguished from one with no ports", () => {
  assert.deepEqual(readIngressPairs(join(dir, "does-not-exist.toml")), { pairs: [], unreadable: true });
  const file = join(dir, "profile.toml");
  writeFileSync(file, PROFILE);
  assert.equal(readIngressPairs(file).unreadable, false);
});

test("the prompt names the workload ports in order and says the bind is the claim", () => {
  const prompt = devPortPrompt(GENERATED_INGRESS);
  for (const pair of GENERATED_INGRESS) {
    assert.ok(prompt.includes(String(pair.workloadPort)), "names workload port " + pair.workloadPort);
    assert.ok(prompt.includes("http://127.0.0.1:" + pair.workloadPort), "names the in-box URL");
  }
  assert.match(prompt, /EADDRINUSE/);
  assert.ok(prompt.indexOf("3140") < prompt.indexOf("3141"), "keeps the declared order");
});

test("the generated profile declares the ingress rows and the loopback permits for their band", () => {
  const agentDir = join(dir, "pi-env");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        litellm: {
          baseUrl: "https://example.invalid/v1",
          api: "openai-completions",
          apiKey: "$LITELLM_KEY",
          models: [{ id: "m1" }],
        },
      },
    }),
  );
  const projection = projectProviders({ agentDir, env: { LITELLM_KEY: "x" } });
  const text = profileDocument({
    name: "generated",
    home: dir,
    projection,
    secretScheme: "env",
    sourceDir: join(dir, "projection"),
    env: { LITELLM_KEY: "x" },
  });
  const declared = ingressPairsFrom(text);
  assert.deepEqual(declared, GENERATED_INGRESS);
  for (const pair of GENERATED_INGRESS) {
    assert.ok(pair.workloadPort >= DEV_PORT_BAND.from && pair.workloadPort <= DEV_PORT_BAND.to);
  }

  const policy = profilePolicy();
  assert.match(policy, /net:connect/);
  assert.match(policy, /http:request/);
  assert.ok(policy.includes("context.input.port >= " + DEV_PORT_BAND.from));
  assert.ok(policy.includes("context.input.port <= " + DEV_PORT_BAND.to));
});

test("the probe reports a held port as in use and a free one as free", async () => {
  const held = createServer();
  await new Promise<void>((resolve) => held.listen({ port: 0, host: "127.0.0.1" }, () => resolve()));
  const address = held.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  assert.ok(port > 0);

  const freePort = DEV_PORT_BAND.from + 90; // 3190, inside the generated band and not a declared port
  const inUse = await probeDevPorts([port, freePort]);
  held.close();
  assert.ok(inUse.includes(port), "the held port is reported in use");
  assert.ok(!inUse.includes(freePort), "the free port is not");
});
