/**
 * Architectural invariant tests.
 *
 * These do not test behavior; they test that the *shape* of the code still matches the
 * decisions. They exist because these particular mistakes are silent: nothing fails at
 * runtime when the orchestrator starts importing Pi's agent core, or when a second call site
 * starts assembling Safehouse argv. The guarantee just quietly stops being true.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

const files = sourceFiles(SRC);

test("the orchestrator imports no Pi runtime value -- only `import type` (ADR-0005, ADR-0009)", () => {
  // Loading Pi's agent core into the unsandboxed orchestrator would contradict ADR-0002:
  // it is safe because it is small and holds no untrusted content.
  const offenders: string[] = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const line of text.split("\n")) {
      if (!line.includes("@earendil-works/pi-coding-agent")) continue;
      const trimmed = line.trim();
      // Allowed: a type-only import, or a mention inside a comment.
      if (trimmed.startsWith("*") || trimmed.startsWith("//")) continue;
      if (trimmed.startsWith("import type")) continue;
      offenders.push(`${relative(SRC, file)}: ${trimmed}`);
    }
  }
  assert.deepEqual(offenders, [], `value imports of Pi found:\n${offenders.join("\n")}`);
});

test("Safehouse argv is assembled only for sessions, sidecars, and the reference backend (ADR-0002, ADR-0015)", () => {
  // If a third call site appears, "every session's grant set is derived from one function" stops being true.
  //
  // The second entry is deliberate and narrow: ADR-0018 adds a sidecar that is a SIBLING sandbox, not a
  // session (C1 makes nesting impossible). It is a separate assembler precisely so it cannot inherit a
  // session's grants — it takes no `cwd`, has a constant feature set, and renders its fragment from the
  // shared denies. The pairing is asserted below rather than left to a comment.
  const builders = files.filter((file) => {
    const text = readFileSync(file, "utf8");
    return text.includes('"--workdir"');
  });
  assert.deepEqual(
    builders.map((f) => relative(SRC, f)).sort(),
    ["fragment-backend.ts", "policy.ts", "sidecar-policy.ts"],
    "Safehouse argv must be assembled only by the session assembler, the sidecar assembler, and the " +
      "backend interface's reference implementation (ADR-0020)",
  );

  // The third entry needs its own reason, or this list becomes the place a new assembler is added without
  // an argument. `fragment-backend.ts` implements the backend interface for the backend that runs today;
  // it is admitted to this list because NOTHING LAUNCHES THROUGH IT — `policy.ts` remains the single place a
  // session command line is built, which is what the next assertion measures rather than assumes.
  const supervisor = readFileSync(join(SRC, "supervisor.ts"), "utf8");
  assert.ok(
    !/fragment-backend|sandbox-backend|box-backend|box-profile-generate/.test(supervisor),
    "the supervisor must use policy.ts, not a renderer or profile generator",
  );
  const spawned = readFileSync(join(SRC, "sidecar-supervise.ts"), "utf8");
  assert.ok(!/fragment-backend|sandbox-backend/.test(spawned), "the sidecar must not launch through it either");
});

test("one session assembler owns the Pi command and the named Box wrapper (ADR-0021)", () => {
  // Move either wrapper construction or the Pi mode pair into Supervisor and the module check fails.
  const builders = (pattern: RegExp) => files
    .filter((file) => pattern.test(readFileSync(file, "utf8")))
    .map((file) => relative(SRC, file)).sort();
  assert.deepEqual(builders(/"--mode",\s*"rpc"/), ["policy.ts"]);
  assert.deepEqual(builders(/\["run",\s*/), ["box-backend.ts", "policy.ts"],
    "only the session assembler and the experimental renderer may construct Box run argv");
  const policy = readFileSync(join(SRC, "policy.ts"), "utf8");
  assert.doesNotMatch(policy, /box-backend|box-profile-generate/, "the assembler must not depend on a Box renderer");
  const supervisor = readFileSync(join(SRC, "supervisor.ts"), "utf8");
  assert.match(supervisor, /policy = composePolicy\(spec\)/);
  assert.match(supervisor, /return appendPiArgs\(launch, extra\)/);
});

