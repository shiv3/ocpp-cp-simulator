// The SmartChargingCtrlr variables (#931, UC-05): the switches of the
// external charging limit reporting (OCPP 2.0.1 Part 2 K11-K13, Appendix
// 2.9). Only what the simulator acts on is published, and only by a station
// whose chargerCapabilities name `externalLimits` (`optional`).
import type { DeviceModelVariableDef } from "./DeviceModelRegistry";
import { persistent } from "./deviceModelVariableHelpers";

export const SMART_CHARGING_VARIABLES: readonly DeviceModelVariableDef[] = [
  // Appendix 2.9.7 leaves the mutability to the station; ReadWrite lets a
  // CSMS (or a test) switch the reporting on.
  persistent(
    "SmartChargingCtrlr",
    "ExternalControlSignalsEnabled",
    "ExternalControlSignalsEnabled",
    {
      sharedWith16: false,
      mutability: "ReadWrite",
      dataType: "boolean",
      default: false,
      optional: true,
      effect:
        "While true, external limits (electrical.limit.*) are reported: NotifyChargingLimit, ClearedChargingLimit, TransactionEvent ChargingRateChanged and ChargingStationExternalConstraints profiles in ReportChargingProfiles.",
    },
  ),
  persistent(
    "SmartChargingCtrlr",
    "NotifyChargingLimitWithSchedules",
    "NotifyChargingLimitWithSchedules",
    {
      sharedWith16: false,
      mutability: "ReadWrite",
      dataType: "boolean",
      default: false,
      optional: true,
      effect:
        "NotifyChargingLimit carries the external limit as a chargingSchedule (K11.FR.03, K12.FR.03).",
    },
  ),
  persistent(
    "SmartChargingCtrlr",
    "LimitChangeSignificance",
    "LimitChangeSignificance",
    {
      sharedWith16: false,
      mutability: "ReadWrite",
      dataType: "decimal",
      min: 0,
      default: "0",
      optional: true,
      effect:
        "An external limit or charging rate change of at most this percentage is not reported (SC.03).",
    },
  ),
];
