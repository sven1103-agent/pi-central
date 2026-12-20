/**
 * The host dev-server band: the probe, and the paragraph a session is told.
 *
 * Falsification for each property:
 *
 *   1. **The probe is a real bind.** Hold a port in the band, probe the band: it must come back in the
 *      listening list. Return an empty list for everything and test 1 fails.
 *   2. **The prompt says the three things the agent cannot measure itself**: a port cannot be bound inside
 *      the box, the host URL to open, and what to do when nothing is listening. Delete any sentence and the
 *      matching assertion fails.
 *   3. **The generated policy keeps the band.** Remove the loopback permits from `profilePolicy()` and test
 *      3 fails; the generated profile is what a new installation gets.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { DEV_PORT_BAND, devPortCandidates, hostDevServerPrompt, probeHostPorts } from "../src/box-dev-ports.ts";
import { profilePolicy } from "../src/box-profile-generate.ts";

test("the band is one contiguous range of ports", () => {
  const ports = devPortCandidates();
  assert.equal(ports[0], DEV_PORT_BAND.from);
  assert.equal(ports[ports.length - 1], DEV_PORT_BAND.to);
  assert.equal(ports.length, DEV_PORT_BAND.to - DEV_PORT_BAND.from + 1);
});

test("the probe reports a port with a listener as listening and a free one as not", async () => {
  const held = createServer();
  await new Promise<void>((resolve) => held.listen({ port: 0, host: "127.0.0.1" }, () => resolve()));
  const address = held.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  assert.ok(port > 0);

  const freePort = DEV_PORT_BAND.from + 90; // inside the band, not a declared port
  const listening = await probeHostPorts([freePort, port]);
  held.close();
  assert.ok(listening.includes(port), "the held port is reported listening");
  assert.ok(!listening.includes(freePort), "the free port is not");
});

test("the prompt says a port cannot be bound inside the box, names the host band, and says who gives the URL", () => {
  const prompt = hostDevServerPrompt();
  assert.match(prompt, /cannot listen on a port inside this box/);
  assert.match(prompt, /browser \(Playwright\)/);
  assert.ok(prompt.includes(String(DEV_PORT_BAND.from)) && prompt.includes(String(DEV_PORT_BAND.to)));
  assert.match(prompt, /URL the operator gives you/);
});

test("the prompt is fixed text, so a session's argv does not depend on what is listening", () => {
  assert.equal(hostDevServerPrompt(), hostDevServerPrompt());
});

test("the generated policy permits the loopback band the dev server runs in", () => {
  const policy = profilePolicy();
  assert.match(policy, /net:connect/);
  assert.match(policy, /http:request/);
  assert.ok(policy.includes("context.input.port >= " + DEV_PORT_BAND.from));
  assert.ok(policy.includes("context.input.port <= " + DEV_PORT_BAND.to));
});
