/**
 * The dev-server ports a Strands Box profile grants, read back and checked for use.
 *
 * ## Why the profile is the only place a port comes from
 *
 * A program in a box cannot listen on a network port. The one exception is the agent's own server, and the
 * port it may bind is a literal in the profile: `[[agent.ingress]] listen` (the port Box binds on the host,
 * outside the sandbox) and `workload_port` (the port the agent binds inside it). Measured on box 0.4.1: with
 * a row present an ordinary Node HTTP server inside the box bound the workload port and the host fetched the
 * page through the relay; without a row the same bind failed with `EPERM`.
 *
 * So this module READS a port list and never allocates one. There is no reservation to keep in sync: the
 * bind is the lock, a session that runs no server holds nothing, and a scratch session costs no port until
 * it actually binds one. What Pi Central adds is knowledge — the list the session is told, and which of the
 * ports are held right now, so "all dev ports are in use" is visible rather than discovered as an
 * `EADDRINUSE`.
 *
 * ## Why a text scan and not a TOML parser
 *
 * The same reason `box-profile-routes.ts` reads `[egress.<name>]` by shape: the question is exactly one
 * (which `[[agent.ingress]]` rows does this file declare), Box's dialect has keys this repository does not
 * model, and a parse failure would have to read as "no ports", which must stay distinct from "could not
 * read the file".
 */
import { readFileSync } from "node:fs";
import { createServer } from "node:net";

/** One declared pair: the host relay and the workload port it forwards to. */
export interface IngressPair {
  /** The port Box binds on the host, outside the sandbox, and relays into the box. */
  readonly listenPort: number;
  /** The port the agent's own process may bind inside the box. */
  readonly workloadPort: number;
}

export interface IngressReadback {
  readonly pairs: readonly IngressPair[];
  /** True when the file could not be read, so the answer is unknown rather than empty. */
  readonly unreadable: boolean;
}

/**
 * The loopback band the shipped policy permits the agent to reach.
 *
 * The workload ports sit inside it so the agent's own browser and HTTP client can reach the dev server —
 * `loopback_mcp_range` / `loopback_request_range` permit both `net:connect` and `http:request` there.
 * A port outside the band would bind and be unreachable from the box's own tools, which is the failure
 * shape that reads as "the server is up and the browser cannot see it".
 */
export const DEV_PORT_BAND = { from: 3100, to: 3199 } as const;

/**
 * The pairs a profile Pi Central generates declares.
 *
 * Three, because that is how many concurrent dev servers a user plausibly runs at once, and Box caps a
 * profile at five rows. The host relay ports are fixed and disjoint from the workload band (on macOS a
 * relay port may not equal any workload port).
 */
export const GENERATED_INGRESS: readonly IngressPair[] = [
  { listenPort: 47990, workloadPort: 3140 },
  { listenPort: 47991, workloadPort: 3141 },
  { listenPort: 47992, workloadPort: 3142 },
];

function portOf(value: string): number | undefined {
  if (!/^\d+$/.test(value)) return undefined;
  const port = Number(value);
  return port >= 1 && port <= 65535 ? port : undefined;
}

/**
 * A conservative reading of `[[agent.ingress]]` rows: within a row, `listen` carries `host:port` and
 * `workload_port` a number. A row missing either is skipped rather than guessed at.
 */
export function ingressPairsFrom(toml: string): IngressPair[] {
  const pairs: IngressPair[] = [];
  let listenPort: number | undefined;
  let workloadPort: number | undefined;

  const flush = (): void => {
    if (listenPort !== undefined && workloadPort !== undefined) pairs.push({ listenPort, workloadPort });
    listenPort = undefined;
    workloadPort = undefined;
  };

  for (const raw of toml.split("\n")) {
    const line = raw.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      // A new table closes the row being read. The header itself starts an `agent.ingress` row.
      flush();
      if (/^\[\[?\s*agent\s*\.\s*ingress\s*\]\]?/.test(line)) continue;
      // Any other header leaves no row open; the loop guards below see undefined fields.
      continue;
    }
    const assignment = /^([A-Za-z0-9_.-]+)\s*=\s*(.+?)\s*(?:#.*)?$/.exec(line);
    if (assignment === null) continue;
    const [, key = "", value = ""] = assignment;
    if (key === "listen") {
      const unquoted = /^["']([^"']+)["']$/.exec(value);
      const hostPort = unquoted?.[1] ?? value;
      const colon = hostPort.lastIndexOf(":");
      if (colon > 0) listenPort = portOf(hostPort.slice(colon + 1));
    } else if (key === "workload_port") {
      workloadPort = portOf(value.replace(/^["']|["']$/g, ""));
    }
  }
  flush();
  return pairs;
}

/** The same answer from the file on disk, distinguishing "unreadable" from "no ports". */
export function readIngressPairs(profileFile: string): IngressReadback {
  try {
    return { pairs: ingressPairsFrom(readFileSync(profileFile, "utf8")), unreadable: false };
  } catch {
    return { pairs: [], unreadable: true };
  }
}

/**
 * What a session is told about its dev-server port.
 *
 * Appended to the session's own `pi` arguments, NOT written into the profile: the profile belongs to the
 * operator (ADR-0021) and this is a fact about the session, not a grant. The wording names the bind as the
 * claim — try in order, first free one wins — because that is how two sessions share the list without a
 * coordinator.
 */
export function devPortPrompt(pairs: readonly IngressPair[]): string {
  const list = pairs
    .map((pair) => `${pair.workloadPort} (host relay ${pair.listenPort}, http://127.0.0.1:${pair.workloadPort} from inside this box)`)
    .join(", ");
  return (
    "Dev server: this box lets you listen on 127.0.0.1 at " + list + ", and on no other port. " +
    "A port is claimed by binding it: try them in that order, and if a bind fails with EADDRINUSE try the next. " +
    "The port is yours while the server runs and free again when the process exits. " +
    "No program other than the agent's own, and no MCP server, can bind a port at all — run the dev server " +
    "from your own shell, not from inside an MCP server."
  );
}

/**
 * Which of these ports are held right now, measured by trying to bind each and releasing it at once.
 *
 * A snapshot, not a reservation: the answer is stale the instant it is taken, so it is used to SHOW usage
 * and never to decide who gets a port. `EADDRINUSE` is the only answer counted as "in use"; anything else
 * is left out rather than reported as free, because an error that is not a bind conflict is not evidence
 * either way.
 */
export async function probeDevPorts(ports: readonly number[], host = "127.0.0.1"): Promise<number[]> {
  const inUse: number[] = [];
  await Promise.all(
    ports.map(
      (port) =>
        new Promise<void>((resolve) => {
          const server = createServer();
          server.once("error", (error: NodeJS.ErrnoException) => {
            if (error.code === "EADDRINUSE") inUse.push(port);
            resolve();
          });
          server.listen({ port, host, exclusive: true }, () => {
            server.close(() => resolve());
          });
        }),
    ),
  );
  inUse.sort((a, b) => a - b);
  return inUse;
}
