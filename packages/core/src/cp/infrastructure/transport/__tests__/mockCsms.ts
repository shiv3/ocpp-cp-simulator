// Test-only mock CSMS WebSocket server backed by Bun.serve.
// Imported by *.bun.test.ts files (runs under `bun test`, not vitest).
import type { ServerWebSocket } from "bun";
import { tcpPort } from "../../../../test/bunServe";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { ChargerCapabilities } from "../../../domain/charge-point/ChargerCapabilities";
import { createChargePoint } from "../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";

export type OcppFrame = unknown[];

export interface MockCsmsConnection {
  frames: Array<{ raw: string; receivedAt: number }>;
  openedAt: number;
  closedAt: number | null;
  /** WebSocket ping frames the charge point sent on this connection (#406). */
  pings: number;
}

interface FrameWaiter {
  pred: (frame: OcppFrame) => boolean;
  resolve: (frame: OcppFrame) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface ConnectionWaiter {
  resolve: () => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface MockCsms {
  url: string;
  port: number;
  received: OcppFrame[];
  /** The `Authorization` header of every WebSocket upgrade request, in
   *  order (#724: the Basic credentials a station presents). */
  upgradeAuthorizations: Array<string | null>;
  /** The URL path of every WebSocket upgrade request, in order (#924: the
   *  identity a station connects under). */
  requestPaths: string[];
  /** Every WebSocket upgrade request as the CSMS saw it (#1092): the raw
   *  request target (path and query), the `Sec-WebSocket-Protocol` header and
   *  all headers, lower-cased. */
  upgradeRequests: Array<{
    target: string;
    protocols: string | null;
    headers: Record<string, string>;
  }>;
  waitForConnection: (timeoutMs?: number) => Promise<void>;
  waitForFrame: (
    pred: (f: OcppFrame) => boolean,
    timeoutMs?: number,
  ) => Promise<OcppFrame>;
  waitForCall: (
    action: string,
    timeoutMs?: number,
  ) => Promise<{ messageId: string; payload: unknown }>;
  replyCallResult: (messageId: string, payload: unknown) => void;
  send: (frame: OcppFrame) => void;
  /** Writes one text frame as given, JSON or not (#1060). */
  sendText: (raw: string) => void;
  stop: () => Promise<void>;
  closeCurrentConnection: (code?: number) => void;
  connections: () => MockCsmsConnection[];
  openCount: () => number;
  closeCount: () => number;
}

export interface MockCsmsOptions {
  /** Serve `wss://` with these TLS settings (#537: mutual TLS tests). */
  readonly tls?: {
    readonly cert: string;
    readonly key: string;
    /** Client CAs; with it the server requires a client certificate. */
    readonly clientCa?: string | readonly string[];
  };
  /** A fixed port, so a test can restart the CSMS where a station looks. */
  readonly port?: number;
  /**
   * Answer every 2.x StatusNotification with an empty CALLRESULT (default
   * true). A 2.x station sends one CALL at a time (OCPP-J §4.1.1, #708), so
   * an unanswered StatusNotification would hold back the CALL a test waits
   * for until MessageTimeout. A test that wants to see the station wait
   * turns this off.
   */
  readonly answerStatusNotifications?: boolean;
  /**
   * Answer every CALL but BootNotification (default false): `{}`, and an
   * Accepted idTokenInfo for Authorize. For tests that care about the
   * traffic and not about when the CSMS answers; a 2.x station waits for
   * each answer before it sends the next CALL (#708).
   */
  readonly answerCalls?: boolean;
}

export function startMockCsms(options: MockCsmsOptions = {}): MockCsms {
  const received: OcppFrame[] = [];
  const upgradeAuthorizations: Array<string | null> = [];
  const requestPaths: string[] = [];
  const upgradeRequests: MockCsms["upgradeRequests"] = [];
  const waiters = new Set<FrameWaiter>();
  const connectionWaiters = new Set<ConnectionWaiter>();
  const connectionsList: MockCsmsConnection[] = [];
  let currentConnection: MockCsmsConnection | null = null;
  let openCountValue = 0;
  let closeCountValue = 0;
  let socket: ServerWebSocket<unknown> | null = null;
  let stopPromise: Promise<void> | null = null;

  const tls = options.tls;
  const server = Bun.serve({
    port: options.port ?? 0,
    ...(tls
      ? {
          tls: {
            cert: tls.cert,
            key: tls.key,
            ...(tls.clientCa
              ? {
                  ca: [tls.clientCa].flat(),
                  requestCert: true,
                  rejectUnauthorized: true,
                }
              : {}),
          },
        }
      : {}),
    fetch(req, srv) {
      upgradeAuthorizations.push(req.headers.get("authorization"));
      requestPaths.push(new URL(req.url).pathname);
      const requestUrl = new URL(req.url);
      upgradeRequests.push({
        target: requestUrl.pathname + requestUrl.search,
        protocols: req.headers.get("sec-websocket-protocol"),
        headers: Object.fromEntries(req.headers.entries()),
      });
      if (srv.upgrade(req)) {
        return undefined;
      }
      return new Response("expected websocket upgrade", { status: 426 });
    },
    websocket: {
      open(ws) {
        socket = ws;
        // Create a new connection record
        currentConnection = {
          frames: [],
          openedAt: Date.now(),
          closedAt: null,
          pings: 0,
        };
        connectionsList.push(currentConnection);
        openCountValue++;
        for (const w of [...connectionWaiters]) {
          w.resolve(); // resolve() removes the waiter and clears its timer
        }
      },
      message(_ws, message) {
        const raw = typeof message === "string" ? message : message.toString();
        // Add frame to current connection's transcript if a connection is open
        if (currentConnection) {
          currentConnection.frames.push({ raw, receivedAt: Date.now() });
        }
        // #393: a raw expert frame may not be JSON; it is kept in the
        // transcript only.
        let frame: OcppFrame;
        try {
          frame = JSON.parse(raw) as OcppFrame;
        } catch {
          return;
        }
        received.push(frame);
        if (
          options.answerStatusNotifications !== false &&
          frame[0] === 2 &&
          frame[2] === "StatusNotification" &&
          typeof (frame[3] as { connectorStatus?: unknown } | undefined)
            ?.connectorStatus === "string"
        ) {
          // 2.x shape (1.6 says `status`).
          _ws.send(JSON.stringify([3, frame[1], {}]));
        }
        if (
          options.answerCalls === true &&
          frame[0] === 2 &&
          frame[2] !== "BootNotification" &&
          !(
            options.answerStatusNotifications !== false &&
            frame[2] === "StatusNotification"
          )
        ) {
          _ws.send(
            JSON.stringify([
              3,
              frame[1],
              frame[2] === "Authorize"
                ? { idTokenInfo: { status: "Accepted" } }
                : {},
            ]),
          );
        }
        for (const w of [...waiters]) {
          if (w.pred(frame)) {
            w.resolve(frame); // resolve() removes the waiter and clears its timer
          }
        }
      },
      ping() {
        if (currentConnection) currentConnection.pings++;
      },
      close() {
        // Mark current connection as closed
        if (currentConnection) {
          currentConnection.closedAt = Date.now();
        }
        closeCountValue++;
        socket = null;
      },
    },
  });
  const port = tcpPort(server);

  function waitForFrame(
    pred: (f: OcppFrame) => boolean,
    timeoutMs = 2000,
  ): Promise<OcppFrame> {
    const existing = received.find(pred);
    if (existing) {
      return Promise.resolve(existing);
    }
    return new Promise((resolve, reject) => {
      const waiter: FrameWaiter = {
        pred,
        timer: setTimeout(() => {
          waiters.delete(waiter);
          reject(new Error("Timed out waiting for frame"));
        }, timeoutMs),
        resolve: (frame) => {
          clearTimeout(waiter.timer);
          waiters.delete(waiter);
          resolve(frame);
        },
        reject: (err) => {
          clearTimeout(waiter.timer);
          waiters.delete(waiter);
          reject(err);
        },
      };
      waiters.add(waiter);
    });
  }

  return {
    url: `${tls ? "wss" : "ws"}://localhost:${port}/`,
    port,
    received,
    upgradeAuthorizations,
    requestPaths,
    upgradeRequests,
    waitForConnection(timeoutMs = 2000) {
      if (socket) {
        return Promise.resolve();
      }
      return new Promise((resolve, reject) => {
        const waiter: ConnectionWaiter = {
          timer: setTimeout(() => {
            connectionWaiters.delete(waiter);
            reject(new Error("Timed out waiting for connection"));
          }, timeoutMs),
          resolve: () => {
            clearTimeout(waiter.timer);
            connectionWaiters.delete(waiter);
            resolve();
          },
          reject: (err) => {
            clearTimeout(waiter.timer);
            connectionWaiters.delete(waiter);
            reject(err);
          },
        };
        connectionWaiters.add(waiter);
      });
    },
    waitForFrame,
    async waitForCall(action, timeoutMs) {
      const frame = await waitForFrame(
        (f) => f[0] === 2 && f[2] === action,
        timeoutMs,
      );
      return { messageId: frame[1] as string, payload: frame[3] };
    },
    replyCallResult(messageId, payload) {
      socket?.send(JSON.stringify([3, messageId, payload]));
    },
    send(frame) {
      socket?.send(JSON.stringify(frame));
    },
    sendText(raw) {
      socket?.send(raw);
    },
    closeCurrentConnection(code?: number) {
      if (socket) {
        socket.close(code);
      }
    },
    connections() {
      return [...connectionsList];
    },
    openCount() {
      return openCountValue;
    },
    closeCount() {
      return closeCountValue;
    },
    async stop() {
      // Idempotent: tests stop mid-body to assert waiter rejection and then
      // stop again in cleanup. A second `server.stop(true)` never settles, so
      // the first call's promise is what every later caller awaits.
      if (stopPromise) return stopPromise;
      for (const w of [...waiters]) {
        w.reject(new Error("mock CSMS stopped")); // reject() clears the timer and removes the waiter
      }
      for (const w of [...connectionWaiters]) {
        w.reject(new Error("mock CSMS stopped")); // reject() clears the timer and removes the waiter
      }
      // Bun 1.3: if the server closed a WebSocket itself (closeCurrentConnection),
      // `server.stop()` tears the listener down immediately but its promise
      // never settles. Awaiting it verbatim wedges test cleanup, so cap the
      // wait — by the time it elapses the port is already free.
      stopPromise = Promise.race([
        server.stop(true),
        new Promise<void>((resolve) => setTimeout(resolve, 50)),
      ]);
      await stopPromise;
    },
  };
}

const UUID_RE = /^[0-9a-fA-F-]{36}$/;
const ISO_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function normalizeValue(value: unknown): unknown {
  if (typeof value === "string") {
    if (UUID_RE.test(value)) return "<uuid>";
    if (ISO_TIMESTAMP_RE.test(value)) return "<ts>";
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => normalizeValue(item));
  }

  if (value && typeof value === "object") {
    const clone: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(
      value as Record<string, unknown>,
    )) {
      clone[key] = key === "seqNo" ? nested : normalizeValue(nested);
    }
    return clone;
  }

