import { NotTransmittedError } from "@open-ocpp-stack/ocpp-ts/rpc";
import type {
  ClientAdapter,
  ClientSocket,
  SocketListener,
} from "@open-ocpp-stack/ocpp-ts/transports/websocket";
import { WS_READY_STATE } from "../ws/readyState";
import {
  NetworkSimController,
  type DisconnectRuleType,
} from "./NetworkSimController";
import type { Settlement } from "./NetworkSimPipeline";

export interface SimulatedLinkOptions {
  readonly chargePointId: string;
  /**
   * The `maxBufferedBytes` given to `connectWebSocket`, 4 MiB (the SDK's
   * default) if absent. ocpp-ts checks it only on a socket without
   * `sendWithCompletion`, which the wrapped socket always has, and does not
   * hand it to `ClientAdapter.open`; so the link checks it itself before a
   * text reaches an inner socket that reports no completion.
   */
  readonly maxBufferedBytes?: number;
  readonly log: (message: string) => void;
  /**
   * A disconnect rule fired. The link has dropped the connection; holding the
   * next connection back for `reconnectDelayMs` is the caller's (#1056: the
   * connection gate).
   */
  readonly onSimulatedDisconnect?: (
    reconnectDelayMs: number,
    ruleId: string,
    ruleType: DisconnectRuleType,
  ) => void;
}

export interface SimulatedLink {
  /** The adapter to give `connectWebSocket`: the inner one, behind the simulation. */
  readonly adapter: ClientAdapter;
  /** The simulation of every connection the adapter opens: rules, bandwidth, faults. */
  readonly controller: NetworkSimController;
  /** Drops every frame the link holds, which settles `disposed`. */
  dispose(): void;
}

/**
 * What a settlement tells a session about its text: nothing once written (or
 * lost on the simulated wire), a `NotTransmittedError` when the simulation
 * dropped it before any socket took it, another error when a socket refused
 * it. `wroteNothing`: a `write_failed` came from a sink that found no open
 * socket, so the text never left.
 */
export function completionOf(
  settlement: Settlement,
  wroteNothing: boolean,
): Error | undefined {
  switch (settlement.outcome) {
    case "written":
      return undefined;
    case "write_failed":
      return wroteNothing
        ? new NotTransmittedError("the simulated link had no open socket")
        : new Error("the socket refused the text");
    default:
      return new NotTransmittedError(
        `the simulated link dropped the text: ${settlement.outcome}`,
      );
  }
}

type Connection = {
  socket: ClientSocket;
  /** The most bytes its inner socket may hold unsent (`maxBufferedBytes`). */
  maxBufferedBytes?: number;
  listener?: SocketListener;
};

/** What the inner socket said of a text it took with `sendWithCompletion`. */
type InnerWrite = {
  error?: unknown;
  done: boolean;
  then?: (error: unknown) => void;
};

const utf8 = new TextEncoder();

/**
 * The simulator's network simulation as an ocpp-ts `ClientAdapter` decorator
 * (#1056, ocpp-ts#471). The session above it owns the RPC correlation; the
 * link only delays, throttles, rewrites, drops or duplicates the texts in
 * between, and tells the session what became of each one it holds:
 *
 * - written to the inner socket, or lost on the simulated wire (a frame
 *   fault): `done()`, as a real network gives no proof of loss;
 * - dropped before it reached the inner socket (the connection closed or the
 *   link was disposed while it was held, the queue was over its budget, or
 *   its release found no open socket): `NotTransmittedError`, so the CALL
 *   fails as not handed over and its sender keeps custody of it;
 * - refused by the inner socket, at once or through its own completion:
 *   another error, which leaves the outcome unknown;
 * - over `maxBufferedBytes` of an inner socket that reports no completion
 *   (the check ocpp-ts makes on such a socket, which a wrapped one skips):
 *   `NotTransmittedError`.
 *
 * One controller serves every connection of the station, so the rules, their
 * random draws and the bandwidth caps outlive a reconnection, as they do in
 * `OCPPWebSocket`.
 */
