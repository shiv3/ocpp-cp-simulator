/**
 * The CSMS actions a default behavior answers, the same on every OCPP
 * version: `mode: "extend"` is possible for these only. A test checks the
 * list against what the engine registers; keep it next to `index.ts`.
 */
export const DEFAULT_ACTIONS: ReadonlySet<string> = new Set([
  "UpdateFirmware",
  "SignedUpdateFirmware",
  "GetDiagnostics",
  "GetLog",
  "Reset",
  "ChangeAvailability",
  "ReserveNow",
  "CancelReservation",
  "UnlockConnector",
  "RemoteStartTransaction",
  "RemoteStopTransaction",
  "RequestStartTransaction",
  "RequestStopTransaction",
]);

/**
 * The inbound actions the station answers itself with no default behavior:
 * the handlers of the 1.6, 2.0.1 and 2.1 registries that are not in
 * `DEFAULT_ACTIONS`. `mode: "extend"` is possible for these too, and
 * `ctx.defaultBehavior` runs the station's handler. A test checks the list
 * against the registries.
 */
export const STATION_HANDLER_ACTIONS: ReadonlySet<string> = new Set([
  "AFRRSignal",
  "AdjustPeriodicEventStream",
  "CertificateSigned",
  "ChangeConfiguration",
  "ChangeTransactionTariff",
  "ClearCache",
  "ClearChargingProfile",
  "ClearDERControl",
  "ClearDisplayMessage",
  "ClearTariffs",
  "ClearVariableMonitoring",
  "CostUpdated",
  "CustomerInformation",
  "DataTransfer",
  "DeleteCertificate",
  "ExtendedTriggerMessage",
  "GetBaseReport",
  "GetChargingProfiles",
  "GetCompositeSchedule",
  "GetConfiguration",
  "GetDERControl",
  "GetDisplayMessages",
  "GetInstalledCertificateIds",
  "GetLocalListVersion",
  "GetMonitoringReport",
  "GetPeriodicEventStream",
  "GetReport",
  "GetTariffs",
  "GetTransactionStatus",
  "GetVariables",
  "InstallCertificate",
  "NotifyAllowedEnergyTransfer",
  "NotifyWebPaymentStarted",
  "PublishFirmware",
  "RequestBatterySwap",
  "SendLocalList",
  "SetChargingProfile",
  "SetDERControl",
  "SetDefaultTariff",
  "SetDisplayMessage",
  "SetMonitoringBase",
  "SetMonitoringLevel",
  "SetNetworkProfile",
  "SetVariableMonitoring",
  "SetVariables",
  "TriggerMessage",
  "UnpublishFirmware",
  "UpdateDynamicSchedule",
  "UsePriorityCharging",
]);
