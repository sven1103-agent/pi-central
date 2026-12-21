/**
 * The UI fixtures speak the wire, or they are a review of the wrong page.
 *
 * A fixture that sends a `kind` the store does not handle renders an app that simply ignores it — the
 * shell looks fine and the state under review is missing. That is the failure this guards: it is
 * invisible in a screenshot and obvious here.
 *
 * Falsification: change `PROTOCOL` to a neighbour, or rename one `kind`, and watch the named test fail.
 * Comments are stripped before any kind is read, because a doc comment naming `snapshot` has satisfied a
 * text-scan assertion in this repository before.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PROTOCOL, STATES, scenario } from "./ui-fixture.mjs";
import { seedTranscript } from "../packages/ui/src/transcript.ts";

const envelopes = readFileSync(new URL("../packages/protocol/src/envelopes.ts", import.meta.url), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

test("the fixtures announce the protocol version this UI speaks", () => {
  const declared = /export const PROTOCOL_VERSION = (\d+) as const/.exec(envelopes);
  assert.ok(declared, "PROTOCOL_VERSION must be declared in envelopes.ts");
  assert.equal(
    PROTOCOL,
    Number(declared[1]),
    "scripts/ui-fixture.mjs must track PROTOCOL_VERSION, or the UI renders its skew message instead of the fixture",
  );
});

test("every event a fixture sends is an Event kind the protocol declares", () => {
  // The `Event` union is the only place a server→client kind is declared. `hello` is not one of them and
  // is sent by the Playwright script rather than by a fixture, which is why it is absent here.
  const declared = new Set([...envelopes.matchAll(/\|\s*\{\s*kind:\s*"([a-zA-Z]+)"/g)].map((match) => match[1]));
  assert.ok(declared.size > 20, `expected the Event union to declare many kinds, found ${declared.size}`);

  for (const [name, make] of Object.entries(STATES)) {
    const { events } = make();
    assert.ok(events.length > 0, `${name} must send at least a snapshot`);
    for (const event of events) {
      assert.ok(
        declared.has(event.kind),
        `${name} sends kind ${JSON.stringify(event.kind)}, which the protocol does not declare — the store ignores it silently`,
      );
    }
    assert.equal(events[0].kind, "snapshot", `${name} must start with a snapshot, or the shell never renders`);
  }
});

test("a state that needs a session says so, and the empty state does not", () => {
  assert.deepEqual(scenario("empty").events[0].live, []);
  assert.equal(scenario("conversation").events[0].live.length, 1);
  assert.equal(scenario("starting").events[0].live[0].state, "starting", "the startup review must exercise the loader, not the idle prompt");
});

test("the conversation fixture becomes real turns in the UI's transcript reducer", () => {
  // A fixture with the right event kind can still be wrong inside its payload. The old wrapper around
  // each message produced two empty assistant turns, so a screenshot showed no conversation at all.
  const event = scenario("conversation").events.find((candidate) => candidate.kind === "transcript");
  const transcript = seedTranscript(event.messages);
  assert.equal(transcript.messages.length, 2);
  assert.equal(transcript.messages[0].role, "user");
  assert.ok(
    transcript.messages[0].blocks.some((block) => block.kind === "text" && block.text.includes("Refine the rail spacing")),
    "the first prompt must survive the fixture-to-reducer path",
  );
  assert.equal(transcript.messages[1].role, "assistant");
});

test("an unknown state throws instead of sending an empty fixture", () => {
  assert.throws(() => scenario("conversatoin"), /unknown UI fixture state/);
});
