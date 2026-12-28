// Lot 6 of the migration to ocpp-ts: which 2.x CALLs the ocpp-ts session
// correlates, and how the call pipeline hands one over.
import { actionCatalog } from "@open-ocpp-stack/ocpp-ts/model";
import type { OCPPWebSocket } from "../OCPPWebSocket";
import type { GenerationToken, Settlement } from "../network-sim";

const stationCalls = (version: "2.0.1" | "2.1") =>
  Object.entries(actionCatalog[version])
    .filter(([, rules]) => rules.CALL.some((c) => c.sender === "station"))
    .map(([action]) => action);

/**
 * The 2.x actions whose CALLs the ocpp-ts session correlates: every CALL the
 * SDK's catalog has a 2.0.1 or 2.1 station send, but TransactionEvent, whose
 * delivery keeps its own MessageTimeout and retries (#528) for now.
 */
export const SESSION_ACTIONS_V2: ReadonlySet<string> = new Set(
  [...stationCalls("2.0.1"), ...stationCalls("2.1")].filter(
    (action) => action !== "TransactionEvent",
  ),
);

/** What the call pipeline writes its CALLs with. `callThroughSession` is
 *  absent from a socket that runs no session. */
export type PipelineSocket = Pick<
  OCPPWebSocket,
  "isConnected" | "currentGeneration" | "sendAction"
> &
  Partial<Pick<OCPPWebSocket, "callThroughSession">>;

/**
 * Writes the CALL that holds the pipeline's slot, which still decides when
 * each one goes (OCPP-J Part 4 §4.1.1): through the session for an action it
 * owns, which then times it and tells `took`, else as the station's own.
 * Returns what `sendAction` returns.
 */
export function sendCallV2(
  socket: PipelineSocket,
  call: { readonly id: string; readonly action: string },
  payload: unknown,
  gen: GenerationToken,
  on: {
    /** How long the session waits for the reply once the CALL is written. */
    readonly responseMs: number;
    readonly timedOut: () => void;
    readonly took: () => void;
  },
  settled: (settlement: Settlement) => void,
): boolean {
  if (
    SESSION_ACTIONS_V2.has(call.action) &&
    socket.callThroughSession?.(call.id, call.action, payload, gen, {
      responseMs: on.responseMs,
      settled,
      timedOut: on.timedOut,
      handed: () => {},
    })
  ) {
    on.took();
    return true;
  }
  return socket.sendAction(
    call.id,
    call.action as Parameters<OCPPWebSocket["sendAction"]>[1],
    payload as Parameters<OCPPWebSocket["sendAction"]>[2],
    gen,
    settled,
  );
}
