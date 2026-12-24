import type { ProbeConnectionParams } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";
import type { ChargePointConfig } from "./chargePointConfig";

/**
 * The connection fields of the Add / Edit form as a `cp.probe` body (#1132):
 * what `cp.create` would carry, minus everything the probe ignores. Secrets go
 * to the daemon only; nothing here is shown or logged.
 */
export function toProbeParams(
  config: ChargePointConfig,
): ProbeConnectionParams {
  return {
    cpId: config.cpId,
    wsUrl: config.wsURL,
    ocppVersion: config.ocppVersion,
    basicAuth: config.basicAuthEnabled
      ? {
          username: config.basicAuthUsername,
          password: config.basicAuthPassword,
        }
      : null,
    securityProfile: config.securityProfile,
    authorizationKey: config.authorizationKey,
    tls: config.tls,
    tlsCaPath: config.tlsCaPath,
    tlsCertPath: config.tlsCertPath,
    tlsKeyPath: config.tlsKeyPath,
  };
}

/** The part of a config a probe depends on, to drop a stale verdict on change. */
export function probeInputKey(config: ChargePointConfig): string {
  return JSON.stringify(toProbeParams(config));
}
