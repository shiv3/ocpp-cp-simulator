import { StationRuntime } from "@ocpp-cp-simulator/core/cp/infrastructure/charge-point/StationRuntime";
import type {
  AutoMeterValueSetting,
  ChargePoint,
} from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";
import type { Database } from "@ocpp-cp-simulator/core/cp/domain/persistence/Database";
import type { BootNotification } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import {
  BROWSER_TLS_UNSUPPORTED_MESSAGE,
  UnsupportedFeatureError,
} from "@ocpp-cp-simulator/client/interfaces/UnsupportedFeatureError";
import type {
  OcppSecurityProfile,
  OcppTlsOptions,
} from "@ocpp-cp-simulator/core/cp/infrastructure/transport/wsUrlWithBasic";
import type { AutoMeterValueConfig } from "@ocpp-cp-simulator/core/cp/domain/connector/MeterValueCurve";
import type { ActiveChargingProfile } from "@ocpp-cp-simulator/core/cp/domain/connector/Connector";

export interface LocalChargePointDefinition {
  id: string;
  connectorNumber: number;
  bootNotification: BootNotification;
  wsUrl: string;
  centralSystemUrl?: string;
  soapCallbackUrl?: string;
  soapPath?: string;
  basicAuth: { username: string; password: string } | null;
  autoMeterValueSetting: AutoMeterValueSetting | null;
  ocppVersion?: string;
  securityProfile?: OcppSecurityProfile;
  authorizationKey?: string;
  cpoName?: string;
  /** #347: see ChargePoint.txUpdatedMeterValues. Absent means on (#551). */
  txUpdatedMeterValues?: boolean;
  tls?: OcppTlsOptions;
}

export function assertBrowserLocalTlsSupported(
  definition: LocalChargePointDefinition,
): void {
  const profile = definition.securityProfile ?? 0;
  const hasTlsMaterial = Boolean(
    definition.tls?.ca || definition.tls?.cert || definition.tls?.key,
  );
  if (profile === 2 || profile === 3 || hasTlsMaterial) {
    throw new UnsupportedFeatureError(
      "browser_tls_unsupported",
      BROWSER_TLS_UNSUPPORTED_MESSAGE,
    );
  }
}

/** A URL as compared: parsed (case of the host, default port, empty path). */
function normalizeUrl(url: string): string {
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
}

/**
 * The part of a definition that decides whether stored state still fits it:
 * the daemon's rule for keeping open state (`keepsOpenState`). A transaction
 * id is the old CSMS's, so a station that dials another CSMS (`wsUrl`, or the
 * SOAP `centralSystemUrl`, which defaults to `wsUrl`) starts clean, as does
 * one with another OCPP version or connector count.
 */
function definitionFingerprint(definition: LocalChargePointDefinition): string {
  return JSON.stringify({
    ocppVersion: definition.ocppVersion ?? "OCPP-1.6J",
    connectors: definition.connectorNumber,
    wsUrl: normalizeUrl(definition.wsUrl),
    centralSystemUrl: normalizeUrl(
      definition.centralSystemUrl ?? definition.wsUrl,
    ),
  });
}

const fingerprintKey = (cpId: string): string => `localstation:${cpId}`;

/** Drop the stored runtime of one station (connectors, history, engine). */
export function clearStoredRuntime(database: Database, cpId: string): void {
  for (const table of [
    "connector_runtime",
    "tx_ended_samples",
    "engine_state",
  ]) {
    database.run(`DELETE FROM ${table} WHERE cp_id = ?`, [cpId]);
  }
  database.run("DELETE FROM kv WHERE key = ?", [fingerprintKey(cpId)]);
}

/**
 * Whether the stored runtime of this station can be read back: it was stored
 * for the same definition. Rows with no fingerprint were never read back by
 * this build and may belong to an earlier station of the same id, so they are
 * dropped once. The current fingerprint is stored either way.
 */
function storedRuntimeFits(
  database: Database,
  definition: LocalChargePointDefinition,
): boolean {
  const key = fingerprintKey(definition.id);
  const fingerprint = definitionFingerprint(definition);
  const row = database.get<{ value: string }>(
    "SELECT value FROM kv WHERE key = ?",
    [key],
  );
  if (row?.value === fingerprint) return true;
  clearStoredRuntime(database, definition.id);
  database.run(
    "INSERT INTO kv (key, value) VALUES (?, ?) " +
      "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [key, fingerprint],
  );
  return false;
}

