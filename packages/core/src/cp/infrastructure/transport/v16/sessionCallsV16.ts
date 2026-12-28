// Lot 5 of the migration to ocpp-ts: which 1.6 CALLs the ocpp-ts session
// correlates, and how the serial queue hands one over.
import type { OCPPWebSocket } from "../OCPPWebSocket";
import type { GenerationToken, Settlement } from "../network-sim";
import { OCPPAction } from "../../../domain/types/OcppTypes";

/**
 * The 1.6 actions whose CALLs the ocpp-ts session correlates, one family per
 * step of lot 5. The station correlates every other one, and every one when
 * no session runs (2.x, a socket without sessions).
 */
export const SESSION_ACTIONS_V16: ReadonlySet<OCPPAction> = new Set([
  OCPPAction.Heartbeat,
  OCPPAction.StatusNotification,
  OCPPAction.Authorize,
  OCPPAction.BootNotification,
]);

/** What the serial queue writes its CALLs with. `callThroughSession` is
 *  absent from a socket that runs no session. */
export type SerialCallSocket = Pick<
  OCPPWebSocket,
  "isConnected" | "currentGeneration" | "sendAction"
> &
  Partial<Pick<OCPPWebSocket, "callThroughSession">>;

/**
 * Writes the CALL at the head of the serial queue, which still decides when
 * each one goes (OCPP-J 1.6 §4.1.1): through the session for an action it
 * owns, which then times it (`bySession`), else as the station's own.
 * Returns what `sendAction` returns.
 */
export function sendSerialCall(
  socket: SerialCallSocket,
  call: { readonly id: string; readonly action: OCPPAction },
  payload: unknown,
  gen: GenerationToken,
  on: {
    /** How long the session waits for the reply once the CALL is written. */
    readonly responseMs: number;
    readonly settled: (settlement: Settlement, bySession: boolean) => void;
    readonly timedOut: () => void;
  },
): boolean {
  const viaSession =
    SESSION_ACTIONS_V16.has(call.action) &&
    socket.callThroughSession?.(call.id, call.action, payload, gen, {
      responseMs: on.responseMs,
      settled: (settlement) => on.settled(settlement, true),
      timedOut: on.timedOut,
    });
  return (
    viaSession === true ||
    socket.sendAction(
      call.id,
      call.action,
      payload as Parameters<OCPPWebSocket["sendAction"]>[2],
      gen,
      (settlement) => on.settled(settlement, false),
    )
  );
}