export function simulatedLink(
  inner: ClientAdapter,
  options: SimulatedLinkOptions,
): SimulatedLink {
  let current: Connection | undefined;
  // Set by the sink when it refuses a frame without handing it to the inner
  // socket. The pipeline settles a frame synchronously after its sink
  // returns, so the flag read there is that frame's.
  let refusedBeforeWire = false;
  // The inner completion of the text the sink just wrote, read (and cleared)
  // by that text's settlement in the same way. Cleared before each text goes
  // in too: a duplicate the sink writes has no settlement to clear it, and a
  // text the simulation drops settles `written` with no write of its own.
  let lastWrite: InnerWrite | undefined;
  let disposed = false;

  const controller = new NetworkSimController(
    {
      writeUpstream(raw) {
        refusedBeforeWire = false;
        lastWrite = undefined;
        const socket = current?.socket;
        if (socket === undefined || socket.readyState !== WS_READY_STATE.OPEN) {
          refusedBeforeWire = true;
          throw new NotTransmittedError(
            "the simulated link has no open socket",
          );
        }
        if (socket.sendWithCompletion !== undefined) {
          const write: InnerWrite = { done: false };
          socket.sendWithCompletion(raw, (error) => {
            write.done = true;
            write.error = error;
            write.then?.(error);
          });
          lastWrite = write;
          return;
        }
        if (overflows(current!, raw)) {
          refusedBeforeWire = true;
          throw new NotTransmittedError(
            "the WebSocket holds too many bytes unsent",
          );
        }
        socket.send(raw);
      },
      dispatchDownstream(raw) {
        current?.listener?.text(raw);
      },
      requestSimulatedDisconnect(reconnectDelayMs, ruleId, ruleType) {
        const socket = current?.socket;
        options.onSimulatedDisconnect?.(reconnectDelayMs, ruleId, ruleType);
        if (socket === undefined) return;
        if (socket.terminate !== undefined) socket.terminate();
        else socket.close(1001, "simulated connection loss");
      },
      log: options.log,
    },
    options.chargePointId,
  );

  /** As ocpp-ts counts it for a socket without completion. */
  function overflows(connection: Connection, raw: string): boolean {
    const held = connection.socket.bufferedAmount;
    const max = connection.maxBufferedBytes;
    if (max === undefined || held === undefined || !(held > 0)) return false;
    return held + utf8.encode(raw).byteLength > max;
  }

  const innerError = (error: unknown): Error | undefined => {
    if (error === undefined || error === null) return undefined;
    return error instanceof NotTransmittedError
      ? error
      : new Error("the socket failed to write the text");
  };

  /** Tell `done` what became of a text, once the inner socket has said so
   *  for a text it took with its own completion. */
  const settle = (
    settlement: Settlement,
    done: (error?: unknown) => void,
  ): void => {
    const write = lastWrite;
    lastWrite = undefined;
    if (settlement.outcome !== "written" || write === undefined) {
      done(completionOf(settlement, refusedBeforeWire));
    } else if (write.done) {
      done(innerError(write.error));
    } else {
      write.then = (error) => done(innerError(error));
    }
  };

  /** Why `connection` takes no text, if it does not. */
  const closedFor = (connection: Connection): Error | undefined =>
    disposed ||
    current !== connection ||
    connection.socket.readyState !== WS_READY_STATE.OPEN
      ? new NotTransmittedError("the simulated link's connection is closed")
      : undefined;

  /** Settle what the link holds for `connection` before it ends, so that a
   *  held text is not transmitted, whenever the inner close is reported. */
  const ending = (connection: Connection): void => {
    if (current === connection) {
      controller.shutdownPipelines({ reason: "socket_closed" });
    }
  };

  const wrap = (connection: Connection): ClientSocket => {
    const { socket } = connection;
    return {
      get readyState() {
        return socket.readyState;
      },
      get protocol() {
        return socket.protocol;
      },
      get extensions() {
        return socket.extensions;
      },
      get bufferedAmount() {
        return socket.bufferedAmount;
      },
      send(text) {
        const closed = closedFor(connection);
        if (closed !== undefined) throw closed;
        // A refusal the pipeline settles before returning is the caller's.
        let sync = true;
        let refused: Error | undefined;
        lastWrite = undefined;
        const accepted = controller.sendUpstream(text, (settlement) => {
          lastWrite = undefined;
          if (sync) refused = completionOf(settlement, refusedBeforeWire);
        });
        sync = false;
        if (!accepted) {
          throw new NotTransmittedError("the simulated link refused the text");
        }
        if (refused !== undefined) throw refused;
      },
      sendWithCompletion(text, done) {
        const closed = closedFor(connection);
        if (closed !== undefined) return done(closed);
        let accepted: boolean;
        lastWrite = undefined;
        try {
          accepted = controller.sendUpstream(text, (settlement) =>
            settle(settlement, done),
          );
        } catch (error) {
          lastWrite = undefined;
          // The pass-through path writes at once, outside the pipeline.
          done(
            refusedBeforeWire
              ? error
              : new Error("the socket refused the text"),
          );
          return;
        }
        if (!accepted) {
          done(new NotTransmittedError("the simulated link refused the text"));
        }
      },
      close(code, reason) {
        ending(connection);
        socket.close(code, reason);
      },
      ...(socket.ping !== undefined && { ping: () => socket.ping?.() }),
      ...(socket.terminate !== undefined && {
        terminate() {
          ending(connection);
          socket.terminate?.();
        },
      }),
      listen(listener) {
        connection.listener = listener;
        socket.listen({
          ...listener,
          // A connection a later one replaced reads into no session.
          text: (data) => {
            if (current === connection) controller.receiveDownstream(data);
          },
          close(code, clean) {
            if (current === connection) {
              // Before the session hears of it: what the link still holds
              // settles `socket_closed`, never on the next connection.
              controller.shutdownPipelines({ reason: "socket_closed" });
              current = undefined;
            }
            listener.close(code, clean);
          },
        });
      },
    };
  };

  const adapter: ClientAdapter = {
    ...(inner.capabilities !== undefined && {
      capabilities: inner.capabilities,
    }),
    open(url, protocols, limits, done, openOptions) {
      return inner.open(
        url,
        protocols,
        limits,
        (outcome) => {
          if (outcome.kind !== "open") return done(outcome);
          const connection: Connection = {
            socket: outcome.socket,
            maxBufferedBytes: options.maxBufferedBytes ?? 4 * 1024 * 1024,
          };
          current = connection;
          controller.onSocketOpen();
          done({ ...outcome, socket: wrap(connection) });
        },
        openOptions,
      );
    },
  };

  return {
    adapter,
    controller,
    dispose() {
      disposed = true;
      current = undefined;
      controller.dispose();
    },
  };
}
