/**
 * What each hook name asks of the CSMS under test (#1166 follow-up): the call
 * it must send, per OCPP version, and who chooses which part of its payload.
 *
 * A hook makes the CSMS send `OCPP_CALL_ACTION` with `OCPP_CALL_PAYLOAD`, the
 * template's own example of the call with its placeholders resolved
 * (`hookCall.ts`). Fields in `templateChooses` are the template's: the CSMS
 * must send them as the example gives them, because later steps or
 * assertions of the template depend on them. Fields in `csmsChooses` the CSMS
 * may fill itself (an id it generates, data only it holds); the template does
 * not depend on their value, at most on the station echoing it. Paths are
 * dotted (`message.id`); `a | b` means one of them.
 *
 * Docs: scenario-templates.md, "Hook names" and "Payload contracts of the
 * hook names".
 */

export interface HookContract {
  /** The call on OCPP 1.6 (`cert16-*`), when the name serves 1.6. */
  readonly ocpp16?: string;
  /** The call on OCPP 2.0.1 and 2.1 (`cert201-*`), when the name serves 2.x. */
  readonly ocpp2?: string;
  /** Fields the template fixes in its example; sent as given. */
  readonly templateChooses?: readonly string[];
  /** Fields the CSMS may choose itself. */
  readonly csmsChooses?: readonly string[];
  /** What else the CSMS must have or do (a stored object, profile data). */
  readonly note?: string;
}

/**
 * Every documented hook name with its contract. Append new names at the end
 * (other changes add names too); `HOOK_NAMES` in profile.ts lists the same
 * names, which a test checks.
 */