  return value;
}

/** Replace volatile fields (UUID message ids, timestamps) so transcripts can be snapshotted. */
export function normalizeTranscript(frames: OcppFrame[]): OcppFrame[] {
  return frames.map((frame) => normalizeValue(frame) as OcppFrame);
}

/** A 2.0.1 (or, with `version`, 2.1) charge point connected to `csms`, booted
 *  and past its first StatusNotification. */
export async function bootedV201ChargePoint(
  csms: MockCsms,
  id: string,
  version: "OCPP-2.0.1" | "OCPP-2.1" = "OCPP-2.0.1",
  chargerCapabilities?: ChargerCapabilities,
): Promise<ChargePoint> {
  const cp = createChargePoint(
    id,
    DefaultBootNotification,
    1,
    csms.url,
    null,
    null,
    null,
    {},
    [],
    version,
    chargerCapabilities ? { chargerCapabilities } : {},
  );
  cp.events.on("error", () => undefined);
  cp.connect();
  const boot = await csms.waitForCall("BootNotification");
  csms.replyCallResult(boot.messageId, {
    status: "Accepted",
    currentTime: "2026-09-17T00:00:00.000Z",
    interval: 300,
  });
  await csms.waitForFrame(
    (frame) => frame[0] === 2 && frame[2] === "StatusNotification",
  );
  return cp;
}

/** Matches the CALLRESULT or CALLERROR answering `messageId`. */
export const answerTo = (messageId: string) => (frame: OcppFrame) =>
  (frame[0] === 3 || frame[0] === 4) && frame[1] === messageId;
