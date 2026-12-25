import type { ChargePoint } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";

/**
 * Keep each connector's runtime stored (the `connector_runtime` row), so a
 * page reload can read it back as a daemon restart does. Every event that
 * changes a field of the stored snapshot writes the whole row; a failed write
 * is logged and never reaches the transaction in flight.
 *
 * Attach after the station was built and read back, so the read itself
 * writes nothing. Returns the unsubscribe functions.
 */
export function attachConnectorPersistence(
  chargePoint: ChargePoint,
): Array<() => void> {
  const unsubscribes: Array<() => void> = [];
  for (const [connectorId, connector] of chargePoint.connectors) {
    const persist = (): void => {
      try {
        chargePoint.stationStore.changed({
          slice: "connector",
          connectorId,
          runtime: { ...connector.snapshotRuntime(), scenarioPosition: null },
        });
      } catch (error) {
        console.warn(
          `Could not store connector ${connectorId} of ${chargePoint.id}:`,
          error,
        );
      }
    };
    for (const event of [
      "statusChange",
      "availabilityChange",
      "transactionChange",
      "cableChange",
      "sessionWireChange",
      "meterValueChange",
      "socChange",
    ] as const) {
      unsubscribes.push(connector.events.on(event, persist));
    }
  }
  return unsubscribes;
}
