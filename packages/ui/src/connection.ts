/**
 * The UI's connection to the orchestrator.
 *
 * A thin, reconnecting client over the typed envelopes in `@pi-central/protocol`. It holds
 * **no derived state**: it receives, and hands events to a listener. Everything the UI shows
 * is computed from those events by `store.ts`, so the wire format stays the only contract and
 * a protocol change cannot silently diverge from a cached copy here.
 *
 * Reconnection is deliberate about one thing: a reconnect produces a fresh `snapshot`, which
 * is authoritative and replaces what the client believed. Merging instead would risk showing
 * a session as live after the orchestrator had stopped it — the one lie the UI must not tell,
 * because a live-looking session that is actually dead would swallow a prompt.
 */
import {
  PROTOCOL_VERSION,
  type Control,
  type Envelope,
  type Event,
  type ServerPayload,
} from "@pi-central/protocol";

export type ConnectionStatus = "connecting" | "open" | "closed";

export interface ConnectionHandlers {
  onEvent: (event: Event) => void;
  onStatus: (status: ConnectionStatus, detail?: string) => void;
}

/** Backoff schedule in ms. Bounded, because a local orchestrator restarts in seconds. */
const BACKOFF_MS = [500, 1000, 2000, 3000, 5000];

/** Whether a control may be sent to the currently known peer version. */
export function canSendControl(peerProtocol: number | undefined): boolean {
  return peerProtocol === PROTOCOL_VERSION;
}

/**
 * What to say when the two halves disagree about the wire version, or `undefined` when they agree.
 *
 * Split out of the socket handler because **this message is the entire value of the check**, and the
 * failure it guards is a message that says the wrong thing. Issue #8 added five wire kinds without
 * bumping `PROTOCOL_VERSION`, so the handshake agreed and the user met the mismatch as
 * `bad control: unknown kind 'listFiles'` — a symptom, from a connection that had just reported
 * itself compatible. The check exists to name the skew instead, so the check's wording is pinned by
 * a test rather than left inline where only a live socket could reach it.
 *
 * Both versions are named, and the recovery is a restart rather than a reload alone: in a dev
 * checkout the orchestrator is a long-running process holding the OLD module, so reloading the
 * browser cannot fix it.
 */
export function versionSkew(orchestratorProtocol: number): string | undefined {
  if (orchestratorProtocol === PROTOCOL_VERSION) return undefined;
  return (
    `protocol mismatch: the orchestrator speaks v${orchestratorProtocol} and this UI speaks ` +
    `v${PROTOCOL_VERSION}. Reload the UI; if that fails, restart the orchestrator.`
  );
}

export class Connection {
  #socket: WebSocket | undefined;
  #handlers: ConnectionHandlers;
  #url: string;
  #attempt = 0;
  #closedByUs = false;
  #status: ConnectionStatus = "connecting";
  #timer: ReturnType<typeof setTimeout> | undefined;
  #protocol: number | undefined;
  #opened: ((protocol: number | undefined) => void) | undefined;

  constructor(url: string, handlers: ConnectionHandlers) {
    this.#url = url;
    this.#handlers = handlers;
  }

  get status(): ConnectionStatus {
    return this.#status;
  }

  /**
   * The protocol version the peer announced in `hello`, or `undefined` before it has.
   *
   * Kept here rather than read off `InstallFacts` — where the same number also arrives — because this is the fact
   * the HANDSHAKE establishes, and one of its uses (issue #285) has to be decided BEFORE the first render, when no
   * snapshot has been seen. A page that asked for preferences on an older peer would get
   * `bad control: unknown kind 'getPrefs'`, which reads as a broken feature rather than as a version skew.
   */
  get protocol(): number | undefined {
    return this.#protocol;
  }

