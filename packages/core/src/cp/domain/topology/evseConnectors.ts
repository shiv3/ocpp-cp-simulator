import type { ReservationPlaces } from "../reservation/Reservation";
import type { ChargePoint } from "../charge-point/ChargePoint";
import type { Connector } from "../connector/Connector";
import { takesEvse } from "../../../station-kernel/evse";
import { isOcpp2Version } from "../types/OcppVersion";

type Station = Pick<ChargePoint, "getConnector" | "topology">;

/** The connectors of EVSE `evseId` that the station still has. */
export const connectorsOfEvse = (cp: Station, evseId: number): Connector[] =>
  cp.topology.connectorsOf(evseId).flatMap((id) => cp.getConnector(id) ?? []);

/**
 * The connector under which something of the whole EVSE is kept: on OCPP 2.x,
 * where the CSMS names EVSEs, the first of the connector's EVSE; on 1.6 the
 * connector itself.
 */
export function evseHolderOf(
  cp: Pick<ChargePoint, "topology" | "ocppVersion">,
  connectorId: number,
): number {
  const evseId = cp.topology.evseOf(connectorId);
  return evseId === undefined || !isOcpp2Version(cp.ocppVersion)
    ? connectorId
    : (cp.topology.connectorsOf(evseId)[0] ?? connectorId);
}

/** How the station's reservations relate to its connectors. */
export const reservationPlacesOf = (cp: ChargePoint): ReservationPlaces => ({
  holderOf: (connectorId) => evseHolderOf(cp, connectorId),
  offersType: (connectorId, type) =>
    connectorsHeldWith(cp, connectorId).some(
      ({ id }) => cp.topology.specOf(id).connectorType === type,
    ),
});

/** The connectors that share {@link evseHolderOf} and that the station still
 *  has. */
export function connectorsHeldWith(
  cp: Station & Pick<ChargePoint, "ocppVersion">,
  connectorId: number,
): Connector[] {
  const evseId = cp.topology.evseOf(connectorId);
  if (evseId !== undefined && isOcpp2Version(cp.ocppVersion)) {
    return connectorsOfEvse(cp, evseId);
  }
  const connector = cp.getConnector(connectorId);
  return connector ? [connector] : [];
}

/** One connector for each {@link evseHolderOf}: on 2.x one per EVSE. */
export const oneOfEachEvse = (
  cp: Station & Pick<ChargePoint, "connectors" | "ocppVersion">,
): Connector[] =>
  [...cp.connectors.values()].filter(
    (c) => (connectorsHeldWith(cp, c.id)[0] ?? c) === c,
  );

/** The connector that speaks for its EVSE: the one in use, else the first. */
export const speakerOf = (connectors: Connector[]): Connector | undefined =>
  connectors.find((c) => takesEvse(c.record.facts)) ?? connectors[0];

/**
 * Whether a sample taken without a transaction is sent for this connector. The
 * MeterValues of OCPP 2.x name the EVSE only (2.0.1 J01.FR.02, J01.FR.14): of an
 * EVSE with several connectors, the one in use speaks for it, else the first.
 */
export function metersItsEvse(
  cp: Station & Pick<ChargePoint, "ocppVersion">,
  connectorId: number,
): boolean {
  if (!isOcpp2Version(cp.ocppVersion)) return true;
  const evseId = cp.topology.evseOf(connectorId);
  if (evseId === undefined) return true;
  const metered = speakerOf(connectorsOfEvse(cp, evseId));
  return metered === undefined || metered.id === connectorId;
}
