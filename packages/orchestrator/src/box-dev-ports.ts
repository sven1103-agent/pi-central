/**
 * The host loopback band a dev server runs in, probed for listeners and described to the session.
 *
 * ## Why the dev server runs on the host, not in the box
 *
 * A program in a box cannot listen on a network port, even on 127.0.0.1. Box's one exception,
 * `[[agent.ingress]]`, reaches only the agent process itself: measured on box 0.4.1 with an ingress row
 * declared, the agent command bound the workload port while `$BOX_SHELL_PATH -c 'node srv.js'` got EPERM.
 * Every command a coding agent starts goes through that shell, which Box translates as a leaf, and a leaf
 * gets an empty listen list. So a dev server inside a box cannot work for pi, and this module no longer
 * pretends it can.
 *
 * What does work is the reverse direction, and it was measured too: a leaf with
 * `network.contain_egress = false` — the shape the Playwright MCP server has in the reference profile —
 * fetched a server running on the host at 127.0.0.1:3150. A gateway-routed leaf got EPERM on the same
 * address. So the agent's browser can open a dev server the operator started on the host, and the
 * agent's own HTTP clients cannot.
 *
 * ## What this module does
 *
 * Nothing is allocated and nothing is written. It probes the band the profile permits (3100–3199) to say
 * which ports are listening right now, and it writes the short paragraph a session is told: the box
 * cannot bind, a host dev server is at http://127.0.0.1:<port>, open it with the browser.
 */
import { createServer } from "node:net";

/**
 * The loopback band a dev server is started in and the profile's loopback permits cover.
 *
 * A convention rather than a restriction: the Playwright browser reaches any host port, but the band is
 * what the policy names and what the probe scans, so "where is the dev server" has one answer.
 */
export const DEV_PORT_BAND = { from: 3100, to: 3199 } as const;

/** Every port the probe asks about. A range, so one edit to the profile covers whatever Vite chose. */
export function devPortCandidates(): number[] {
  const ports: number[] = [];
  for (let port = DEV_PORT_BAND.from; port <= DEV_PORT_BAND.to; port += 1) ports.push(port);
  return ports;
}

/**
 * Which of these ports have a listener on the host right now, measured by trying to bind each and releasing
 * it at once.
 *
 * `EADDRINUSE` means something is listening and is the only answer counted. A snapshot: a dev server that
 * starts a second later is simply not in it, and that is why the prompt says the operator passes the URL.
 */
export async function probeHostPorts(ports: readonly number[], host = "127.0.0.1"): Promise<number[]> {
  const listening: number[] = [];
  await Promise.all(
    ports.map(
      (port) =>
        new Promise<void>((resolve) => {
          const server = createServer();
          server.once("error", (error: NodeJS.ErrnoException) => {
            if (error.code === "EADDRINUSE") listening.push(port);
            resolve();
          });
          server.listen({ port, host, exclusive: true }, () => {
            server.close(() => resolve());
          });
        }),
    ),
  );
  listening.sort((a, b) => a - b);
  return listening;
}

/**
 * What a session is told about looking at its own UI work.
 *
 * Appended to the session's own `pi` arguments, never written into the profile (ADR-0021). The text is
 * fixed — the probed list of listening ports is not in it — so the session's argv is deterministic and the
 * operator passes the URL when they start a server after the session began. It states the two facts the
 * agent cannot measure cheaply itself: a port cannot be bound inside the box, and a host dev server is
 * reachable from the agent's browser.
 */
export function hostDevServerPrompt(): string {
  return (
    "Dev server: you cannot listen on a port inside this box, so a dev server cannot be started here. " +
    "To look at the UI you built, open the host's dev server in your browser (Playwright) at the URL the " +
    "operator gives you. A dev server started on the host is normally on http://127.0.0.1:<port>, in the " +
    "band " +
    DEV_PORT_BAND.from +
    "-" +
    DEV_PORT_BAND.to +
    ". If no dev server is available, build the front end and open its output from disk instead."
  );
}
