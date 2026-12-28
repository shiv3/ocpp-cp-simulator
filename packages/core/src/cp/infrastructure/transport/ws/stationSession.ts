import { createStation, defineOffer } from "@open-ocpp-stack/ocpp-ts";
import { claimFrames } from "@open-ocpp-stack/ocpp-ts/rpc/testing";
import {
  close as closeConnection,
  connectWebSocket,
  type ClientAdapter,
  type ClientSocket,
  type SocketListener,
} from "@open-ocpp-stack/ocpp-ts/transports/websocket";
import { schemas as v16 } from "@open-ocpp-stack/ocpp-ts/validation/v16";
import { schemas as v201 } from "@open-ocpp-stack/ocpp-ts/validation/v201";
import { schemas as v21 } from "@open-ocpp-stack/ocpp-ts/validation/v21";
import type { OcppSocket } from "../wsUrlWithBasic";

/** The versions an OCPP-J station speaks, with the SDK's schema set of each. */
const OFFERS = {
  "1.6": () => defineOffer({ version: "1.6", binding: "json", schemas: v16 }),
  "2.0.1": () =>
    defineOffer({ version: "2.0.1", binding: "json", schemas: v201 }),
  "2.1": () => defineOffer({ version: "2.1", binding: "json", schemas: v21 }),
} as const;

export type SessionVersion = keyof typeof OFFERS;

/** The largest limit the SDK takes (2^31 - 1): no bound, in practice. */
const NO_BOUND = 2_147_483_647;

/** A JSON session, as `claimFrames` takes it. */
type JsonSession = Parameters<typeof claimFrames>[0];

/** What a station session hands back to the socket that owns it. */
export interface StationSessionHooks {
  /** Each text the CSMS sent, in order, which the session claimed. */
  readonly onText: (raw: string) => void;
  /**
   * Writes a text of the session through the network simulation, which
   * calls `done` once it knows what became of it: without an error once
   * written, with a `NotTransmittedError` when it never left.
   */
  readonly write: (raw: string, done?: (error?: unknown) => void) => void;
}

/**
 * One ocpp-ts station session over a socket that the station's own opener
 * already opened (security profiles, TLS, proxies and the refusal probe stay
 * the opener's until #1057). Lot 5 of the migration to ocpp-ts: the session
 * sits above the network simulation, which hands it every frame the CSMS
 * sent, and claims each one, so the station's own correlation still answers
 * every action. The station writes its own frames to the simulation, beside
 * the session; what the session writes goes through the same simulation
 * (`hooks.write`). The pings stay the station's.
 */
export interface StationSession {
  /**
   * Settles once the session reads frames: `true`, or `false` when the SDK
   * refused the connection (the reason went to `onRefused`), and the opener
   * then closes the socket. What the socket told before is kept for it.
   */
  readonly ready: Promise<boolean>;
  /** The socket's events: a text once the network simulation released it. */
  received(raw: string): void;
  closed(code: number, clean: boolean): void;
  errored(): void;
  /** Ends the session; the opener closes the socket. */
  dispose(): void;
}

/**
 * A one-shot client adapter: its `open` gives the socket it was handed, as
 * the SDK's `ClientSocket`. Events reach the SDK's listener once it listens,
 * the earlier ones first.
 */
function adopted(
  ws: OcppSocket,
  protocol: string,
  write: StationSessionHooks["write"],
) {
  const early: Array<(to: SocketListener) => void> = [];
  let listener: SocketListener | undefined;
  const tell = (event: (to: SocketListener) => void) => {
    if (listener) event(listener);
    else early.push(event);
  };
  const socket: ClientSocket = {
    get readyState() {
      return ws.readyState;
    },
    protocol,
    send: (text) => write(text),
    sendWithCompletion: (text, done) => write(text, done),
    // The opener closes the socket; its end reaches the session through
    // `closed`.
    close: () => {},
    listen(to) {
      listener = to;
      for (const event of early.splice(0)) event(to);
    },
  };
  const adapter: ClientAdapter = {
    open(_url, _protocols, _limits, done) {
      done({ kind: "open", socket });
      return () => {};
    },
  };
  return { adapter, tell };
}

/** Opens the session of one connection over `ws`, which is open. */
export function openStationSession(params: {
  readonly ws: OcppSocket;
  /** The subprotocol the opener checked. */
  readonly protocol: string;
  readonly version: SessionVersion;
  readonly url: string;
  readonly identity: string;
  readonly hooks: StationSessionHooks;
  readonly onRefused: (reason: string) => void;
}): StationSession {
  const { ws, version, hooks } = params;
  const { adapter, tell } = adopted(ws, params.protocol, hooks.write);
  const station = createStation({ offers: [OFFERS[version]()] });
  let connection: { readonly state: string } | undefined;
  let disposed = false;
  const ready = connectWebSocket(station, {
    url: params.url,
    identity: params.identity,
    client: adapter,
    // The station's PingTimer pings, and its opener timed the handshake.
    // Nor did the station bound the size of a text it reads (its socket
    // keeps `maxPayloadBytes`) or how long the network simulation holds a
    // text it writes. Past either bound the SDK would stop reading and ask
    // a close that `adopted` does not forward, leaving the socket open and
    // deaf; with no bound, the only close the SDK asks is that of `dispose`.
    limits: {
      pingIntervalMs: 0,
      maxFrameBytes: NO_BOUND,
      writeTimeoutMs: NO_BOUND,
    },
    onSession(opened) {
      claimFrames(opened as JsonSession, (frame) => {
        hooks.onText(frame.raw);
        return true;
      });
    },
  }).then(
    (connected) => {
      if (!connected.ok) {
        params.onRefused(connected.error.kind);
        return false;
      }
      connection = connected.value;
      if (disposed) void closeConnection(connected.value).catch(() => {});
      return true;
    },
    (error: unknown) => {
      params.onRefused(error instanceof Error ? error.message : String(error));
      return false;
    },
  );
  return {
    ready,
    received: (raw) => tell((to) => to.text(raw)),
    closed: (code, clean) => tell((to) => to.close(code, clean)),
    errored: () => tell((to) => to.error()),
    dispose() {
      disposed = true;
      if (connection !== undefined) {
        void closeConnection(connection as never).catch(() => {});
      }
    },
  };
}
