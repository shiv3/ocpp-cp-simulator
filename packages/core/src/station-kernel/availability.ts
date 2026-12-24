/**
 * Whether the station offers its connectors (docs/analyses/station-core.md,
 * slice `availability`), on three levels: the station, each EVSE, each
 * connector (OCPP 2.0.1 G03 / G04 Note 1). What a request set on one level stays
 * there; a connector is on offer when all three levels are Operative. Plain
 * JSON, absent while everything is Operative.
 *
 * An EVSE with one connector and that connector are the same outlet: they share
 * the connector's value, and `evses` never names such an EVSE.
 */
export type Availability = "Operative" | "Inoperative";

export interface AvailabilityState {
  /** The station as a whole is Inoperative. */
  readonly station?: true;
  /** The Inoperative EVSEs. */
  readonly evses?: readonly number[];
  /** The Inoperative connectors, by flat id. */
  readonly connectors?: readonly number[];
  /** A connector's own next value, for the end of its session. */
  readonly scheduled?: Readonly<Record<string, Availability>>;
  /** The connectors a request named since the station went Inoperative. */
  readonly namedSince?: readonly number[];
}

export type AvailabilityChange =
  | { readonly level: "station"; readonly to: Availability }
  | {
      readonly level: "evse";
      readonly evseId: number;
      readonly to: Availability;
    }
  | {
      readonly level: "connector";
      readonly connectorId: number;
      readonly to: Availability;
    }
  /** The station, its EVSEs and its connectors at once (OCPP 1.6 §5.2,
   *  connector 0). */
  | {
      readonly level: "all";
      readonly connectorIds: readonly number[];
      readonly to: Availability;
    }
  /** The connector's own value waits for the end of its session. */
  | {
      readonly level: "scheduled";
      readonly connectorId: number;
      readonly to: Availability;
    };

const listed = (
  ids: readonly number[] | undefined,
  id: number,
  on: boolean,
): readonly number[] => [
  ...(ids ?? []).filter((other) => other !== id),
  ...(on ? [id] : []),
];

const unscheduled = (
  state: AvailabilityState,
  connectorId: number,
): Readonly<Record<string, Availability>> => {
  const { [connectorId]: _gone, ...rest } = state.scheduled ?? {};
  return rest;
};

/** Without the keys that say nothing; `undefined` when none is left. */
function compact(state: AvailabilityState): AvailabilityState | undefined {
  const { station, evses, connectors, scheduled, namedSince } = state;
  const next: AvailabilityState = {
    ...(station && { station }),
    ...(evses?.length && { evses }),
    ...(connectors?.length && { connectors }),
    ...(scheduled && Object.keys(scheduled).length > 0 && { scheduled }),
    ...(station && namedSince?.length && { namedSince }),
  };
  return Object.keys(next).length === 0 ? undefined : next;
}

export function changeAvailability(
  current: AvailabilityState | undefined,
  change: AvailabilityChange,
): AvailabilityState | undefined {
  const state = current ?? {};
  const inoperative = change.to === "Inoperative";
  switch (change.level) {
    case "station":
      // A change of the station ends what waits at a connector, as it always
      // did.
      return compact({
        evses: state.evses,
        connectors: state.connectors,
        ...(inoperative && { station: true }),
      });
    case "all":
      return compact(
        inoperative ? { station: true, connectors: change.connectorIds } : {},
      );
    case "evse":
      return compact({
        ...state,
        evses: listed(state.evses, change.evseId, inoperative),
      });
    case "connector":
      return compact({
        ...state,
        connectors: listed(state.connectors, change.connectorId, inoperative),
        scheduled: unscheduled(state, change.connectorId),
        namedSince: listed(state.namedSince, change.connectorId, true),
      });
    case "scheduled":
      return compact({
        ...state,
        scheduled: { ...state.scheduled, [change.connectorId]: change.to },
      });
  }
}

/** The connector's own value, a scheduled one included. */
const ownOf = (state: AvailabilityState, connectorId: number): Availability =>
  state.scheduled?.[connectorId] ??
  (state.connectors?.includes(connectorId) ? "Inoperative" : "Operative");

/**
 * What a connector is once no session of its own holds it back.
 * `latestRequestWins` (OCPP 1.6, and a station without a topology, #628): a
 * request that names the connector counts although the station is Inoperative. It
 * is the one difference between the kinds of station; without it the three levels
 * always count.
 */
export function effectiveAvailability(
  state: AvailabilityState | undefined,
  at: { readonly connectorId: number; readonly evseId: number },
  latestRequestWins: boolean,
): Availability {
  if (state === undefined) return "Operative";
  const own = ownOf(state, at.connectorId);
  if (latestRequestWins && state.namedSince?.includes(at.connectorId)) {
    return own;
  }
  return state.station || state.evses?.includes(at.evseId)
    ? "Inoperative"
    : own;
}
