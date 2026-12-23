import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { Connector } from "../../../domain/connector/Connector";
import {
  DER_CONTROL_TYPES,
  DerControlStore,
  type DerControlType,
} from "../../../domain/der/DerControlStore";
import type { BidirectionalCapability } from "../../../domain/v2x/V2xSchedule";

/**
 * What a bidirectional station remembers between 2.1 block Q / R messages
 * (#1159). Runtime state: it is rebuilt empty when the station is built, so
 * DER controls do not survive a restart yet (R01.FR.03).
 */
export interface V2xStationState {
  /** The DER controls the CSMS set (R04); `null` when no connector names a
   *  DER control type, in which case the station answers NotSupported. */
  readonly derControls: DerControlStore | null;
  /** The energy transfer modes the CSMS allows per transaction
   *  (NotifyAllowedEnergyTransfer, Q02). */
  readonly allowedEnergyTransfer: Map<string, readonly string[]>;
}

// Keyed by the station so the state lives and dies with it.
const STATES = new WeakMap<object, V2xStationState>();

type Station = Pick<ChargePoint, "connectors">;

/** The discharge side of `connector`, `undefined` for one that only charges. */
export function bidirectionalOf(
  connector: Pick<Connector, "meterRealism">,
): BidirectionalCapability | undefined {
  return connector.meterRealism?.bidirectional;
}

/** Whether any connector of the station is bidirectional: the opt-in that
 *  switches the 2.1 V2X and DER handlers from their fixed refusals. */
export function isBidirectionalStation(
  // Absent in a context built without a station (unit tests).
  chargePoint: Station | undefined,
): boolean {
  for (const connector of chargePoint?.connectors?.values() ?? []) {
    if (bidirectionalOf(connector)) return true;
  }
  return false;
}

function supportedDerControls(chargePoint: Station): DerControlType[] {
  const named = new Set<string>();
  for (const connector of chargePoint.connectors.values()) {
    for (const type of bidirectionalOf(connector)?.derControls ?? []) {
      named.add(type);
    }
  }
  return DER_CONTROL_TYPES.filter((type) => named.has(type));
}

/** The station's V2X state, created on first use. */
export function v2xStateOf(chargePoint: Station | undefined): V2xStationState {
  if (!chargePoint?.connectors) {
    return { derControls: null, allowedEnergyTransfer: new Map() };
  }
  let state = STATES.get(chargePoint);
  if (!state) {
    const supported = supportedDerControls(chargePoint);
    state = {
      derControls: supported.length > 0 ? new DerControlStore(supported) : null,
      allowedEnergyTransfer: new Map(),
    };
    STATES.set(chargePoint, state);
  }
  return state;
}
