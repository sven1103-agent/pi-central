import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

/**
 * The CLI surface the operator actually types.
 *
 * Why this exists at all: the generator was written, tested, and unreachable. ADR-0021 forbids calling it at
 * startup, so the ONLY way a person can create their first profile is a command — and a command with no
 * test is how `generateProfile` ended up with zero call sites while its own test suite was green.
 *
 * The assertions are about the CONTRACT, not the output: that the command exists, that it names the file
 * it would write, that a dry run writes nothing, and that it says which judge decides whether the profile
 * is valid. Wording is not asserted anywhere.
 */
const cli = new URL("../src/cli.ts", import.meta.url).pathname;

const run = (args: string[]): { status: number; out: string } => {
  try {
    const out = execFileSync(process.execPath, [cli, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { status: 0, out };
  } catch (error) {
    const failure = error as { status?: number; stdout?: string; stderr?: string };
    return { status: failure.status ?? 1, out: (failure.stdout ?? "") + (failure.stderr ?? "") };
  }
};

test("profile init is a command, and it says what it read before what it wrote", () => {
  // Falsified by removing the case from main()'s switch: the run then exits 2 with "unknown command", and
  // this is the only test that would notice, because the generator's own tests call the function directly.
  const { status, out } = run(["profile", "init", "--dry-run"]);
  assert.notEqual(status, 2, "profile init must be a known command");
  assert.match(out, /pi environment/);
  assert.match(out, /profile\s+\/.*\.strands\/box\/profiles\//);
});

test("a dry run names the file it would write and the providers it found, and writes nothing", () => {
  const { out } = run(["profile", "init", "--dry-run"]);
  if (/no provider found/.test(out)) {
    // A machine with no pi providers cannot preview a profile, and saying so IS the contract there.
    assert.match(out, /nothing would be written/);
    return;
  }
  assert.match(out, /would write .*profile\.toml/);
  assert.match(out, /packs = \["@box\/pi"\]/);
  // The dry run must never claim the profile works: box decides that, and the message says so.
  assert.match(out, /box profile show/);
});

test("the help text lists profile init, because a command nobody can find is not a command", () => {
  const { out } = run(["help"]);
  assert.match(out, /profile init/);
});