test("the two assemblers cannot produce each other's argv (ADR-0015)", () => {
  // The risk a second assembler introduces is not duplication, it is INHERITANCE: a helper shared by both
  // would let a sidecar grant reach a session or a session's workdir reach the renderer. So each module
  // must name only its own concerns.
  // Comments stripped first. C20 records this defect: a guard string that also appears in the comment
  // explaining the guard makes the assertion fire on correct code (and, worse, can make it pass on broken
  // code). "the sidecar must not borrow the session assembler" matched the prose saying so.
  const code = (file: string): string =>
    readFileSync(join(SRC, file), "utf8")
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("*") && !line.trimStart().startsWith("//"))
      .join("\n");
  const session = code("policy.ts");
  const sidecar = code("sidecar-policy.ts");

  // A session can never be given a Chromium feature (see FORBIDDEN_ENABLE, which now closes them).
  assert.match(session, /playwright-chrome/, "policy.ts must name the browser features it refuses");
  // The sidecar never reads a workdir from its caller: no `cwd` in its spec, no `--workdir` argument value
  // derived from one. Asserted structurally — the spec has no such field.
  assert.ok(!/cwd\??:\s*string/.test(sidecar), "the sidecar spec must have no cwd parameter");
  assert.ok(!sidecar.includes("composePolicy"), "the sidecar must not borrow the session assembler");
  assert.ok(!session.includes("composeSidecarPolicy"), "a session must not borrow the sidecar assembler");
});

test("a SESSION is never given --add-dirs or --add-dirs-ro (ADR-0002)", () => {
  // The original assertion was a bare substring check over every source file, so it could not tell
  // `--add-dirs` (read-WRITE) from `--add-dirs-ro` (read-only) and it fired the moment the sidecar needed a
  // read-only grant for its own code. Fixing it by loosening the pattern would have lost the protection; this
  // fixes it by asking the right question.
  //
  // The rule ADR-0002 states is about SESSIONS: a session's grant set derives from its workdir, and a
  // hand-added directory is exactly the union that ADR exists to prevent. A sidecar is a sibling with a fixed,
  // narrow purpose and no model in it, and it is the only assembler allowed the read-only form.
  const session = readFileSync(join(SRC, "policy.ts"), "utf8");
  for (const flag of ["--add-dirs", "--add-dirs-ro"]) {
    assert.ok(!session.includes(flag), `policy.ts must not reference ${flag}`);
  }

  // Everywhere else, the read-WRITE form stays forbidden outright.
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    const name = relative(SRC, file);
    assert.ok(!/--add-dirs(?!-ro)/.test(text), `${name} references --add-dirs (read-write)`);
  }

  // And the read-only form may appear ONLY in the sidecar assembler, which grants its own code.
  const roUsers = files.filter((file) => readFileSync(file, "utf8").includes("--add-dirs-ro"));
  assert.deepEqual(
    roUsers.map((file) => relative(SRC, file)).sort(),
    ["sidecar-policy.ts"],
    "only the sidecar may take a read-only extra directory",
  );
});

test("wide-read is refused, never enabled", () => {
  const policy = readFileSync(join(SRC, "policy.ts"), "utf8");
  assert.match(policy, /FORBIDDEN_ENABLE/);
  assert.match(policy, /wide-read/);
});

