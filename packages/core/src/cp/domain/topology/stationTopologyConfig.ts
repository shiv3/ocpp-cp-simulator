import { StationTopology, type EvseSpec } from "./StationTopology";

/**
 * How a station groups its connectors into EVSEs (#628), as plain JSON.
 * Carried in `ChargePointTransportOptions.topology`. Absent means the 1:1
 * station: every connector is an EVSE of its own, as before.
 *
 * `evses[e - 1].connectors[c - 1]` is OCPP 2.x connector `c` of EVSE `e`. The
 * domain connectors (OCPP 1.6 `connectorId`, persisted `connector_id`,
 * control-plane `connector`) are numbered across the whole list, EVSE by EVSE:
 * with `[[a, b], [c]]`, connectors 1 and 2 are EVSE 1 and connector 3 is
 * EVSE 2.
 */
export interface StationTopologyConfig {
  readonly evses: ReadonlyArray<{
    readonly connectors: ReadonlyArray<{
      /** OCPP 2.x connector type (2.0.1 Part 2 ConnectorEnumType, e.g.
       *  `cCCS2`, `sType2`), at most 20 characters (2.1). */
      readonly connectorType?: string;
    }>;
  }>;
}

/** A sanity ceiling, far above any real charger. */
const MAX_CONNECTORS_PER_EVSE = 8;
const CONNECTOR_TYPE = /^[A-Za-z0-9-]{1,20}$/;

/**
 * Why `value` cannot be the topology of a station with `connectorCount`
 * connectors, or null when it can. The connectors of every EVSE together must
 * be exactly the station's connectors, so a topology can neither hide nor
 * invent one (1.6 §3.8: ids run 1..N without gaps).
 */
export function stationTopologyProblem(
  value: unknown,
  connectorCount: number,
): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return "topology must be an object";
  }
  const evses = (value as { evses?: unknown }).evses;
  if (!Array.isArray(evses)) return "topology.evses must be an array";
  let total = 0;
  for (const [index, evse] of evses.entries()) {
    const at = `topology.evses[${index}]`;
    if (typeof evse !== "object" || evse === null || Array.isArray(evse)) {
      return `${at} must be an object`;
    }
    const connectors = (evse as { connectors?: unknown }).connectors;
    if (!Array.isArray(connectors) || connectors.length === 0) {
      return `${at}.connectors must be a non-empty array`;
    }
    if (connectors.length > MAX_CONNECTORS_PER_EVSE) {
      return `${at} has more than ${MAX_CONNECTORS_PER_EVSE} connectors`;
    }
    for (const [at2, connector] of connectors.entries()) {
      const where = `${at}.connectors[${at2}]`;
      if (
        typeof connector !== "object" ||
        connector === null ||
        Array.isArray(connector)
      ) {
        return `${where} must be an object`;
      }
      const type = (connector as { connectorType?: unknown }).connectorType;
      if (
        type !== undefined &&
        (typeof type !== "string" || !CONNECTOR_TYPE.test(type))
      ) {
        return `${where}.connectorType must be 1-20 letters, digits or dashes`;
      }
    }
    total += connectors.length;
  }
  if (total !== connectorCount) {
    return `topology has ${total} connectors but the station has ${connectorCount}`;
  }
  return null;
}

/** The topology of a station with `connectorCount` connectors: the 1:1 station
 *  without a `config`. Throws on an invalid one. */
export function stationTopologyOf(
  config: StationTopologyConfig | undefined,
  connectorCount: number,
): StationTopology {
  if (!config) return StationTopology.identity(connectorCount);
  const problem = stationTopologyProblem(config, connectorCount);
  if (problem !== null) throw new Error(problem);
  const evses: EvseSpec[] = config.evses.map((evse) => ({
    connectors: evse.connectors.map((connector) =>
      connector.connectorType === undefined
        ? {}
        : { connectorType: connector.connectorType },
    ),
  }));
  return StationTopology.of(evses);
}
