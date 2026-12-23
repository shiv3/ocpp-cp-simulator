import type {
  CableState,
  EnergyTransfer,
  EvseState,
  StationDocument,
} from "./document";

/**
 * The connector state machine, as pure functions.
 *
 * Stored are facts (`EvseState`, `ConnectorState`); the status of a connector
 * is derived from them, so it cannot disagree with them. `connectorPhaseOf`
 * is the version-neutral status; OCPP 1.6 `ChargePointStatus` and OCPP 2.x
 * `ConnectorStatus` are two projections of the same view (`adapters/*`).
 */

/** The facts one connector's status depends on, gathered from its EVSE. */
export interface ConnectorView {
  /** Station, EVSE and connector are all operative. */
  readonly operative: boolean;
  readonly faulted: boolean;
  readonly cable: CableState;
  /** Somebody is at this connector without a cable. */
  readonly occupied: boolean;
  /** A session ended on this connector and it has not been left yet. */
  readonly finishing: boolean;
  readonly session: { readonly energyTransfer: EnergyTransfer } | null;
  /** Another connector of the same EVSE is in use. */
  readonly blockedBySibling: boolean;
}

export type ConnectorPhase =
  | "faulted"
  | "unavailable"
  | "blocked"
  | "inSession"
  | "finishing"
  | "occupied"
  | "free";

export function connectorViewOf(
  doc: StationDocument,
  evseId: number,
  connectorId: number,
): ConnectorView {
  const evse = doc.evses[evseId];
  const connector = evse?.connectors[connectorId];
  if (!evse || !connector) {
    throw new RangeError(`no connector ${connectorId} on EVSE ${evseId}`);
  }
  const active = evse.activeConnectorId === connectorId;
  const session =
    active && evse.sessionId !== null ? doc.sessions[evse.sessionId] : null;
  return {
    operative:
      doc.availability === "operative" &&
      evse.availability === "operative" &&
      connector.availability === "operative",
    faulted: connector.faulted,
    cable: connector.cable,
    occupied: active && evse.occupied,
    finishing: active && evse.finishing,
    session: session ? { energyTransfer: session.energyTransfer } : null,
    blockedBySibling: evse.activeConnectorId !== null && !active,
  };
}

export function connectorPhaseOf(view: ConnectorView): ConnectorPhase {
  if (view.faulted) return "faulted";
  if (view.session) return "inSession";
  if (!view.operative) return "unavailable";
  if (view.blockedBySibling) return "blocked";
  if (view.finishing) return "finishing";
  if (view.occupied || view.cable === "plugged") return "occupied";
  return "free";
}

export type EvseInput =
  | { readonly type: "occupy"; readonly connectorId: number }
  | { readonly type: "vacate" }
  | { readonly type: "plugIn"; readonly connectorId: number }
  | { readonly type: "unplug" };

export type EvseTransition =
  | { readonly ok: true; readonly evse: EvseState }
  | { readonly ok: false; readonly reason: string };

const withCable = (
  evse: EvseState,
  connectorId: number,
  cable: CableState,
): EvseState => ({
  ...evse,
  connectors: {
    ...evse.connectors,
    [connectorId]: { ...evse.connectors[connectorId], cable },
  },
});

/** Give the EVSE back: nobody is at it, no cable, nothing is finishing. */
export function releaseEvse(evse: EvseState): EvseState {
  const active = evse.activeConnectorId;
  const unplugged =
    active === null ? evse : withCable(evse, active, "unplugged");
  return {
    ...unplugged,
    activeConnectorId: null,
    occupied: false,
    finishing: false,
  };
}

/**
 * The physical inputs of an EVSE. The guards are here and nowhere else: one
 * connector of an EVSE at a time, and no use of a connector that is faulted.
 */
export function reduceEvse(evse: EvseState, input: EvseInput): EvseTransition {
  switch (input.type) {
    case "occupy":
    case "plugIn": {
      const connector = evse.connectors[input.connectorId];
      if (!connector) return { ok: false, reason: "unknown-connector" };
      if (connector.faulted) return { ok: false, reason: "connector-faulted" };
      if (
        evse.activeConnectorId !== null &&
        evse.activeConnectorId !== input.connectorId
      ) {
        return { ok: false, reason: "evse-busy" };
      }
      const claimed = { ...evse, activeConnectorId: input.connectorId };
      return {
        ok: true,
        evse:
          input.type === "occupy"
            ? { ...claimed, occupied: true }
            : withCable(claimed, input.connectorId, "plugged"),
      };
    }
    case "vacate":
      if (evse.sessionId !== null) return { ok: false, reason: "in-session" };
      return { ok: true, evse: releaseEvse(evse) };
    case "unplug": {
      const active = evse.activeConnectorId;
      if (active === null || evse.connectors[active].cable === "unplugged") {
        return { ok: false, reason: "no-cable" };
      }
      const unplugged = withCable(evse, active, "unplugged");
      // The cable left: without a session and with nobody waiting, the EVSE
      // is free again.
      return {
        ok: true,
        evse:
          evse.sessionId === null && !evse.occupied
            ? releaseEvse(unplugged)
            : unplugged,
      };
    }
  }
}