test("no source file uses shell interpolation for a spawn (fixed binaries only)", () => {
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    const name = relative(SRC, file);
    assert.ok(!text.includes("shell: true"), `${name} uses shell: true`);

    // Match the *child_process* calls, not `RegExp.prototype.exec`. A bare substring check for "exec("
    // also fires on `/pattern/.exec(line)`, which is a regex match with no shell and no subprocess, so it
    // would be a false positive that trains people to ignore this test.
    //
    // That paragraph was here and the check still had the bug it described: `\bexec(...)` matches
    // `/rgba?(...)/.exec(c)`, and it fired on the contrast measurement the moment one was written in a file
    // that also imports child_process. The call must be a STATEMENT-level import binding — i.e. preceded by
    // nothing that makes it a method call — so a leading `.` excludes `.exec(` and `x.exec(`.
    const importsChildProcess = /from "node:child_process"/.test(text);
    const shellCall = /(?<![.\w])exec(File|FileSync|Sync)?\s*\(/.test(text);
    assert.ok(
      !(importsChildProcess && shellCall),
      `${name} uses a child_process exec call; spawn a fixed binary with spawn() instead`,
    );
  }
});

test("only the eval verb evaluates caller text, and every other Runtime.evaluate is a constant", () => {
  // The one invariant [#322] could have broken silently. The remaining safety of the verb set rests on the
  // distinction between "an expression written here" and "an expression the caller wrote": the first is a
  // measurement, the second is code execution. Before `eval`, the rule held by accident — no verb took one.
  // It now holds only because exactly one branch passes caller text through, so that is what is asserted.
  //
  // The falsification: give `act` a second caller-supplied string, or let `probe` take one, and the count
  // below changes. Reading the files rather than the types is deliberate — a type error catches the parse
  // path, and this catches a driver method that starts interpolating one.
  const driver = readFileSync(join(SRC, "sidecar-cdp-pipe.ts"), "utf8");
  const control = readFileSync(join(SRC, "sidecar-control.ts"), "utf8");

  // 1. The driver has exactly ONE method that takes an expression from its caller.
  const evaluating = [...driver.matchAll(/async (\w+)\(([^)]*)\)/g)]
    .filter((match) => /expression:\s*string/.test(match[2] ?? ""))
    .map((match) => match[1]);
  assert.deepEqual(evaluating, ["evaluate"], "one method may take a caller's expression, and it is eval's");

  // 2. Every other expression sent to Runtime.evaluate is a module constant — an UPPER_CASE identifier or a
  //    method argument that is not named `expression`.
  // By LINE, so a method signature (`async evaluate(expression: string, …)`) is not mistaken for a call: it
  // is the type of the argument, not the text of an expression, and matching it made this test report a
  // constant of "string" the first time it was run.
  const sent = driver
    .split("\n")
    .filter((line) => {
      const code = line.trim();
      // A comment explaining the rule quotes the same words, and this file has several. Prose is not a call.
      if (code.startsWith("*") || code.startsWith("//")) return false;
      if (/^\s*(async\s+)?\w*\s*(evaluate)?\s*\(\s*expression:\s*string/.test(line)) return false;
      return /expression:\s/.test(line);
    })
    .map((line) => ("" + /expression:\s*([^,\n}]+)/.exec(line)?.[1]).trim());
  assert.ok(sent.length >= 6, "precondition: the fixed expressions are still there; found " + sent.length);
  for (const value of sent) {
    assert.ok(
      /^[A-Z][A-Z0-9_]*$/.test(value) || value === "expression",
      "Runtime.evaluate got " + JSON.stringify(value) + "; only an UPPER_CASE constant or eval's own argument",
    );
  }

  // 3. And the parser accepts the field on one verb, by name.
  const branches = control.split(/case "/).slice(1);
  const accepting = branches
    .filter((branch) => /exactKeys\(args, \[[^\]]*"expression"/.test(branch))
    .map((branch) => branch.slice(0, branch.indexOf('"')));
  assert.deepEqual(accepting, ["eval"], "only eval may name an expression argument");
});

test("the framing module never uses readline (C7)", () => {
  // Check imports and calls, not prose: the file's comment explains *why* readline is
  // banned, and naming it there is the point of the comment.
  const framing = readFileSync(join(SRC, "framing.ts"), "utf8");
  for (const line of framing.split("\n")) {
    const code = line.trim();
    if (code.startsWith("*") || code.startsWith("//")) continue;
    assert.ok(!/from "node:readline/.test(code), `readline imported: ${code}`);
    assert.ok(!/\bcreateInterface\s*\(/.test(code), `createInterface used: ${code}`);
  }
});

test("only the framing module splits the RPC stdout stream on newlines (C7)", () => {
  // A stray split over Pi's stdout elsewhere would reintroduce the readline bug (U+2028/
  // U+2029 inside a JSON string). Splitting *stderr* for display is fine, so this checks
  // that any newline split is not applied to stdout -- by looking for the offending pairing
  // on the same line, or in a file that reads stdout at all without going through framing.
  const offenders: string[] = [];
  for (const file of files) {
    const name = relative(SRC, file);
    if (name === "framing.ts" || name === "registry.ts") continue; // framing owns it; registry parses files
    const text = readFileSync(file, "utf8");
    for (const line of text.split("\n")) {
      const code = line.trim();
      if (code.startsWith("*") || code.startsWith("//")) continue;
      if (code.includes("stdout") && /split\(/.test(code)) offenders.push(`${name}: ${code}`);
    }
  }
  assert.deepEqual(offenders, [], `stdout split outside framing.ts:\n${offenders.join("\n")}`);
});

test("rpc.send takes the closed Command union, not any object with a type", () => {
  // The union was documented as "closed, on purpose" while `send` accepted
  // `{ type: string } & Record<string, unknown>`, which made it decorative: a typo compiled and
  // failed only at runtime. Making it binding immediately found TWO commands the supervisor and
  // the verifier were calling without the union ever listing them (`get_messages`,
  // `get_available_models`).
  const source = readFileSync(new URL("../src/rpc.ts", import.meta.url), "utf8");
  assert.match(
    source,
    /send\(command:\s*Command\b/,
    "send must take the Command union, or a mistyped command silently no-ops at runtime",
  );
  assert.ok(
    !/send\(command:\s*\{\s*type:\s*string\s*\}/.test(source),
    "send must not accept an arbitrary { type: string }",
  );
});

test("every command the supervisor sends is in the closed union", () => {
  // A cheap proxy for the type check: if the union loses a member, `send` calls for it become
  // compile errors — but this also catches a command being sent through `write` instead.
  const supervisor = readFileSync(new URL("../src/supervisor.ts", import.meta.url), "utf8");
  const protocol = readFileSync(
    new URL("../../protocol/src/pi.ts", import.meta.url),
    "utf8",
  );
  const sent = [...supervisor.matchAll(/\.send\(\{\s*type:\s*"([a-z_]+)"/g)].map((m) => m[1]!);
  assert.ok(sent.length > 0, "expected the supervisor to send commands");
  for (const command of new Set(sent)) {
    assert.ok(
      new RegExp(`type:\\s*"${command}"`).test(protocol),
      `the supervisor sends "${command}" but the Command union does not list it`,
    );
  }
});

/**
 * Every `security` subcommand this codebase must never run.
 *
 * `show-keychain-info` reads settings and nothing else, and it is the only verb the probe uses. The list
 * below is a PROHIBITION rather than a preference: C13 and ADR-0010 §6 forbid Pi Central from creating a
 * keychain, unlocking one with a stored password, or writing the user-wide search list. Creating a keychain
 * has been observed to drop `login.keychain-db` from that list and break the user's own shell access, so the
 * prior art needed a restore trap to survive it — this code must not need one because it must not do it.
 *
 * `unlock-keychain` is prohibited even in its argument-free, prompting form. Any keychain read already
 * raises the dialog Pi Central needs (issue #269), so the verb buys nothing, and `-p` would mean a stored
 * password: a credential worse than the one it protects. Neither is worth leaving available to a future
 * "convenience" fix.
 */
const FORBIDDEN_SECURITY_VERBS = [
  "create-keychain",
  "delete-keychain",
  "unlock-keychain",
  "lock-keychain",
  "set-keychain-settings",
  "set-keychain-password",
  "list-keychains",
  "default-keychain",
  "login-keychain",
  "add-generic-password",
  "delete-generic-password",
  "set-generic-password-partition-list",
];

test("nothing in the orchestrator mutates a keychain or the search list (C13, ADR-0010 §6)", () => {
  // Asserted over the SOURCE, because the failure this prevents is a future edit that looks helpful: a
  // "just unlock it for me" branch, or a search-list repair for an absent keychain. Both would be invisible
  // to a test that only exercised the happy path.
  const offenders: string[] = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const line of text.split("\n")) {
      const code = line.trim();
      // Comments may NAME the prohibited commands — `keychain.ts` explains why they are forbidden, and a scan
      // that failed on prose would be turned off instead of read.
      if (code.startsWith("*") || code.startsWith("//") || code.startsWith("/*")) continue;
      for (const verb of FORBIDDEN_SECURITY_VERBS) {
        // A quoted literal, i.e. an argument actually being built: `"unlock-keychain"` or `'unlock-keychain'`.
        // Prose and identifiers do not match.
        if (new RegExp(`["'\`]${verb}["'\`]`).test(code)) offenders.push(`${relative(SRC, file)}: ${code}`);
      }
    }
  }
  assert.deepEqual(offenders, [], `a keychain-mutating command was found:\n${offenders.join("\n")}`);
});

test("nothing reloads a session without a client asking (issue #274)", () => {
  /*
   * The acceptance criterion, as a property of the source: "the reload path is explicit, never automatic — no file
   * watcher restarts or reloads a session on its own".
   *
   * A file watcher is the obvious shape for "tell me when a skill appears", and it is the one shape this feature
   * must not take: a reload shuts Pi's extension instances down and rebinds them, so a watcher would abort whatever
   * the session was doing whenever an editor saved a file in `.pi/`. The check that this cannot happen silently is
   * that the orchestrator contains no filesystem watcher and no scheduler at all — its only timers are the command
   * deadlines in `rpc.ts`.
   *
   * `setTimeout` is allowed because it is how those deadlines are expressed; `setInterval`, `fs.watch`,
   * `fs.watchFile` and `chokidar` are not, because each of them runs work on a clock rather than on a request.
   */
  const offenders: string[] = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const pattern of ["setInterval", "watchFile", "fs.watch", "chokidar", "FSEvent"]) {
      if (text.includes(pattern)) offenders.push(`${relative(SRC, file)}: ${pattern}`);
    }
  }
  assert.deepEqual(offenders, [], `the orchestrator must act on requests only:\n${offenders.join("\n")}`);
});

test("the reload capability is a command Pi Central's own extension registers, not a Pi RPC command", () => {
  /*
   * ADR-0015's decision, held in place. Two ways this could silently regress:
   *
   *   - someone adds `{ type: "reload" }` to the supervisor's `Command` union, on the belief that Pi has one. Pi
   *     does not, so the command would answer `Unknown command: reload` and the feature would look broken;
   *   - someone replaces the extension with `prompt("/reload")`, which Pi treats as a MESSAGE for the model — it
   *     would answer as a prompt and the reload would never happen.
   */
  const piSurface = readFileSync(join(SRC, "..", "..", "protocol", "src", "pi.ts"), "utf8");
  assert.ok(!/type: "reload"/.test(piSurface), "Pi has no RPC `reload` command, so the union must not claim one");

  const supervisor = readFileSync(join(SRC, "supervisor.ts"), "utf8");
  assert.ok(!/prompt", message: "\/reload"/.test(supervisor), "`/reload` is a built-in TUI command and would not run");
  assert.match(supervisor, /RELOAD_COMMAND/, "the reload must go through the extension's command name");

  const extension = readFileSync(join(SRC, "reload-extension.ts"), "utf8");
  assert.match(extension, /ctx\.reload\(\)/, "and that command is what reaches ctx.reload()");
});
