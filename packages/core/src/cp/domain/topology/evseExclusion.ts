import { takesEvse } from "../../../station-kernel/evse";
import type { ChargePoint } from "../charge-point/ChargePoint";
import type { ConnectorRecord } from "../connector/ConnectorRecord";
import { EvseBusyError } from "../errors/EvseBusyError";
import { isOcpp2Version } from "../types/OcppVersion";

type Station = Pick<ChargePoint, "getConnector" | "topology">;

const siblingWith = (
  cp: Station,
  connectorId: number,
  holds: (record: ConnectorRecord) => boolean,
): number | undefined =>
  cp.topology.siblingsOf(connectorId).find((id) => {
    const record = cp.getConnector(id)?.record;
    return record !== undefined && holds(record);
  });

/** The other connector of the EVSE that is in use, if one is. */
export const evseTakenBy = (
  cp: Station,
  connectorId: number,
): number | undefined =>
  siblingWith(cp, connectorId, (record) => takesEvse(record.facts));

/** The other connector of the EVSE that is in use, or where a start waits for
 *  its authorization: no other start begins on the EVSE meanwhile. */
export const evseBusyWith = (
  cp: Station,
  connectorId: number,
): number | undefined =>
  siblingWith(
    cp,
    connectorId,
    (record) => takesEvse(record.facts) || record.pendingStart !== null,
  );

/** Throws when another connector of the EVSE is in use: no second cable goes
 *  in. */
export function assertEvseFree(cp: Station, connectorId: number): void {
  const taken = evseTakenBy(cp, connectorId);
  if (taken !== undefined) throw new EvseBusyError(connectorId, taken);
}

/**
 * After a change of a connector: an OCPP 1.6 station shows the other connectors
 * of an EVSE in use as Unavailable, and as they were when it is free again. 1.6
 * has nothing else to say it with. A 2.x station reports nothing for them (2.0.1
 * G01.FR.08). `silent`: the change is a restore, no listener hears of it.
 */
export function blockSiblings(
  cp: Station & Pick<ChargePoint, "engine" | "ocppVersion">,
  connectorId: number,
  silent = false,
): void {
  if (cp.topology.isIdentity || isOcpp2Version(cp.ocppVersion)) return;
  // A session that does not show yet shows with the write that follows: the
  // others are told after it.
  if (!silent && cp.getConnector(connectorId)?.record.facts.sessionHidden) {
    return;
  }
  for (const id of cp.topology.siblingsOf(connectorId)) {
    const on = evseTakenBy(cp, id) !== undefined;
    const sibling = cp.getConnector(id);
    if (!sibling || sibling.record.blocked === on) continue;
    cp.engine.dispatch({
      type: "connector.write",
      connectorId: id,
      write: { kind: "blocked", on, silent },
    });
  }
}
