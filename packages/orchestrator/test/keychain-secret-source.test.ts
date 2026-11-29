/**
 * The keychain example's reader.
 *
 * The reader is EXECUTED rather than inspected, because the properties that matter are runtime
 * ones: stdout carrying the secret and nothing else, and four exit paths that send a person to
 * three different repairs. A test that read a real keychain would fail on every other machine and
 * prove nothing, so a stand-in is written for the run.
 *
 * The stand-in is written HERE rather than shipped in the example: an example folder carrying a
 * fake program invites someone to copy it, and a fake that answers with a placeholder secret is
 * worse in their hands than no file at all.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const DIR = join(ROOT, "examples", "box-secret-source", "keychain");
const READER = join(DIR, "keychain-secret");

/**
 * A stand-in for /usr/bin/security.
 *
 * It mirrors the real argv: a subcommand, then flags, then an optional POSITIONAL keychain file.
 * That last case matters - a stand-in that rejected it would fail the very shape it exists to
 * verify.
 */
const STAND_IN = [
    "#!/bin/sh",
    "case ${1:-} in",
    "    find-generic-password) shift ;;",
    "    *) printf 'fake: expected find-generic-password, got %s\\n' \"${1:-nothing}\" >&2; exit 2 ;;",
    "esac",
    "while [ \"$#\" -gt 0 ]; do",
    "    case $1 in",
    "        -ws) service=${2:-}; shift 2 || shift ;;",
    "        -s|-a) key=$1; value=${2:-}; shift 2 || shift; if [ \"$key\" = \"-s\" ]; then service=$value; else account=$value; fi ;;",
    "        -w|-g) shift ;;",
    "        /*) keychain=$1; shift ;;",
    "        *) printf 'fake: unrecognised argument %s\\n' \"$1\" >&2; exit 2 ;;",
    "    esac",
    "done",
    "case ${FAKE_STATE:-found} in",
    "    found) printf '%s\\n' \"${FAKE_VALUE:-fake-value}\"; exit 0 ;;",
    "    empty) exit 0 ;;",
    "    absent) printf 'security: The specified item could not be found in the keychain.\\n' >&2; exit 44 ;;",
    "    denied) printf 'security: UNIX[Operation not permitted]\\n' >&2; exit 51 ;;",
    "    *) printf 'fake: unknown state\\n' >&2; exit 2 ;;",
    "esac",
].join("\n");

