/**
 * The state document of a station (docs/analyses/station-core.md): one plain
 * JSON value that holds every slice that has moved out of its old owner. A
 * slice is present only while it holds something (design S10): a station that
 * never used one has no key for it, so the document of a light station is
 * small.
 *
 * `StationState` (domain layer) holds the value and applies the pure functions
 * of each slice to it; the classes that used to own a slice are windows onto
 * it. The charger engine's own state (`ChargerState`) joins this document with
 * the store in M11.
 *
 * Nothing in this directory may import anything outside it.
 */

import type { AvailabilityState } from "./availability";
import type { AuthorizationCacheState } from "./authorizationCache";
import type { DisplayMessagesState } from "./displayMessages";
import type { ChargingProfilesState } from "./chargingProfiles";
import type { ModemState } from "./modem";
import type { MonitoringState } from "./monitoring";
import type { PowerState } from "./power";
import type { RegistrationState } from "./registration";
import type { VariablesState } from "./variables";
import type { ReservationsState } from "./reservations";
import type { LocalAuthListState } from "./localAuthList";
import type { TariffCostState } from "./tariffCost";
import type { ExternalLimitsState } from "./externalLimits";
import type { FaultsState } from "./faults";
import type { AllowedEnergyTransferState, DerControlsState } from "./v2x";
import type { TimersState } from "./timers";

/** Every slice there is, by the name it has in the document. */
export interface StationSlices {
  /** Named deadlines (`timers.ts`). */
  readonly timers?: TimersState;
  /** Operative or Inoperative, station, EVSEs and connectors
   *  (`availability.ts`). */
  readonly availability?: AvailabilityState;
  /** The authorization cache (`authorizationCache.ts`). */
  readonly authorizationCache?: AuthorizationCacheState;
  /** The charging profiles, station layer and connectors
   *  (`chargingProfiles.ts`). */
  readonly chargingProfiles?: ChargingProfilesState;
  /** The active reservations (`reservations.ts`). */
  readonly reservations?: ReservationsState;
  /** The attributes set on device-model variables (`variables.ts`). */
  readonly variables?: VariablesState;
  /** The variable monitors, level and base (`monitoring.ts`). */
  readonly monitoring?: MonitoringState;
  /** The cellular modem and its SIM card (`modem.ts`); present only for a
   *  station that has a modem model. */
  readonly modem?: ModemState;
  /** Loss of power, the armed restore and the pending recovery
   *  (`power.ts`). */
  readonly power?: PowerState;
  /** What the station knows of its BootNotification (`registration.ts`). */
  readonly registration?: RegistrationState;
  /** The OCPP 2.x display messages (`displayMessages.ts`). */
  readonly displayMessages?: DisplayMessagesState;
  /** What the station shows of tariff and cost (`tariffCost.ts`). */
  readonly tariffCost?: TariffCostState;
  /** The external electrical limits and their leases (`externalLimits.ts`);
   *  never stored. */
  readonly externalLimits?: ExternalLimitsState;
  /** The active hardware faults (`faults.ts`); never stored. */
  readonly faults?: FaultsState;
  /** The DER controls of a 2.1 station (`v2x.ts`); never stored. */
  readonly derControls?: DerControlsState;
  /** The energy transfer modes the CSMS allows per transaction (`v2x.ts`);
   *  never stored. */
  readonly allowedEnergyTransfer?: AllowedEnergyTransferState;
  /** The local authorization list and its version (`localAuthList.ts`). */
  readonly localAuthList?: LocalAuthListState;
}

export type SliceName = keyof StationSlices;

export const STATION_DOCUMENT_SCHEMA = 1;

export interface StationDocument extends StationSlices {
  readonly schema: typeof STATION_DOCUMENT_SCHEMA;
}

export function emptyStationDocument(): StationDocument {
  return { schema: STATION_DOCUMENT_SCHEMA };
}

/** The document with slice `name` set to `value`, or without it when `value`
 *  is `undefined`. */
export function withSlice<K extends SliceName>(
  doc: StationDocument,
  name: K,
  value: StationSlices[K] | undefined,
): StationDocument {
  const next: Record<string, unknown> = { ...doc };
  if (value === undefined) delete next[name];
  else next[name] = value;
  return next as unknown as StationDocument;
}
