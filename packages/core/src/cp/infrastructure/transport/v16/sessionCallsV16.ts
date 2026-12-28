// Lot 5 of the migration to ocpp-ts: which 1.6 CALLs the ocpp-ts session
// correlates, and how the serial queue hands one over.
import type { OCPPWebSocket } from "../OCPPWebSocket";
import type { GenerationToken, Settlement } from "../network-sim";
import { actionCatalog } from "@open-ocpp-stack/ocpp-ts/model";
import type { OCPPAction } from "../../../domain/types/OcppTypes";

/**
 * The 1.6 actions whose CALLs the ocpp-ts session correlates: every CALL the
 * SDK's catalog has a station send, the security extension's included. The
 * station correlates them itself when no session runs (2.x, a socket
 * without sessions).
 */
export const SESSION_ACTIONS_V16: ReadonlySet<string> = new Set(
  Object.entries(actionCatalog["1.6"])
    .filter(([, rules]) => rules.CALL.some((c) => c.sender === "station"))
    .map(([action]) => action),
);

/** What the serial queue writes its CALLs with. `callThroughSession` is
 *  absent from a socket that runs no session. */
export type SerialCallSocket = Pick<
  OCPPWebSocket,
  "isConnected" | "currentGeneration" | "sendAction"
> &
  Partial<Pick<OCPPWebSocket, "callThroughSession">>;

/** The serial queue's slot for a CALL not written yet. */
export interface QueuedSlot {
  readonly phase: "queued";
  readonly action: OCPPAction;
  readonly id: string;
  /** The ocpp-ts session took it, and times it once it is written. */
  viaSession?: boolean;
  /** #1692: the session took it and has not handed its text to the network
   *  simulation yet (a few microtasks: the SDK writes asynchronously). A
   *  Hard reset waits for it as for one written. */
  handing?: boolean;
}

/**
 * Writes the CALL at the head of the serial queue, which still decides when
 * each one goes (OCPP-J 1.6 §4.1.1): through the session for an action it
 * owns, which then times it (`viaSession`), else as the station's own.
 * Returns what `sendAction` returns.
 */
export function sendSerialCall(
  socket: SerialCallSocket,
  call: QueuedSlot,
  payload: unknown,
  gen: GenerationToken,
  on: {
    /** How long the session waits for the reply once the CALL is written. */
    readonly responseMs: number;
    readonly settled: (settlement: Settlement) => void;
    readonly timedOut: () => void;
    /** #1692: the session handed its text to the network simulation (a
     *  Hard reset waiting on it while it was being handed re-asks). */
    readonly handed: () => void;
  },
): boolean {
  const viaSession =
    SESSION_ACTIONS_V16.has(call.action) &&
    socket.callThroughSession?.(call.id, call.action, payload, gen, {
      responseMs: on.responseMs,
      settled: on.settled,
      timedOut: on.timedOut,
      handed: () => {
        call.handing = false;
        on.handed();
      },
    });
  call.viaSession = call.handing = viaSession === true;
  return (
    call.viaSession ||
    socket.sendAction(
      call.id,
      call.action,
      payload as Parameters<OCPPWebSocket["sendAction"]>[2],
      gen,
      on.settled,
    )
  );
}