const dir = mkdtempSync(join(tmpdir(), "pi-central-keychain-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
const FAKE = join(dir, "fake-security");
// The reader reads ~/.agent/agent.keychain-db by DEFAULT now, and HOME is the temp dir for every
// run, so the default has to exist here or each lookup fails before security is reached.
const AGENT_KEYCHAIN = join(dir, ".agent", "agent.keychain-db");
mkdirSync(dirname(AGENT_KEYCHAIN), { recursive: true });
writeFileSync(AGENT_KEYCHAIN, "not a real keychain; the stand-in never opens it");
writeFileSync(FAKE, STAND_IN, { mode: 0o755 });
chmodSync(FAKE, 0o755);

/** Run the reader against the stand-in, so no real keychain is touched. */
function read(reference: string, env: Record<string, string> = {}) {
  try {
    const stdout = execFileSync("sh", [READER, reference], {
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", HOME: dir, KC_SECURITY_UNDER_TEST: FAKE, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    const failure = error as { status?: number; stdout?: string; stderr?: string };
    return { status: failure.status ?? -1, stdout: failure.stdout ?? "", stderr: failure.stderr ?? "" };
  }
}

// --- stdout is the secret, and nothing else ------------------------------------------------------

test("the reader prints the secret and NOTHING else on stdout", () => {
  // Box reads stdout as the value. A stray echo becomes part of the key, and the failure then shows
  // up as an authentication error at the API rather than as a wrong plugin.
  const result = read("my-api-key", { FAKE_VALUE: "sk-test-abc" });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "sk-test-abc\n", "stdout must be exactly the value and a newline");
});

test("the secret never reaches an argument or a file of its own", () => {
  // ps shows a process's arguments to the same user. The reader passes the REFERENCE to security,
  // never the value, and pipes the result. Asserted on the source because it is a shape: a later
  // edit could add an echo of the value and no output test would notice.
  const source = readFileSync(READER, "utf8");
  const code = source.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n");
  assert.ok(!/security[^\n]*-w[^\n]*\$value/.test(code), "the value must not go back to security");
  assert.ok(!/\$value[^\n]*>/m.test(code), "the value must not be written to a file");
});

// --- Four exit paths, three repairs --------------------------------------------------------------

test("a missing item names the item, because the repair is to create or re-point it", () => {
  const result = read("my-api-key", { FAKE_STATE: "absent" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no keychain item for service "my-api-key"/);
  assert.match(result.stderr, /Create it, or fix the reference/);
  assert.equal(result.stdout, "", "nothing may reach stdout on a failure");
});

test("a DENIED lookup points at the sandbox, not at the item", () => {
  // The errno a sandboxed process sees when the keychain is not reachable. Sending someone to create
  // a credential they already have is the misdiagnosis this arm exists to prevent.
  const result = read("my-api-key", { FAKE_STATE: "denied" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /could not be read \(denied\)/);
  assert.match(result.stderr, /not reachable from it/);
});

test("an EMPTY item is a failure, not an empty secret", () => {
  const result = read("my-api-key", { FAKE_STATE: "empty" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /is empty/);
  assert.equal(result.stdout, "");
});

test("an unknown failure keeps security own words", () => {
  const result = read("my-api-key", { FAKE_STATE: "nonsense" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /security exited 2/);
});

// --- The reference syntax ------------------------------------------------------------------------

test("a bare reference is a service-only lookup", () => {
  const result = read("my-api-key", { FAKE_VALUE: "svc-only" });
  assert.equal(result.stdout.trim(), "svc-only");
});

test("service/account splits on the FIRST slash only", () => {
  // An account is often an email, so it must not be split at the @; some contain a slash.
  const result = read("my-api-key/me@example.com", { FAKE_VALUE: "acct" });
  assert.equal(result.stdout.trim(), "acct");
});

test("an absolute-path reference and an empty one are refused before security runs", () => {
  for (const reference of ["/absolute/path", ""]) {
    const result = read(reference);
    assert.equal(result.status, 1, reference + " must be refused");
    assert.match(result.stderr, /a reference must be/);
  }
});

// --- The explicit keychain -----------------------------------------------------------------------

test("PI_CENTRAL_KEYCHAIN names a FILE, and it is passed POSITIONALLY", () => {
  // -k does not exist; security answers "illegal option -- k". A positional argument names that file
  // and nothing else, so the search list is not consulted.
  const source = readFileSync(READER, "utf8");
  const code = source.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n");
  assert.ok(!/-k\s+"?\$file/.test(code), "a keychain file is positional, never a -k flag");
  assert.match(code, /\$\{file:\+"\$file"\}/, "the file must be appended positionally");
});

test("a relative or missing PI_CENTRAL_KEYCHAIN is refused before security runs", () => {
  const relative = read("my-api-key", { PI_CENTRAL_KEYCHAIN: "relative/file.keychain-db" });
  assert.equal(relative.status, 1);
  assert.match(relative.stderr, /must be absolute/);

  const missing = read("my-api-key", { PI_CENTRAL_KEYCHAIN: join(dir, "no-such.keychain-db") });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /which does not exist/);
});

test("with NO variable set, the agent keychain is read by default - never the search list", () => {
  // The correction this test exists for. Leaving the file unset consults the user-wide search
  // list, which starts with login.keychain-db: macOS then puts a password dialog in front of a
  // lookup that only wants the agent keychain, and a sandboxed reader with no plist grant falls
  // back to [login, System] and misses the agent keychain entirely.
  //
  // Asserted on the argv the stand-in receives, because that is the observable: a positional file
  // means the search list is not consulted, and its absence means it is.
  const seen = join(dir, "argv-was.txt");
  const recorder = join(dir, "recording-security");
  writeFileSync(
    recorder,
    [
      "#!/bin/sh",
      "shift",
      "printf '%s\\n' \"$*\" > '" + seen + "'",
      "printf '%s\\n' \"${FAKE_VALUE:-v}\"",
    ].join("\n"),
    { mode: 0o755 },
  );
  chmodSync(recorder, 0o755);
  const result = read("my-api-key", { KC_SECURITY_UNDER_TEST: recorder, FAKE_VALUE: "v" });
  assert.equal(result.status, 0);
  const argv = readFileSync(seen, "utf8");
  assert.match(argv, /agent\.keychain-db/, "the default must name a keychain file, got: " + argv);
});
test("with an explicit keychain the argv shape is right, and one clean value comes out", () => {
  const file = join(dir, "agent.keychain-db");
  writeFileSync(file, "not a real keychain; the stand-in never opens it");
  const result = read("my-api-key", { FAKE_VALUE: "explicit-path", PI_CENTRAL_KEYCHAIN: file });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "explicit-path\n");
});

// --- The plugin file -----------------------------------------------------------------------------

test("the plugin declares the keys a secret source needs", () => {
  const text = readFileSync(join(DIR, "plugin.toml"), "utf8");
  assert.match(text, /kind\s*=\s*"secret-source"/);
  assert.match(text, /scheme\s*=\s*"keychain"/);
  assert.match(text, /\{ref\}/, "the run command must show where the reference is substituted");
  assert.match(text, /\[protect\]/, "a plugin must state what the agent may not see");
});

test("the protected path uses the double-brace template, which is the form that resolves", () => {
  // Box's template is a DOUBLE brace. A single brace is shell interpolation, substitutes nothing,
  // and names a directory that does not exist - and a protected path that does not exist denies
  // nothing for that run, so the agent could be granted the keychain the reader reads.
  const text = readFileSync(join(DIR, "plugin.toml"), "utf8");
  const pathsLine = text.split("\n").find((line) => line.startsWith("paths =")) ?? "";
  assert.ok(pathsLine.includes("\${{ home }}"), "the protected path must use the double-brace form");
  assert.ok(!/\$\{home\}/.test(pathsLine), "the single-brace form does not resolve");
});

test("the example ships NO stand-in program", () => {
  // The stand-in is test scaffolding, and a shipped one invites someone to copy it.
  const listed = execFileSync("git", ["ls-files", "examples/box-secret-source/keychain"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.ok(!/fake-security/.test(listed), "no stand-in may be tracked in the example: " + listed);
  assert.match(readFileSync(READER, "utf8"), /KC_SECURITY_UNDER_TEST/, "the override exists for tests");
});

test("the example states that it is an example, not a shipped feature", () => {
  const readme = readFileSync(join(ROOT, "examples", "box-secret-source", "README.md"), "utf8");
  assert.match(readme, /not a shipped feature|ships no password provider/i);
});

test("the reader is executable, because box runs it as a program", () => {
  assert.ok((statSync(READER).mode & 0o111) !== 0, "keychain-secret must be executable");
});
