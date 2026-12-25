// Device Model variable table (#604): the controllers of the optional
// functional blocks a CSMS reads to discover what the station supports
// (2.0.1 Part 2 "Referenced Components and Variables" §2.8 Reservation, §2.9
// Smart Charging, §2.10 Tariff & Cost, §2.12 Display Message). Read-only and
// limited to values the simulated station reports truthfully: what it
// supports, and the limits it enforces.
import type { DeviceModelVariableDef } from "./DeviceModelRegistry";
import { runtime } from "./deviceModelVariableHelpers";

/**
 * The runtime keys of the feature switches. Their values follow the
 * capability profile (#618): a station that does not implement
 * SetChargingProfile or ReserveNow reports the block as not available
 * ({@link publishFeatureAvailability}).
 */
export const FEATURE_CTRLR_KEYS = {
  smartChargingAvailable: "SmartChargingCtrlrAvailable",
  smartChargingEnabled: "SmartChargingCtrlrEnabled",
  reservationAvailable: "ReservationCtrlrAvailable",
  reservationEnabled: "ReservationCtrlrEnabled",
  chargingProfileEntries: "ChargingProfileEntries",
  tariffAvailable: "TariffCostCtrlrAvailableTariff",
  costAvailable: "TariffCostCtrlrAvailableCost",
  displayAvailable: "DisplayMessageCtrlrAvailable",
} as const;

/** `ChargingScheduleType.chargingSchedulePeriod` maxItems of the 2.0.1 and
 *  2.1 SetChargingProfileRequest schemas: the station takes no more. */
const SCHEDULE_PERIODS_MAX = 1024;

export const FEATURE_CTRLR_VARIABLES: readonly DeviceModelVariableDef[] = [
  // §2.9.1/§2.9.2. K05.FR.04 / F01.FR.12: Enabled "tells CSMS whether smart
  // charging is supported". Reported, not writable: switching smart
  // charging off is not simulated (#569).
  runtime(
    "SmartChargingCtrlr",
    "Available",
    FEATURE_CTRLR_KEYS.smartChargingAvailable,
    { dataType: "boolean" },
  ),
  runtime(
    "SmartChargingCtrlr",
    "Enabled",
    FEATURE_CTRLR_KEYS.smartChargingEnabled,
    { dataType: "boolean" },
  ),
  // §2.9.5: SetChargingProfile takes both units (K01.FR.26).
  runtime("SmartChargingCtrlr", "RateUnit", "SmartChargingCtrlrRateUnit", {
    dataType: "MemberList",
    valuesList: ["A", "W"],
    default: "A,W",
    constant: true,
  }),
  // §2.9.6: the schema's limit is the only one the station applies.
  runtime(
    "SmartChargingCtrlr",
    "PeriodsPerSchedule",
    "SmartChargingCtrlrPeriodsPerSchedule",
    {
      dataType: "integer",
      min: 1,
      max: SCHEDULE_PERIODS_MAX,
      default: SCHEDULE_PERIODS_MAX,
      constant: true,
    },
  ),
  // §2.9.10: the charging profiles installed now, station and EVSEs, read
  // live. No maxLimit: the 2.x path caps the number of profiles nowhere.
  runtime(
    "SmartChargingCtrlr",
    "Entries",
    FEATURE_CTRLR_KEYS.chargingProfileEntries,
    { instance: "ChargingProfiles", dataType: "integer", min: 0 },
  ),
  // §2.8.1/§2.8.2 (H01.FR.01).
  runtime(
    "ReservationCtrlr",
    "Available",
    FEATURE_CTRLR_KEYS.reservationAvailable,
    { dataType: "boolean" },
  ),
  runtime(
    "ReservationCtrlr",
    "Enabled",
    FEATURE_CTRLR_KEYS.reservationEnabled,
    {
      dataType: "boolean",
    },
  ),
  // §2.10.1/§2.10.4: false unless the station enables block I
  // (`chargerCapabilities.tariffCost`); CostUpdated is acknowledged either way.
  runtime("TariffCostCtrlr", "Available", FEATURE_CTRLR_KEYS.tariffAvailable, {
    instance: "Tariff",
    dataType: "boolean",
  }),
  runtime("TariffCostCtrlr", "Available", FEATURE_CTRLR_KEYS.costAvailable, {
    instance: "Cost",
    dataType: "boolean",
  }),
  // §2.12.2: false unless the station enables block O
  // (`chargerCapabilities.displayMessages`); SetDisplayMessage answers
  // Rejected then.
  runtime(
    "DisplayMessageCtrlr",
    "Available",
    FEATURE_CTRLR_KEYS.displayAvailable,
    { dataType: "boolean", default: "false" },
  ),
];

/**
 * Publish the runtime values of {@link FEATURE_CTRLR_KEYS} on a 2.x
 * station: the feature switches, available (and enabled) unless the
 * capability profile disables the message that drives the block, and the
 * number of installed charging profiles.
 */
export function publishFeatureAvailability(
  configuration: {
    defineRuntimeKey(name: string, value: string): void;
    defineLiveKey(name: string, supplier: () => string): void;
  },
  isActionDisabled: (action: string) => boolean,
  installedChargingProfiles: () => number,
): void {
  configuration.defineLiveKey(FEATURE_CTRLR_KEYS.chargingProfileEntries, () =>
    String(installedChargingProfiles()),
  );
  const smartCharging = String(!isActionDisabled("SetChargingProfile"));
  const reservation = String(!isActionDisabled("ReserveNow"));
  const keys = FEATURE_CTRLR_KEYS;
  configuration.defineRuntimeKey(keys.smartChargingAvailable, smartCharging);
  configuration.defineRuntimeKey(keys.smartChargingEnabled, smartCharging);
  configuration.defineRuntimeKey(keys.reservationAvailable, reservation);
  configuration.defineRuntimeKey(keys.reservationEnabled, reservation);
}
