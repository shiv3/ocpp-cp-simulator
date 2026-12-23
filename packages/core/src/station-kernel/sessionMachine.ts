import type {
  CableState,
  EnergyTransfer,
  EvseState,
  PendingStart,
  SessionState,
  StationPolicy,
} from "./document";

/**
 * The session (transaction) state machine, as pure functions.
 *
 *   none --RequestStart--> authorizing --accepted--> open --stop--> finishing
 *     \------------- RequestStart (no authorization needed) ------^
 *
 * `authorizing` is the EVSE's `pendingStart`; `open` is a `SessionState`;
 * `finishing` is the EVSE flag that lasts until the EVSE is left. Inside
 * `open` the energy path is derived from facts, never set directly.
 */

export type SessionPhase = "none" | "authorizing" | "open" | "finishing";

export function sessionPhaseOf(evse: EvseState): SessionPhase {
  if (evse.sessionId !== null) return "open";
  if (evse.pendingStart !== null) return "authorizing";
  return evse.finishing ? "finishing" : "none";
}

/** Why a start cannot happen now, or null. Evaluated at every step of a
 *  start: when it is requested and again when its authorization arrives. */
export function startRefusal(
  evse: EvseState | undefined,
  connectorId: number,
  stationOperative: boolean,
): string | null {
  if (!evse) return "unknown-evse";
  const connector = evse.connectors[connectorId];
  if (!connector) return "unknown-connector";
  if (evse.sessionId !== null) return "session-open";
  if (
    !stationOperative ||
    evse.availability !== "operative" ||
    connector.availability !== "operative"
  ) {
    return "inoperative";
  }
  if (connector.faulted) return "connector-faulted";
  if (
    evse.activeConnectorId !== null &&
    evse.activeConnectorId !== connectorId
  ) {
    return "evse-busy";
  }
  return null;
}

export interface EnergyFacts {
  readonly cable: CableState;
  readonly evReady: boolean;
  readonly confirmed: boolean;
  readonly evseSuspended: boolean;
}

/** What the energy path does, given the facts. The only place that decides. */
export function energyTransferOf(
  facts: EnergyFacts,
  policy: StationPolicy,
): EnergyTransfer {
  if (facts.cable === "unplugged") return "idle";
  if (policy.energyRequiresStartConfirmation && !facts.confirmed) return "idle";
  if (facts.evseSuspended) return "suspendedEVSE";
  return facts.evReady ? "charging" : "suspendedEV";
}

export function openSession(
  evseId: number,
  start: PendingStart,
  at: number,
  meterStartWh: number,
): SessionState {
  return {
    id: start.sessionId,
    evseId,
    connectorId: start.connectorId,
    token: start.token,
    startedAt: at,
    startTrigger: start.trigger,
    remoteStartId: start.remoteStartId,
    meterStartWh,
    confirmed: false,
    evseSuspended: false,
    energyTransfer: "idle",
  };
}

/** The power the EVSE delivers now, in watts: a stand-in for the operating
 *  point resolver the real station plugs in here. */
export function deliveredPowerW(
  session: SessionState | null,
  evse: EvseState,
): number {
  return session?.energyTransfer === "charging" ? evse.ev.maxPowerW : 0;
}
