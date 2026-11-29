/**
 * How long does `pi --mode rpc` take to answer, for scale against a sidecar?
 *
 * The companion measurement to measure.ts. #316 is about what a RESTORE does per session, and the restore
 * already spawns one pi per session; a sidecar is only worth optimising in proportion to that. Uses
 * --no-session so this measurement never writes a session file into the reader's store.
 */
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";

const PI = process.env["PI_BIN"] ?? "pi";
const ROUNDS = Number(process.env["ROUNDS"] ?? 5);
const CWD = new URL("./out/pi-cwd/", import.meta.url).pathname;
const now = (): number => Number(process.hrtime.bigint() / 1000n) / 1000;

async function one(): Promise<{ firstRecord: number; answered: number }> {
  const started = now();
  const child = spawn(PI, ["--mode", "rpc", "--no-session"], {
    cwd: CWD,
    stdio: ["pipe", "pipe", "pipe"],
    env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: process.env["HOME"] ?? CWD },
  });
  let first: number | undefined;
  try {
    return await new Promise((done, fail) => {
      let buffer = "";
      const timer = setTimeout(() => fail(new Error("no answer within 30s")), 30_000);
      child.stdout?.on("data", (chunk) => {
        if (first === undefined) first = now() - started;
        buffer += String(chunk);
        if (buffer.includes("\"id\":1")) {
          clearTimeout(timer);
          done({ firstRecord: first, answered: now() - started });
        }
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        fail(new Error("exited " + String(code)));
      });
      child.stdin?.write(JSON.stringify({ id: 1, type: "get_state" }) + String.fromCharCode(10));
    });
  } finally {
    child.stdin?.end();
    child.kill("SIGKILL");
  }
}

function stats(values: number[]): string {
  const usable = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (usable.length === 0) return "n/a";
  const at = (q: number): number => usable[Math.min(usable.length - 1, Math.floor(q * usable.length))]!;
  return at(0).toFixed(0) + " / " + at(0.5).toFixed(0) + " / " + usable[usable.length - 1]!.toFixed(0) + " ms (min/p50/max)";
}

void (async () => {
  rmSync(CWD, { recursive: true, force: true });
  mkdirSync(CWD, { recursive: true });
  const firsts: number[] = [];
  const answers: number[] = [];
  for (let round = 0; round < ROUNDS; round += 1) {
    try {
      const result = await one();
      firsts.push(result.firstRecord);
      answers.push(result.answered);
    } catch (error) {
      console.log("FAILED: " + (error as Error).message);
    }
  }
  console.log("pi first record  " + stats(firsts));
  console.log("pi answered      " + stats(answers));
  rmSync(CWD, { recursive: true, force: true });
})();
