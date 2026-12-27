import type { ChargePointSnapshot } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";
import type { ChargePointStatus } from "./types";

/** The daemon-shaped status of a client snapshot (single-CP target). */
export function snapshotToCliStatus(
  snapshot: ChargePointSnapshot,
): ChargePointStatus {
  return {
    id: snapshot.id,
    status: snapshot.status,
    error: snapshot.error,
    connectors: snapshot.connectors.map((connector) => ({
      id: connector.id,
      status: connector.status,
      availability: connector.availability,
      meterValue: connector.meterValue,
      transactionId: connector.transactionId,
      soc: connector.soc,
      mode: connector.mode,
      autoResetToAvailable: connector.autoResetToAvailable,
      autoMeterValueConfig: connector.autoMeterValueConfig as Record<
        string,
        unknown
      > | null,
      evSettings: connector.evSettings as Record<string, unknown> | null,
      chargingProfile: connector.chargingProfile as Record<
        string,
        unknown
      > | null,
      chargingProfiles: connector.chargingProfiles as unknown as ReadonlyArray<
        Record<string, unknown>
      >,
      transactionStartTime:
        connector.transactionStartTime?.toISOString() ?? null,
      transactionTagId: connector.transactionTagId,
      transactionBatteryCapacityKwh: connector.transactionBatteryCapacityKwh,
      evConnection: connector.evConnection,
      ...(connector.vehicle && { vehicle: connector.vehicle }),
      ...(connector.tariffCost ? { tariffCost: connector.tariffCost } : {}),
    })),
    heartbeat: snapshot.heartbeat,
    config: snapshot.config
      ? {
          wsUrl: snapshot.config.wsUrl,
          connectors: snapshot.config.connectors,
          vendor: snapshot.config.vendor,
          model: snapshot.config.model,
          basicAuth: snapshot.config.basicAuth,
          centralSystemUrl: snapshot.config.centralSystemUrl,
          soapCallbackUrl: snapshot.config.soapCallbackUrl,
          soapPath: snapshot.config.soapPath,
          securityProfile: snapshot.config.securityProfile,
          cpoName: snapshot.config.cpoName,
          txUpdatedMeterValues: snapshot.config.txUpdatedMeterValues,
          inboundValidation: snapshot.config.inboundValidation,
          reservationAuthorizeIdTag: snapshot.config.reservationAuthorizeIdTag,
          meterValueDecimalSeparator:
            snapshot.config.meterValueDecimalSeparator,
          emptyMeterValues: snapshot.config.emptyMeterValues,
          bootOnReconnect: snapshot.config.bootOnReconnect,
          capabilityProfile: snapshot.config.capabilityProfile,
          chargerCapabilities: snapshot.config.chargerCapabilities,
          topology: snapshot.config.topology,
          tlsCaPath: snapshot.config.tlsCaPath,
          tlsCertPath: snapshot.config.tlsCertPath,
          tlsKeyPath: snapshot.config.tlsKeyPath,
          ocppVersion: snapshot.config.ocppVersion,
          bootNotification: snapshot.config.bootNotification,
        }
      : undefined,
  };
}
