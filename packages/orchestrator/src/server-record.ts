/**
 * A record of the running orchestrator, so `pi-central update` can stop and restart it.
 *
 * The record is a HINT that must prove itself. A PID alone is not identity: after a crash a PID can
 * be recycled, and signalling a stranger's process is the failure this module exists to make
 * impossible. The same rule the desktop shell uses applies here (C16): compare the recorded start
 * time with the process's own start time from `ps` before sending a signal.
 *
 * It lives under Pi Central's state root and is removed on a clean shutdown; a crash leaves it
 * behind, and the probe treats a gone or different process as "nothing is running".
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";

export const SERVER_RECORD_FILE = "server.json";
export const SERVER_RECORD_VERSION = 1;
export const START_TIME_TOLERANCE_MS = 2000;

export interface ServerRecord {
  version: typeof SERVER_RECORD_VERSION;
  pid: number;
  port: number;
  /** Process start time in ms since the epoch, derived from the process's own uptime. */
  startedAt: number;
  /** The arguments the orchestrator was started with, so an update can restart it the same way. */
  args: string[];
  recordedAt: number;
}

export function serverRecordPath(stateRoot: string): string {
  return join(stateRoot, SERVER_RECORD_FILE);
}

/** The start time of THIS process, on the same clock the probe reports. */
export function startedAtForThisProcess(now: number = Date.now()): number {
  return Math.round(now - process.uptime() * 1000);
}

export function writeServerRecord(
  stateRoot: string,
  facts: { pid: number; port: number; startedAt: number; args: readonly string[] },
): { ok: true } | { ok: false; message: string } {
  const path = serverRecordPath(stateRoot);
  const record: ServerRecord = {
    version: SERVER_RECORD_VERSION,
    pid: facts.pid,
    port: facts.port,
    startedAt: facts.startedAt,
    args: [...facts.args],
    recordedAt: Date.now(),
  };
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, "utf8");
    renameSync(temporary, path);
    return { ok: true };
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // best effort
    }
    return { ok: false, message: `could not write ${path}: ${(error as Error).message}` };
  }
}

export function readServerRecord(stateRoot: string): { record: ServerRecord | undefined; note?: string } {
  const path = serverRecordPath(stateRoot);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { record: undefined };
    return { record: undefined, note: `could not read ${path}: ${(error as Error).message}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { record: undefined, note: `${path} is not valid JSON, so it was ignored` };
  }
  if (typeof parsed !== "object" || parsed === null) {
    return { record: undefined, note: `${path} does not hold a record, so it was ignored` };
  }
  const shape = parsed as Partial<ServerRecord>;
  const int = (value: unknown, low: number, high: number): value is number =>
    typeof value === "number" && Number.isInteger(value) && value >= low && value <= high;
  if (
    shape.version !== SERVER_RECORD_VERSION ||
    !int(shape.pid, 2, 2 ** 31 - 1) ||
    !int(shape.port, 1, 65535) ||
    !int(shape.startedAt, 0, Number.MAX_SAFE_INTEGER) ||
    !Array.isArray(shape.args) ||
    !shape.args.every((entry) => typeof entry === "string")
  ) {
    return { record: undefined, note: `${path} is not a recognised server record, so it was ignored` };
  }
  return {
    record: {
      version: SERVER_RECORD_VERSION,
      pid: shape.pid,
      port: shape.port,
      startedAt: shape.startedAt,
      args: shape.args,
      recordedAt: typeof shape.recordedAt === "number" ? shape.recordedAt : 0,
    },
  };
}

export function removeServerRecord(stateRoot: string): { ok: true } | { ok: false; message: string } {
  const path = serverRecordPath(stateRoot);
  try {
    rmSync(path, { force: true });
    return { ok: true };
  } catch (error) {
    return { ok: false, message: `could not remove ${path}: ${(error as Error).message}` };
  }
}

/** The shell command that reports one PID's elapsed time (same probe the desktop shell uses). */
export function probeCommand(pid: number): string[] {
  return [
    "-c",
    `ps -o etime= -p ${pid} 2>&1 || { [ -r /proc/${pid}/stat ] && sed 's/^/Y /' /proc/${pid}/stat; }`,
  ];
}

export interface ProbeOutput {
  ok: boolean;
  output: string;
}

export type ProcessMarks =
  | { status: "absent"; reason: string }
  | { status: "present"; marks: number | undefined; summary: string }
  | { status: "unknown"; reason: string };

const COMPLAINT = /not permitted|permission denied|operation not allowed|EPERM/i;

/** Parse `ps -o etime=` into an absolute start time in ms. */
export function marksFromEtime(etime: string, now: number): number | undefined {
  const text = etime.trim();
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text);
  if (match === null) return undefined;
  const [, days = "0", hours = "0", minutes = "0", seconds = "0"] = match;
  const total = Number(days) * 86_400 + Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
  return now - total * 1000;
}

export function marksFromProbe(output: ProbeOutput | undefined, now: number): ProcessMarks {
  if (output === undefined) return { status: "unknown", reason: "the process probe could not be run at all" };
  const text = output.output.trim();
  if (!output.ok) {
    if (COMPLAINT.test(text)) return { status: "unknown", reason: text };
    return {
      status: "absent",
      reason: text === "" ? "no process with the recorded PID" : `no process with the recorded PID (${text})`,
    };
  }
  return { status: "present", marks: marksFromEtime(output.output, now), summary: text };
}

export function probeProcess(pid: number, now: number = Date.now()): ProcessMarks {
  try {
    const [command, ...args] = probeCommand(pid);
    if (command === undefined) return { status: "unknown", reason: "no probe command" };
    const result = spawnSync(command, args, { encoding: "utf8", timeout: 2000 });
    if (result.error !== undefined) {
      return { status: "unknown", reason: result.error.message };
    }
    return marksFromProbe({ ok: result.status === 0, output: `${result.stdout ?? ""}${result.stderr ?? ""}` }, now);
  } catch (error) {
    return { status: "unknown", reason: (error as Error).message };
  }
}

export type ServerLiveness =
  | { state: "matching"; record: ServerRecord }
  | { state: "absent"; reason: string }
  | { state: "different"; reason: string }
  | { state: "unknown"; reason: string };

/** Decide whether the recorded orchestrator is still the exact process that wrote the record. */
export function assessServerRecord(record: ServerRecord, marks: ProcessMarks): ServerLiveness {
  if (marks.status === "absent") return { state: "absent", reason: marks.reason };
  if (marks.status === "unknown") return { state: "unknown", reason: marks.reason };
  if (marks.marks === undefined) {
    return { state: "different", reason: `pid ${record.pid} is alive, but this host does not report when it started` };
  }
  if (Math.abs(marks.marks - record.startedAt) > START_TIME_TOLERANCE_MS) {
    return {
      state: "different",
      reason: `pid ${record.pid} now belongs to a process that started at ${new Date(marks.marks).toISOString()}`,
    };
  }
  return { state: "matching", record };
}

/** Probe and decide in one call, for the updater. */
export function livenessOf(stateRoot: string): ServerLiveness | { state: "none"; reason: string } {
  const { record, note } = readServerRecord(stateRoot);
  if (record === undefined) return { state: "none", reason: note ?? "no orchestrator record" };
  return assessServerRecord(record, probeProcess(record.pid));
}