export const HOOK_CONTRACTS: Readonly<Record<string, HookContract>> = {
  // The names of #1166. Their payloads follow the table in the docs; only the
  // calls are recorded here.
  remote_start: {
    ocpp16: "RemoteStartTransaction",
    ocpp2: "RequestStartTransaction",
  },
  remote_stop: {
    ocpp16: "RemoteStopTransaction",
    ocpp2: "RequestStopTransaction",
  },
  reset_soft: { ocpp16: "Reset" },
  reset_hard: { ocpp16: "Reset" },
  reset_on_idle: { ocpp2: "Reset" },
  reset_immediate: { ocpp2: "Reset" },
  get_configuration: { ocpp16: "GetConfiguration" },
  change_configuration: { ocpp16: "ChangeConfiguration" },
  get_variables: { ocpp2: "GetVariables" },
  set_variables: { ocpp2: "SetVariables" },
  trigger_status_notification: {
    ocpp16: "TriggerMessage",
    ocpp2: "TriggerMessage",
  },
  trigger_message: { ocpp16: "TriggerMessage", ocpp2: "TriggerMessage" },
  unlock_connector: { ocpp16: "UnlockConnector", ocpp2: "UnlockConnector" },
  clear_cache: { ocpp16: "ClearCache", ocpp2: "ClearCache" },
  reserve_now: { ocpp16: "ReserveNow", ocpp2: "ReserveNow" },
  cancel_reservation: {
    ocpp16: "CancelReservation",
    ocpp2: "CancelReservation",
  },
  send_local_list: { ocpp16: "SendLocalList", ocpp2: "SendLocalList" },
  send_local_list_full: { ocpp16: "SendLocalList", ocpp2: "SendLocalList" },
  send_local_list_differential: {
    ocpp16: "SendLocalList",
    ocpp2: "SendLocalList",
  },
  get_local_list_version: {
    ocpp16: "GetLocalListVersion",
    ocpp2: "GetLocalListVersion",
  },
  // These four served 1.6 only; they now name the 2.x call too.
  update_firmware: {
    ocpp16: "UpdateFirmware",
    ocpp2: "UpdateFirmware",
    templateChooses: [
      "firmware.location",
      "firmware.retrieveDateTime",
      "firmware.installDateTime",
      "retries",
      "retryInterval",
    ],
    csmsChooses: [
      "requestId",
      "firmware.signingCertificate",
      "firmware.signature",
    ],
    note: "2.x: firmware.location is usually <firmwareUrl> from the profile",
  },
  get_diagnostics: { ocpp16: "GetDiagnostics" },
  set_charging_profile: {
    ocpp16: "SetChargingProfile",
    ocpp2: "SetChargingProfile",
    templateChooses: ["evseId", "chargingProfile"],
    note: "2.x: chargingProfile.transactionId is <transactionId> for a TxProfile",
  },
  clear_charging_profile: {
    ocpp16: "ClearChargingProfile",
    ocpp2: "ClearChargingProfile",
    templateChooses: ["chargingProfileId | chargingProfileCriteria"],
  },
  get_composite_schedule: {
    ocpp16: "GetCompositeSchedule",
    ocpp2: "GetCompositeSchedule",
    templateChooses: ["evseId", "duration", "chargingRateUnit"],
  },
  // Names for the CSMS-initiated calls of the OCPP 2.0.1 Part 6 CSMS test cases.
  set_display_message: {
    ocpp2: "SetDisplayMessage",
    templateChooses: [
      "message.id",
      "message.priority",
      "message.state",
      "message.message",
      "message.startDateTime",
      "message.endDateTime",
      "message.transactionId",
    ],
    note: "message.transactionId is <transactionId> for a message bound to the running transaction",
  },
  change_availability: {
    ocpp16: "ChangeAvailability",
    ocpp2: "ChangeAvailability",
    templateChooses: ["connectorId", "type", "operationalStatus", "evse"],
    note: "1.6: connectorId and type; 2.x: operationalStatus and evse (absent: the whole station)",
  },
  get_charging_profiles: {
    ocpp2: "GetChargingProfiles",
    templateChooses: ["evseId", "chargingProfile"],
    csmsChooses: ["requestId"],
  },
  customer_information: {
    ocpp2: "CustomerInformation",
    templateChooses: [
      "report",
      "clear",
      "idToken | customerIdentifier | customerCertificate",
    ],
    csmsChooses: ["requestId"],
  },
  get_display_messages: {
    ocpp2: "GetDisplayMessages",
    templateChooses: ["id", "priority", "state"],
    csmsChooses: ["requestId"],
  },
  install_certificate: {
    ocpp2: "InstallCertificate",
    templateChooses: ["certificateType"],
    csmsChooses: ["certificate"],
    note: "the CSMS sends a PEM certificate it holds; the template does not judge its content",
  },
  get_transaction_status: {
    ocpp2: "GetTransactionStatus",
    templateChooses: ["transactionId"],
    note: "transactionId is <transactionId>, or absent to ask about queued messages in general",
  },
  get_monitoring_report: {
    ocpp2: "GetMonitoringReport",
    templateChooses: ["monitoringCriteria", "componentVariable"],
    csmsChooses: ["requestId"],
  },
  publish_firmware: {
    ocpp2: "PublishFirmware",
    templateChooses: ["location", "checksum", "retries", "retryInterval"],
    csmsChooses: ["requestId"],
    note: "location is usually <firmwareUrl> from the profile",
  },
  get_log: {
    ocpp2: "GetLog",
    templateChooses: [
      "logType",
      "log.remoteLocation",
      "log.oldestTimestamp",
      "log.latestTimestamp",
      "retries",
      "retryInterval",
    ],
    csmsChooses: ["requestId"],
    note: "log.remoteLocation is usually <uploadUrl> from the profile",
  },
  unpublish_firmware: {
    ocpp2: "UnpublishFirmware",
    templateChooses: ["checksum"],
  },
  set_network_profile: {
    ocpp2: "SetNetworkProfile",
    templateChooses: ["configurationSlot", "connectionData"],
    note: "connectionData.ocppCsmsUrl is the CSMS's own; the CSMS may replace it with the URL it serves",
  },
  reset_evse: {
    ocpp2: "Reset",
    templateChooses: ["type", "evseId"],
  },
  get_base_report: {
    ocpp2: "GetBaseReport",
    templateChooses: ["reportBase"],
    csmsChooses: ["requestId"],
  },
  set_variable_monitoring: {
    ocpp2: "SetVariableMonitoring",
    templateChooses: ["setMonitoringData"],
  },
  set_monitoring_level: {
    ocpp2: "SetMonitoringLevel",
    templateChooses: ["severity"],
  },
  get_installed_certificates: {
    ocpp2: "GetInstalledCertificateIds",
    templateChooses: ["certificateType"],
  },
  delete_certificate: {
    ocpp2: "DeleteCertificate",
    csmsChooses: ["certificateHashData"],
    note: "the hash data of a certificate the station reported in a GetInstalledCertificateIds answer",
  },
  clear_variable_monitoring: {
    ocpp2: "ClearVariableMonitoring",
    csmsChooses: ["id"],
    note: "ids of monitors the station reported (SetVariableMonitoring answer or NotifyMonitoringReport)",
  },
  clear_display_message: {
    ocpp2: "ClearDisplayMessage",
    templateChooses: ["id"],
  },
  set_monitoring_base: {
    ocpp2: "SetMonitoringBase",
    templateChooses: ["monitoringBase"],
  },
  get_report: {
    ocpp2: "GetReport",
    templateChooses: ["componentCriteria", "componentVariable"],
    csmsChooses: ["requestId"],
  },
  data_transfer: {
    ocpp16: "DataTransfer",
    ocpp2: "DataTransfer",
    templateChooses: ["vendorId", "messageId", "data"],
  },
};

/** The call a hook name stands for on an OCPP version, or undefined. */
export function hookAction(
  name: string,
  ocppVersion: string,
): string | undefined {
  if (!Object.hasOwn(HOOK_CONTRACTS, name)) return undefined;
  const contract = HOOK_CONTRACTS[name];
  return /1\.6/.test(ocppVersion) ? contract.ocpp16 : contract.ocpp2;
}
