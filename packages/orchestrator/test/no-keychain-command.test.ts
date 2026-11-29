/**
 * The keychain command is never reached (issue #309, issue #311).
 *
 * C13 and Amendment 4 built 385 lines of lock-prompt machinery because a provider key was resolved by
 * `!security find-generic-password` out of `auth.json`. A route has no lock and therefore no prompt, so
 * the machinery is DELETED rather than ported — and this file is what stops it growing back.
 *
 * Two properties, and the second is the one with teeth:
 *
 *   1. A rendered session fragment grants no keychain access, so a `security` call could not succeed
 *      even if one were made.
 *   2. No provider key in the agent's configuration is a command that reaches the keychain. This is a
 *      check of CONFIGURATION rather than of code, because that is where the command lives: a
 *      reintroduced `!security` is one line in a JSON file, not a function anyone would review.
 *
 * The order matters and is why this exports a check rather than performing one: measured, `pi` PREFERS a
 * configured command-key over a route's environment variable, so a command-key reintroduced after the
 * deletion loses the provider key SILENTLY — the session starts, reports idle, and cannot think.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectProviderAuth } from "../src/agent-store.ts";
import { renderPolicyFragment, renderProfile } from "../src/fragment.ts";

/** Every line of a fragment that is not a comment. C20: a guard string in the comment that explains it */
/** makes a textual test pass with the bug reintroduced. */
function rules(text: string): string {
  return text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(";;"))
    .join("\n");
}

test("a rendered session fragment grants no keychain access at all", () => {
  // Falsified by re-adding `keychain: true` to the render options: this then finds SecurityServer and
  // fails. That is the point — the grant and the machinery were one decision, and half of it coming back
  // is a session that reads a keychain nobody maintains.
  const fragment = rules(renderPolicyFragment({ agentRoot: "/state/agents/default" }));
  assert.ok(!/SecurityServer/.test(fragment), "no SecurityServer mach-lookup may be granted");
  assert.ok(!/com\.apple\.security/.test(fragment), "the keychain search list is not read either");
  // And the keychain FILES stay denied: removing the grant must not remove the deny. A session that
  // cannot use a keychain and can read its file is the worst of both.
  assert.ok(/Library\/Keychains/.test(fragment), "the keychain files stay denied");
});

test("the shipped profile carries no keychain GRANT for either consumer", () => {
  // Both consumers, because the sidecar shares the denies and must not acquire the grant.
  for (const consumer of ["session", "sidecar"] as const) {
    const out = renderProfile(consumer, { agentRoot: "/state/agents/default" }).join("\n");
    assert.ok(!/^\(allow .*SecurityServer/m.test(out), consumer + " must not be granted a mach-lookup");
  }
});

test("no provider key in the agent configuration reaches the keychain", () => {
  // The configuration half. Absent auth.json is normal and passes; a command-key that names `security`
  // fails. This is what a reintroduction would have to get past, and it is one line away.
  const auth = inspectProviderAuth(process.env["PI_CODING_AGENT_DIR"] ?? "/nonexistent/agent");
  assert.equal(
    auth.needsKeychain,
    false,
    "the provider configuration still resolves a key via `security` (" +
      auth.commandProviders.join(", ") +
      "). pi PREFERS a configured command over a route, so the key is lost silently: the session " +
      "starts, reports idle, and cannot think. Change the configuration BEFORE deleting machinery.",
  );
});

test("the keychain probe module is gone, so there is no lock to ask about", () => {
  // A deletion is only a deletion when the file is absent. Asserting on the absence keeps a future
  // "small fix" from restoring 385 lines to ask a question that no longer has an answer.
  const src = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");
  const files = readdirSync(src);
  assert.ok(!files.includes("keychain.ts"), "keychain.ts must be deleted, not left dormant");
});

test("no source file constructs a keychain probe argv", () => {
  const src = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");
  const offenders: string[] = [];
  for (const file of readdirSync(src)) {
    if (!file.endsWith(".ts")) continue;
    readFileSync(join(src, file), "utf8")
      .split("\n")
      .forEach((line, index) => {
        const trimmed = line.trimStart();
        if (trimmed.startsWith("*") || trimmed.startsWith("//")) return;
        if (!/find-generic-password|\/usr\/bin\/security/.test(line)) return;
        offenders.push(file + ":" + (index + 1));
      });
  }
  assert.deepEqual(offenders, [], "a keychain command is still constructed in: " + offenders.join(", "));
});
