import type { CLIChargePointService } from "../../service";
import type { ChargePointInitOptions } from "../../types";
import type { Database } from "@ocpp-cp-simulator/core/cp/domain/persistence/Database";

const DEFAULT_VERSION = "OCPP-1.6J";

/**
 * Whether a `cp.update` rebuild carries the open state of the old station
 * (transactions, cables, connector status) over, as a restart would. It does
 * when there is a database to read it from and the new station has the shape
 * the rows were written for: the same number of connectors and the same OCPP
 * version. Otherwise the stored rows describe a station that is gone, and the
 * rebuilt one starts clean, its open sessions reported as interrupted.
 */
export function keepsOpenState(
  database: Database | null,
  previous: ChargePointInitOptions,
  next: ChargePointInitOptions,
): boolean {
  return (
    database !== null &&
    previous.connectors === next.connectors &&
    (previous.ocppVersion ?? DEFAULT_VERSION) ===
      (next.ocppVersion ?? DEFAULT_VERSION)
  );
}

/**
 * What a restart does with a rebuilt service before it dials: the connector
 * rows come back, the sessions are settled against them (so a restored
 * transaction keeps its session, #447), and the behaviors' `onResume` waits
 * for the next accepted BootNotification.
 */
export function readBackOpenState(svc: CLIChargePointService): void {
  svc.restoreConnectorRuntimeFromDatabase();
  svc.reconcileChargingSessions();
  svc.resumeEngine();
}