export function buildChargePoint(
  database: Database | null,
  definition: LocalChargePointDefinition,
): ChargePoint {
  assertBrowserLocalTlsSupported(definition);
  if (!database) return assemble(null, definition, false);
  const fits = storedRuntimeFits(database, definition);
  if (fits) {
    try {
      return assemble(database, definition, true);
    } catch (error) {
      // A damaged row must not keep the page from opening: start this
      // station fresh, as if nothing had been stored.
      console.warn(
        `Stored state of ${definition.id} could not be read back:`,
        error,
      );
      clearStoredRuntime(database, definition.id);
      storedRuntimeFits(database, definition);
    }
  }
  return assemble(database, definition, false);
}

function assemble(
  database: Database | null,
  definition: LocalChargePointDefinition,
  readBack: boolean,
): ChargePoint {
  const runtime = StationRuntime.build(
    {
      id: definition.id,
      bootNotification: definition.bootNotification,
      connectors: definition.connectorNumber,
      wsUrl: definition.wsUrl,
      basicAuth: definition.basicAuth,
      autoMeterValue: definition.autoMeterValueSetting,
      ocppVersion: definition.ocppVersion,
      transport: {
        centralSystemUrl: definition.centralSystemUrl,
        soapCallbackUrl: definition.soapCallbackUrl,
        soapPath: definition.soapPath,
      },
      securityProfile: definition.securityProfile,
      authorizationKey: definition.authorizationKey,
      cpoName: definition.cpoName,
      tls: definition.tls,
    },
    { database },
  );
  const { chargePoint } = runtime;
  chargePoint.txUpdatedMeterValues = definition.txUpdatedMeterValues !== false;

  if (database) {
    try {
      if (readBack) {
        // What a restart keeps, as the daemon reads it: connectors first,
        // then the engine (kept stored from here on), then its resume once
        // the CSMS has accepted the next boot.
        const restored = runtime.readBackConnectors();
        runtime.keepEngineState();
        // A scenario does not run again in a page that was reloaded, so its
        // auto-start key is not carried over either: it could keep the
        // scenario from starting at all.
        for (const id of restored.keys()) {
          const connector = chargePoint.getConnector(id);
          if (connector) connector.lastAutoStartedScenarioKey = null;
        }
        chargePoint.engine.resumeAfterBoot();
      } else {
        runtime.keepEngineState();
      }
    } catch (error) {
      runtime.dispose(true);
      throw error;
    }
  }

  // Restore connector-level settings from the SQLite store. Sync reads
  // are safe because both adapters expose `Database.get/all`
  // synchronously; we're inside the per-CP construction path that runs
  // once per registration.
  if (database) {
    for (
      let connectorId = 1;
      connectorId <= definition.connectorNumber;
      connectorId++
    ) {
      const autoMeterRow = database.get<{ auto_meter: string | null }>(
        "SELECT auto_meter FROM connector_settings " +
          "WHERE cp_id = ? AND connector_id = ?",
        [definition.id, connectorId],
      );
      if (autoMeterRow?.auto_meter) {
        try {
          const connector = chargePoint.getConnector(connectorId);
          if (connector) {
            connector.autoMeterValueConfig = JSON.parse(
              autoMeterRow.auto_meter,
            ) as AutoMeterValueConfig;
          }
        } catch {
          // Corrupted JSON in the row — fall back to defaults.
        }
      }

      const profileRows = database.all<{ profile: string }>(
        "SELECT profile FROM charging_profiles " +
          "WHERE cp_id = ? AND connector_id = ? ORDER BY stack_level DESC",
        [definition.id, connectorId],
      );
      const profiles = profileRows
        .map((r) => {
          try {
            return JSON.parse(r.profile) as ActiveChargingProfile;
          } catch {
            return null;
          }
        })
        .filter((p): p is ActiveChargingProfile => p !== null);
      if (profiles.length > 0) {
        const connector = chargePoint.getConnector(connectorId);
        connector?.setChargingProfiles(profiles);
      }
    }
  }

  return chargePoint;
}