  /**
   * Resolve once the peer has announced its protocol version, or with `undefined` after `timeoutMs`.
   *
   * `undefined` is an ANSWER here, not a failure: the page's bootstrap has to proceed either way, and a socket that
   * never opened must not leave the window blank. Under strict matching it means the page cannot send controls yet;
   * the preference store reports that state separately from a closed socket.
   */
  handshake(timeoutMs: number): Promise<number | undefined> {
    if (this.#protocol !== undefined) return Promise.resolve(this.#protocol);
    return new Promise<number | undefined>((resolve) => {
      const timer = setTimeout(() => {
        this.#opened = undefined;
        resolve(undefined);
      }, timeoutMs);
      this.#opened = (protocol) => {
        clearTimeout(timer);
        this.#opened = undefined;
        resolve(protocol);
      };
    });
  }

  connect(): void {
    this.#closedByUs = false;
    this.#open();
  }

  #open(): void {
    this.#setStatus("connecting");

    let socket: WebSocket;
    try {
      socket = new WebSocket(this.#url);
    } catch (error) {
      // A malformed URL throws synchronously and retrying will not help.
      this.#setStatus("closed", (error as Error).message);
      return;
    }
    this.#socket = socket;

    socket.onopen = () => {
      this.#attempt = 0;
      /*
       * The version is cleared on every connection, not only on the first (issue #285).
       *
       * The orchestrator can be REPLACED under a page that stays open — that is the update case — and a stale
       * version would then say the new peer cannot keep preferences when it can, or the reverse. `undefined` is
       * "not reported yet", which every `supportsX` treats as unknown rather than as old.
       */
      this.#protocol = undefined;
      this.#setStatus("open");
    };

    socket.onmessage = (message) => {
      let payload: ServerPayload;
      try {
        payload = (JSON.parse(String(message.data)) as Envelope & { payload: ServerPayload }).payload;
      } catch {
        // A frame we cannot parse is a bug or a version mismatch, not a session event. Report
        // it rather than dropping it, so it is visible in the UI.
        this.#handlers.onEvent({ kind: "error", message: "received a malformed frame from the orchestrator" });
        return;
      }
      if (payload.kind === "hello") {
        this.#protocol = payload.protocol;
        this.#opened?.(payload.protocol);
        const skew = versionSkew(payload.protocol);
        if (skew !== undefined) this.#handlers.onEvent({ kind: "error", message: skew });
        return;
      }
      this.#handlers.onEvent(payload);
    };

    socket.onerror = () => {
      // `error` carries nothing useful in browsers; the `close` handler reports the reason.
    };

    socket.onclose = () => {
      this.#socket = undefined;
      if (this.#closedByUs) {
        this.#setStatus("closed");
        return;
      }
      const wait = BACKOFF_MS[Math.min(this.#attempt, BACKOFF_MS.length - 1)]!;
      this.#attempt += 1;
      this.#setStatus("closed", `reconnecting in ${(wait / 1000).toFixed(1)}s`);
      this.#timer = setTimeout(() => this.#open(), wait);
    };
  }

  #setStatus(status: ConnectionStatus, detail?: string): void {
    this.#status = status;
    this.#handlers.onStatus(status, detail);
  }

  /** Send a control message. Returns false when the socket or protocol handshake is not ready. */
  send(control: Control): boolean {
    if (this.#socket?.readyState !== WebSocket.OPEN) return false;
    if (!canSendControl(this.#protocol)) return false;
    const envelope: Envelope = {
      dir: "client→orchestrator",
      protocol: PROTOCOL_VERSION,
      payload: control,
    };
    this.#socket.send(JSON.stringify(envelope));
    return true;
  }

  disconnect(): void {
    this.#closedByUs = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#socket?.close(1000, "client disconnected");
    this.#socket = undefined;
  }
}

/**
 * Where the socket lives.
 *
 * Same-origin `/ws` by default, so ADR-0006's `connect-src 'self'` CSP is truthful. A direct
 * `ws://127.0.0.1:<port>` would require widening that directive, which is why the dev server
 * proxies instead (see `vite.config.ts`).
 */
export function socketUrl(): string {
  const override = import.meta.env["VITE_PI_CENTRAL_WS"];
  if (typeof override === "string" && override.length > 0) return override;
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/ws`;
}
