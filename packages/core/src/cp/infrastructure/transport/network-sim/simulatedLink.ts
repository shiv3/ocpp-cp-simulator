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
 * socket, so the text never left; or the `NotTransmittedError` that proved
 * it, which is kept.
 */
export function completionOf(
  settlement: Settlement,
  wroteNothing: boolean | NotTransmittedError,
): Error | undefined {
  switch (settlement.outcome) {
    case "written":
      return undefined;
    case "write_failed":
      if (wroteNothing instanceof NotTransmittedError) return wroteNothing;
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
  /** Set once a close, a terminate, a simulated disconnect or a later
   *  connection ended it: it takes no text from then on, whenever its inner
   *  close is reported. */
  ended?: boolean;
};

/** What the inner socket said of a text it took with `sendWithCompletion`. */
type InnerWrite = {
  error?: unknown;
  done: boolean;
  then?: (error: unknown) => void;
};

/** One send through the link: the token the controller hands back with its
 *  text and with every duplicate of it. */
type Transmission = {
  /** Set once the link proved a text of it did not reach the wire. */
  refused: boolean;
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
  // Set by the sink when the frame did not reach the wire: it refused it
  // without handing it to the inner socket, or the inner socket threw a
  // `NotTransmittedError`, which proves it did not send it. The pipeline
  // settles a frame synchronously after its sink returns, so the refusal
  // read there is that frame's.
  let refusedBeforeWire: NotTransmittedError | undefined;
  // The inner completion of the text the sink just wrote, read (and cleared)
  // by that text's settlement in the same way. Cleared before each text goes
  // in too: a duplicate the sink writes has no settlement to clear it, and a
  // text the simulation drops settles `written` with no write of its own.
  let lastWrite: InnerWrite | undefined;
  // Every send hands the controller a transmission of its own, which comes
  // back with the text and with each duplicate the simulation writes of it.
  // A transmission the link proved it did not send refuses its duplicates
  // too, or the caller, told the text never left, would see it reach the
  // CSMS (and may send it again). Keyed by the send and not by the text: two
  // sends of the same text are two transmissions, and a send never vouches
  // for another's duplicates.
  let disposed = false;

  const controller = new NetworkSimController(
    {
      writeUpstream(raw, token) {
        refusedBeforeWire = undefined;
        lastWrite = undefined;
        const transmission = token as Transmission | undefined;
        if (transmission?.refused === true) {
          throw refuse(
            "the simulated link proved the original not sent",
            transmission,
          );
        }
        const connection = current;
        if (
          connection === undefined ||
          connection.ended === true ||
          connection.socket.readyState !== WS_READY_STATE.OPEN
        ) {
          throw refuse("the simulated link has no open socket", transmission);
        }
        const { socket } = connection;
        if (
          socket.sendWithCompletion === undefined &&
          overflows(connection, raw)
        ) {
          throw refuse(
            "the WebSocket holds too many bytes unsent",
            transmission,
          );
        }
        try {
          if (socket.sendWithCompletion === undefined) {
            socket.send(raw);
            return;
          }
          const write: InnerWrite = { done: false };
          socket.sendWithCompletion(raw, (error) => {
            write.done = true;
            write.error = error;
            write.then?.(error);
          });
          lastWrite = write;
        } catch (error) {
          // A refusal the inner socket proves is kept; any other throw leaves
          // the outcome unknown.
          if (error instanceof NotTransmittedError) {
            refusedBeforeWire = error;
            if (transmission !== undefined) transmission.refused = true;
          }
          throw error;
        }
      },
      dispatchDownstream(raw) {
        current?.listener?.text(raw);
      },
      requestSimulatedDisconnect(reconnectDelayMs, ruleId, ruleType) {
        const connection = current;
        if (connection !== undefined) {
          // What the link holds settles, and the socket is dropped, before
          // the caller hears of it: a text it sends from its callback finds
          // the connection ended, and a callback that throws drops nothing.
          ending(connection);
          const { socket } = connection;
          if (socket.terminate !== undefined) socket.terminate();
          else socket.close(1001, "simulated connection loss");
        }
        options.onSimulatedDisconnect?.(reconnectDelayMs, ruleId, ruleType);
      },
      log: options.log,
    },
    options.chargePointId,
  );

  /** The sink's own refusal of a text of `transmission`, kept for the
   *  settlement of its frame and for the duplicates that follow it. */
  function refuse(
    message: string,
    transmission: Transmission | undefined,
  ): NotTransmittedError {
    refusedBeforeWire = new NotTransmittedError(message);
    if (transmission !== undefined) transmission.refused = true;
    return refusedBeforeWire;
  }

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
   *  for a text it took with its own completion. A completion that proves
   *  the text unsent refuses the duplicates of `transmission` still held. */
  const settle = (
    settlement: Settlement,
    done: (error?: unknown) => void,
    transmission: Transmission,
  ): void => {
    const write = lastWrite;
    lastWrite = undefined;
    const report = (error: unknown) => {
      const outcome = innerError(error);
      if (outcome instanceof NotTransmittedError) transmission.refused = true;
      done(outcome);
    };
    if (settlement.outcome !== "written" || write === undefined) {
      done(completionOf(settlement, refusedBeforeWire ?? false));
    } else if (write.done) {
      report(write.error);
    } else {
      write.then = report;
    }
  };

  /** Why `connection` takes no text, if it does not. */
  const closedFor = (connection: Connection): Error | undefined =>
    disposed ||
    connection.ended === true ||
    current !== connection ||
    connection.socket.readyState !== WS_READY_STATE.OPEN
      ? new NotTransmittedError("the simulated link's connection is closed")
      : undefined;

  /** Settle what the link holds for `connection` before it ends, so that a
   *  held text is not transmitted, whenever the inner close is reported. */
  const ending = (connection: Connection): void => {
    if (connection.ended === true) return;
    connection.ended = true;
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
        let accepted: boolean;
        try {
          accepted = controller.sendUpstream(
            text,
            (settlement) => {
              lastWrite = undefined;
              if (sync)
                refused = completionOf(settlement, refusedBeforeWire ?? false);
            },
            { refused: false } satisfies Transmission,
          );
        } catch (error) {
          // The pass-through path writes at once, outside the pipeline.
          lastWrite = undefined;
          throw refusedBeforeWire ?? error;
        } finally {
          sync = false;
        }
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
        const transmission: Transmission = { refused: false };
        try {
          accepted = controller.sendUpstream(
            text,
            (settlement) => settle(settlement, done, transmission),
            transmission,
          );
        } catch {
          lastWrite = undefined;
          // The pass-through path writes at once, outside the pipeline.
          done(refusedBeforeWire ?? new Error("the socket refused the text"));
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
            // Before the session hears of it: what the link still holds
            // settles `socket_closed`, never on the next connection.
            ending(connection);
            if (current === connection) current = undefined;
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
          // A connection opened before the previous one reported its close:
          // what the link holds for the previous one settles now, and never
          // reaches the new socket.
          if (current !== undefined && !disposed) ending(current);
          // Checked after that settlement, which may dispose the link.
          if (disposed) {
            // A late success: the link takes no connection after `dispose`.
            outcome.socket.close(1001, "simulated link disposed");
            return done({ kind: "network" });
          }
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
      if (current !== undefined) current.ended = true;
      current = undefined;
      controller.dispose();
    },
  };
}
