import type { OCPPAvailability } from "../types/OcppTypes";

/**
 * OCPP 1.6 §5.2: the charge-point-level (connector 0) availability a
 * ChangeAvailability(connectorId 0) set, and one answered `Scheduled` that
 * waits for the last transaction to end. Kept apart from the charge point
 * status, which a connection loss also turns Unavailable. Persisted by
 * `ConnectorWiring.persistAvailability` and read back at construction, so the
 * Accepted boot reports connector 0 from it (§4.9). The 2.x path does not use
 * it.
 */
export class StationAvailability {
  current: OCPPAvailability = "Operative";
  scheduled: OCPPAvailability | null = null;
}
