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

type Connection = { socket: ClientSocket; listener?: SocketListener };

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
 * - refused by the inner socket: another error, which leaves the outcome
 *   unknown.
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

  const controller = new NetworkSimController(
    {
      writeUpstream(raw) {
        refusedBeforeWire = false;
        const socket = current?.socket;
        if (socket === undefined || socket.readyState !== WS_READY_STATE.OPEN) {
          refusedBeforeWire = true;
          throw new NotTransmittedError(
            "the simulated link has no open socket",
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
        if (!controller.sendUpstream(text)) {
          throw new NotTransmittedError("the simulated link refused the text");
        }
      },
      sendWithCompletion(text, done) {
        let accepted: boolean;
        try {
          accepted = controller.sendUpstream(text, (settlement) =>
            done(completionOf(settlement, refusedBeforeWire)),
          );
        } catch (error) {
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
      close: (code, reason) => socket.close(code, reason),
      ...(socket.ping !== undefined && { ping: () => socket.ping?.() }),
      ...(socket.terminate !== undefined && {
        terminate: () => socket.terminate?.(),
      }),
      listen(listener) {
        connection.listener = listener;
        socket.listen({
          ...listener,
          text: (data) => controller.receiveDownstream(data),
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
          const connection: Connection = { socket: outcome.socket };
          current = connection;
          controller.onSocketOpen();
          done({ ...outcome, socket: wrap(connection) });
        },
        openOptions,
      );
    },
  };

  return { adapter, controller, dispose: () => controller.dispose() };
}
