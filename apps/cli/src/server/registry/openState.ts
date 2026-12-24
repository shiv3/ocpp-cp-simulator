import type { CLIChargePointService } from "../../service";
import type { ChargePointInitOptions } from "../../types";
import type { Database } from "@ocpp-cp-simulator/core/cp/domain/persistence/Database";

const DEFAULT_VERSION = "OCPP-1.6J";

/** A URL as compared: parsed (case of the host, default port, empty path). */
function normalizeUrl(url: string): string {
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
}

/** Every CSMS address of an init: the URL(s) it dials and the SOAP endpoint. */
function csmsAddresses(init: ChargePointInitOptions): string[] {
  return [
    init.wsUrl,
    ...(init.supervisionUrls ?? []),
    init.centralSystemUrl ?? init.wsUrl,
  ].map(normalizeUrl);
}

/**
 * The EVSE grouping by meaning: how many connectors each EVSE has. No topology
 * is the 1:1 station, every connector an EVSE of its own, the same as a
 * topology that says so. `connectorType` does not change the grouping.
 */
function evseShape(init: ChargePointInitOptions): number[] {
  return (
    init.topology?.evses.map((evse) => evse.connectors.length) ??
    Array.from({ length: init.connectors }, () => 1)
  );
}

/**
 * Whether a `cp.update` rebuild carries the open state of the old station
 * (transactions, cables, connector status) over, as a restart does. It does
 * when there is a database to read it from and the new station is the one the
 * rows were written for: same CSMS (`wsUrl`, `supervisionUrls`, SOAP
 * `centralSystemUrl`, compared as parsed URLs), same number of connectors,
 * same EVSE grouping (compared by meaning, see {@link evseShape}) and same
 * OCPP version. A transaction id is the old CSMS's: a station that dials
 * another one would send it a StopTransaction for a transaction it never
 * heard of. Credentials, TLS, vendor and the like do not matter. Otherwise the
 * rebuilt station starts clean, its open sessions reported as interrupted.
 */
export function keepsOpenState(
  database: Database | null,
  previous: ChargePointInitOptions,
  next: ChargePointInitOptions,
): boolean {
  if (database === null) return false;
  if (previous.connectors !== next.connectors) return false;
  if (
    (previous.ocppVersion ?? DEFAULT_VERSION) !==
    (next.ocppVersion ?? DEFAULT_VERSION)
  )
    return false;
  const shape = evseShape(next);
  if (
    evseShape(previous).length !== shape.length ||
    evseShape(previous).some((count, i) => count !== shape[i])
  )
    return false;
  const was = csmsAddresses(previous);
  const now = csmsAddresses(next);
  return was.length === now.length && was.every((url, i) => url === now[i]);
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
