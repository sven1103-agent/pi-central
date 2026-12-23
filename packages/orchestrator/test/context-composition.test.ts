/**
 * The estimated context composition (system prompt / tools / conversation).
 *
 * These tests pin the two claims the hover card makes: the parts are derived from Pi's projected messages
 * (system prompt, active tool declarations, conversation), and they are scaled to the total the meter shows.
 * Pi exposes only the total over RPC, so every part carries `estimated: true`; nothing here should ever be
 * presented as three separately measured counts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { contextCompositionFor, estimateContextParts } from "../src/context-composition.ts";

const system = {
  role: "system",
  content: "You are helpful. ".repeat(40),
  sections: { tools: "Use the available tools.".repeat(20) },
  toolsAdded: [
    { name: "bash", description: "Run a command", parameters: { type: "object" } },
    { name: "read", description: "Read a file", parameters: { type: "object" } },
  ],
};
const messages = [
  system,
  { role: "user", content: "Hello there" },
  { role: "assistant", content: [{ type: "text", text: "Hi." }] },
];

test("the parts separate system prompt, active tools, and conversation", () => {
  const parts = estimateContextParts(messages);
  assert.ok(parts.systemPrompt > 0, "the system prompt is counted");
  assert.ok(parts.tools > 0, "the tool declarations are counted");
  assert.ok(parts.conversation > 0, "the conversation is counted");
  const withToolChange = estimateContextParts([
    ...messages,
    { role: "system", content: "", toolsRemoved: [{ name: "bash" }] },
  ]);
  assert.ok(withToolChange.tools < parts.tools, "a removed declaration stops counting");
});

test("the scaled composition always sums to Pi's reported total", () => {
  const composition = contextCompositionFor(messages, 1000);
  assert.equal(composition.estimated, true);
  assert.equal(composition.total, 1000);
  assert.equal(
    composition.systemPrompt + composition.tools + composition.conversation,
    1000,
    "the rows the hover card prints must add up to the total it prints",
  );
});

test("without a reported total the raw estimate is its own total", () => {
  const composition = contextCompositionFor(messages, null);
  assert.equal(composition.total, composition.systemPrompt + composition.tools + composition.conversation);
});
