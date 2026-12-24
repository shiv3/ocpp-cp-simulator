import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { Connector } from "../../../domain/connector/Connector";
import type { ActiveChargingProfile } from "../../../domain/connector/ConnectorEvents";
import type {
  ChargingProfileKindType,
  ChargingProfilePurposeType,
  ChargingRateUnitType,
  RecurrencyKindType,
} from "../../../domain/types/OcppTypes";
import { LogType } from "../../../shared/Logger";

/** The `chargingProfile` of a 1.6 RemoteStartTransaction.req (§6.33). */
export interface RemoteStartChargingProfileV16 {
  chargingProfileId: number;
  transactionId?: number;
  stackLevel: number;
  chargingProfilePurpose: string;
  chargingProfileKind: string;
  recurrencyKind?: string;
  validFrom?: string;
  validTo?: string;
  chargingSchedule: {
    duration?: number;
    startSchedule?: string;
    chargingRateUnit: string;
    chargingSchedulePeriod: Array<{
      startPeriod: number;
      limit: number;
      numberPhases?: number;
    }>;
    minChargingRate?: number;
  };
}

/**
 * Why the profile of a 1.6 RemoteStartTransaction.req cannot be used, or
 * `null`. §5.11: "The purpose of this ChargingProfile SHALL be set to
 * TxProfile"; errata 3.41: "the transactionId SHALL NOT be set".
 */
export function remoteStartProfileProblem(
  profile: RemoteStartChargingProfileV16,
): string | null {
  if (profile.chargingProfilePurpose !== "TxProfile") {
    return `chargingProfile purpose ${profile.chargingProfilePurpose} is not TxProfile`;
  }
  if (profile.transactionId !== undefined) {
    return "chargingProfile carries a transactionId";
  }
  return null;
}

/**
 * The profile a remote start waits to install, per connector: the next
 * transaction that starts there for the same idTag takes it (errata 3.42:
 * "The Charge Point SHALL apply the given profile to the newly started
 * transaction"). It works for the default start and for a scenario that
 * starts the transaction itself (TC_059).
 */
const pending = new WeakMap<
  Connector,
  { idTag: string; profile: ActiveChargingProfile }
>();

/** Remember `profile` for the transaction `idTag` starts on `connectorId`. */
export function holdRemoteStartProfile(
  cp: ChargePoint,
  connectorId: number,
  idTag: string,
  profile: RemoteStartChargingProfileV16,
): void {
  const connector = cp.getConnector(connectorId);
  if (!connector) return;
  const schedule = profile.chargingSchedule;
  pending.set(connector, {
    idTag,
    profile: {
      chargingProfileId: profile.chargingProfileId,
      connectorId,
      stackLevel: profile.stackLevel,
      chargingProfilePurpose:
        profile.chargingProfilePurpose as ChargingProfilePurposeType,
      chargingProfileKind:
        profile.chargingProfileKind as ChargingProfileKindType,
      chargingRateUnit: schedule.chargingRateUnit as ChargingRateUnitType,
      recurrencyKind: profile.recurrencyKind as RecurrencyKindType | undefined,
      validFrom: profile.validFrom,
      validTo: profile.validTo,
      startSchedule: schedule.startSchedule,
      duration: schedule.duration,
      minChargingRate: schedule.minChargingRate,
      chargingSchedulePeriods: schedule.chargingSchedulePeriod,
    },
  });
}

/** Forget a held profile: the remote start it belongs to did not start. */
export function dropRemoteStartProfile(connector: Connector): void {
  pending.delete(connector);
}

/**
 * Called when a transaction begins on `connector`: installs the profile a
 * remote start for `idTag` held there. A held profile is used once; one held
 * for another idTag is dropped, as that remote start did not happen.
 */
export function installRemoteStartProfile(
  cp: ChargePoint,
  connector: Connector,
  idTag: string,
): void {
  const held = pending.get(connector);
  if (!held) return;
  pending.delete(connector);
  if (held.idTag !== idTag) return;
  cp.applyChargingProfile(held.profile, "RemoteStartTransaction", {
    replaceSameSlot: true,
  });
  cp.logger.info(
    `Installed the RemoteStartTransaction TxProfile #${held.profile.chargingProfileId} on connector ${connector.id} (§5.11)`,
    LogType.OCPP,
  );
}
