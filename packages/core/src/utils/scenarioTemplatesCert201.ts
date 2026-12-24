import type { ScenarioDefinition } from "../cp/application/scenario/ScenarioTypes";

import cert201AuthorizeBlockedJson from "./scenarios/cert201-authorize-blocked.json";
import cert201AuthorizeExpiredJson from "./scenarios/cert201-authorize-expired.json";
import cert201AuthorizeInvalidJson from "./scenarios/cert201-authorize-invalid.json";
import cert201AuthorizeKeycodeInvalidJson from "./scenarios/cert201-authorize-keycode-invalid.json";
import cert201CancelReservationJson from "./scenarios/cert201-cancel-reservation.json";
import cert201CancelReservationRejectedJson from "./scenarios/cert201-cancel-reservation-rejected.json";
import cert201SendLocalListFullEntriesJson from "./scenarios/cert201-send-local-list-full-entries.json";
import cert201SendLocalListDifferentialUpdateJson from "./scenarios/cert201-send-local-list-differential-update.json";
import cert201SendLocalListDifferentialRemoveJson from "./scenarios/cert201-send-local-list-differential-remove.json";
import cert201SendLocalListFullEmptyJson from "./scenarios/cert201-send-local-list-full-empty.json";
import cert201ReservationExpiredJson from "./scenarios/cert201-reservation-expired.json";
import cert201ReservationRemovedFaultedJson from "./scenarios/cert201-reservation-removed-faulted.json";
import cert201ChargingIdFirstJson from "./scenarios/cert201-charging-id-first.json";
import cert201ChargingPluginFirstJson from "./scenarios/cert201-charging-plugin-first.json";
import cert201ClearCacheJson from "./scenarios/cert201-clear-cache.json";
import cert201GetVariablesSingleJson from "./scenarios/cert201-get-variables-single.json";
import cert201GetVariablesMultipleJson from "./scenarios/cert201-get-variables-multiple.json";
import cert201SetVariablesSingleJson from "./scenarios/cert201-set-variables-single.json";
import cert201SetVariablesMultipleJson from "./scenarios/cert201-set-variables-multiple.json";
import cert201ClearAuthorizationCacheRejectedJson from "./scenarios/cert201-clear-authorization-cache-rejected.json";
import cert201GetLocalListVersionListedJson from "./scenarios/cert201-get-local-list-version-listed.json";
import cert201GetLocalListVersionEmptyJson from "./scenarios/cert201-get-local-list-version-empty.json";
import cert201TriggerNotImplementedJson from "./scenarios/cert201-trigger-not-implemented.json";
import cert201ColdBootJson from "./scenarios/cert201-cold-boot.json";
import cert201DataTransferJson from "./scenarios/cert201-data-transfer.json";
import cert201EvSideDisconnectJson from "./scenarios/cert201-ev-side-disconnect.json";
import cert201MeterValuesJson from "./scenarios/cert201-meter-values.json";
import cert201NotifyEventJson from "./scenarios/cert201-notify-event.json";
import cert201RemoteStartJson from "./scenarios/cert201-remote-start.json";
import cert201RemoteStartRejectedJson from "./scenarios/cert201-remote-start-rejected.json";
import cert201SetChargingProfileAllEvseJson from "./scenarios/cert201-set-charging-profile-all-evse.json";
import cert201SetChargingProfileRecurringJson from "./scenarios/cert201-set-charging-profile-recurring.json";
import cert201SetChargingProfileTxRunningJson from "./scenarios/cert201-set-charging-profile-tx-running.json";
import cert201SetChargingProfileMultipleJson from "./scenarios/cert201-set-charging-profile-multiple.json";
import cert201SetChargingProfileNotSupportedJson from "./scenarios/cert201-set-charging-profile-not-supported.json";
import cert201RemoteStartStopJson from "./scenarios/cert201-remote-start-stop.json";
import cert201RemoteStopJson from "./scenarios/cert201-remote-stop.json";
import cert201RemoteStopRejectedJson from "./scenarios/cert201-remote-stop-rejected.json";
import cert201SetChargingProfileTxDefaultJson from "./scenarios/cert201-set-charging-profile-tx-default.json";
import cert201ClearChargingProfileByIdJson from "./scenarios/cert201-clear-charging-profile-by-id.json";
import cert201GetCompositeScheduleEvseJson from "./scenarios/cert201-get-composite-schedule-evse.json";
import cert201UpdateFirmwareInstalledJson from "./scenarios/cert201-update-firmware-installed.json";
import cert201ReserveNowFaultedJson from "./scenarios/cert201-reserve-now-faulted.json";
import cert201SetChargingProfileStationMaxJson from "./scenarios/cert201-set-charging-profile-station-max.json";
import cert201SetChargingProfileReplaceJson from "./scenarios/cert201-set-charging-profile-replace.json";
import cert201ClearChargingProfileByCriteriaJson from "./scenarios/cert201-clear-charging-profile-by-criteria.json";
import cert201ClearChargingProfileUnknownJson from "./scenarios/cert201-clear-charging-profile-unknown.json";
import cert201UpdateFirmwareAcceptedCanceledJson from "./scenarios/cert201-update-firmware-accepted-canceled.json";
import cert201ReserveNowOccupiedJson from "./scenarios/cert201-reserve-now-occupied.json";
import cert201UpdateFirmwareInstallScheduledJson from "./scenarios/cert201-update-firmware-install-scheduled.json";
import cert201UpdateFirmwareDownloadScheduledJson from "./scenarios/cert201-update-firmware-download-scheduled.json";
import cert201UpdateFirmwareInvalidCertificateJson from "./scenarios/cert201-update-firmware-invalid-certificate.json";
import cert201UpdateFirmwareInvalidSignatureJson from "./scenarios/cert201-update-firmware-invalid-signature.json";
import cert201UpdateFirmwareDownloadFailedJson from "./scenarios/cert201-update-firmware-download-failed.json";
import cert201UpdateFirmwareInstallVerificationFailedJson from "./scenarios/cert201-update-firmware-install-verification-failed.json";
import cert201UpdateFirmwareInstallationFailedJson from "./scenarios/cert201-update-firmware-installation-failed.json";
import cert201GetCompositeScheduleStationJson from "./scenarios/cert201-get-composite-schedule-station.json";
import cert201ReserveNowRejectedJson from "./scenarios/cert201-reserve-now-rejected.json";
import cert201ReserveNowUnavailableJson from "./scenarios/cert201-reserve-now-unavailable.json";
import cert201ResetImmediateJson from "./scenarios/cert201-reset-immediate.json";
import cert201ResetOnidleJson from "./scenarios/cert201-reset-onidle.json";
import cert201TriggerMessageJson from "./scenarios/cert201-trigger-message.json";
import cert201TriggerMessageRejectedJson from "./scenarios/cert201-trigger-message-rejected.json";
import cert201UnlockOngoingTransactionJson from "./scenarios/cert201-unlock-ongoing-transaction.json";
import cert201TriggerMeterValuesEvseJson from "./scenarios/cert201-trigger-meter-values-evse.json";
import cert201TriggerMeterValuesAllJson from "./scenarios/cert201-trigger-meter-values-all.json";
import cert201TriggerTransactionEventEvseJson from "./scenarios/cert201-trigger-transaction-event-evse.json";
import cert201TriggerTransactionEventAllJson from "./scenarios/cert201-trigger-transaction-event-all.json";
import cert201TriggerLogStatusJson from "./scenarios/cert201-trigger-log-status.json";
import cert201TriggerFirmwareStatusJson from "./scenarios/cert201-trigger-firmware-status.json";
import cert201TriggerHeartbeatJson from "./scenarios/cert201-trigger-heartbeat.json";
import cert201ResetNoTransactionOnidleJson from "./scenarios/cert201-reset-no-transaction-onidle.json";
import essentialCpBehavior201Json from "./scenarios/essential-cp-behavior-201.json";
import fullChargingCycle201Json from "./scenarios/full-charging-cycle-201.json";
import remoteStartAutoMeter201Json from "./scenarios/remote-start-auto-meter-201.json";
import resilienceAuthorizationRejected201Json from "./scenarios/resilience-authorization-rejected-201.json";
import resilienceConnectorFaultRecovery201Json from "./scenarios/resilience-connector-fault-recovery-201.json";
import resilienceEvDisconnectRecovery201Json from "./scenarios/resilience-ev-disconnect-recovery-201.json";
import resilienceTemporaryUnavailableRecovery201Json from "./scenarios/resilience-temporary-unavailable-recovery-201.json";
import cert201LockFailureEventJson from "./scenarios/cert201-lock-failure-event.json";
import cert201AlertEventHardwiredMonitorJson from "./scenarios/cert201-alert-event-hardwired-monitor.json";
import cert201AlertEventWriteOnlyJson from "./scenarios/cert201-alert-event-write-only.json";
import cert201AlertEventClearedJson from "./scenarios/cert201-alert-event-cleared.json";
import cert201ExternalLimitSetJson from "./scenarios/cert201-external-limit-set.json";
import cert201ExternalLimitClearedJson from "./scenarios/cert201-external-limit-cleared.json";
import cert201ExternalLimitClearedTransactionJson from "./scenarios/cert201-external-limit-cleared-transaction.json";
import cert201CustomDataJson from "./scenarios/cert201-custom-data.json";
import cert201TransactionStartEvDetectedJson from "./scenarios/cert201-transaction-start-ev-detected.json";
import cert201TransactionStopEvConnectTimeoutJson from "./scenarios/cert201-transaction-stop-ev-connect-timeout.json";
import cert201TransactionStopEvDepartedJson from "./scenarios/cert201-transaction-stop-ev-departed.json";
import cert201TransactionStopEnergyTransferEndedJson from "./scenarios/cert201-transaction-stop-energy-transfer-ended.json";
import cert201TransactionStopSuspendedEvJson from "./scenarios/cert201-transaction-stop-suspended-ev.json";
import cert201TransactionStopLocalAuthorizedJson from "./scenarios/cert201-transaction-stop-local-authorized.json";
import cert201TransactionStartEvNotReadyJson from "./scenarios/cert201-transaction-start-ev-not-ready.json";
import cert201TransactionSeqnoRestartJson from "./scenarios/cert201-transaction-seqno-restart.json";
import cert201TransactionEvSideDisconnectSuspendJson from "./scenarios/cert201-transaction-ev-side-disconnect-suspend.json";
import cert201ClockAlignedValuesTransactionJson from "./scenarios/cert201-clock-aligned-values-transaction.json";
import cert201ClockAlignedValuesEndedJson from "./scenarios/cert201-clock-aligned-values-ended.json";
import cert201ClockAlignedValuesSignedJson from "./scenarios/cert201-clock-aligned-values-signed.json";
import cert201TransactionBeginMeterValueJson from "./scenarios/cert201-transaction-begin-meter-value.json";
import cert201TransactionBeginEvseUnknownJson from "./scenarios/cert201-transaction-begin-evse-unknown.json";
import cert201SampledValuesUpdatedJson from "./scenarios/cert201-sampled-values-updated.json";
import cert201SampledValuesEndedJson from "./scenarios/cert201-sampled-values-ended.json";
import cert201SampledValuesSignedJson from "./scenarios/cert201-sampled-values-signed.json";
import cert16DiagnosticsStatusNotificationJson from "./scenarios/cert16-diagnostics-status-notification.json";
import cert16FirmwareStatusNotificationJson from "./scenarios/cert16-firmware-status-notification.json";
import cert16TransactionDeliveredLateJson from "./scenarios/cert16-transaction-delivered-late.json";
import cert16TimeNotationJson from "./scenarios/cert16-time-notation.json";
import cert201TransactionStartPowerPathClosedJson from "./scenarios/cert201-transaction-start-power-path-closed.json";
import cert201TransactionStartEnergyTransferJson from "./scenarios/cert201-transaction-start-energy-transfer.json";
import cert201TransactionStartDataSignedJson from "./scenarios/cert201-transaction-start-data-signed.json";
import cert201TransactionStopEvSideDeauthorizedJson from "./scenarios/cert201-transaction-stop-ev-side-deauthorized.json";
import cert201TransactionStopEvDisconnectedStationSideJson from "./scenarios/cert201-transaction-stop-ev-disconnected-station-side.json";

/**
 * The bundled templates from the first `cert201-*` one to the last, in the
 * order of the registry (`scenarioTemplates.ts` builds the entries from them).
 */
export const cert201BlockDefinitions: ScenarioDefinition[] = [
  cert201AuthorizeBlockedJson as unknown as ScenarioDefinition,
  cert201AuthorizeExpiredJson as unknown as ScenarioDefinition,
  cert201AuthorizeInvalidJson as unknown as ScenarioDefinition,
  cert201AuthorizeKeycodeInvalidJson as unknown as ScenarioDefinition,
  cert201CancelReservationJson as unknown as ScenarioDefinition,
  cert201CancelReservationRejectedJson as unknown as ScenarioDefinition,
  cert201SendLocalListFullEntriesJson as unknown as ScenarioDefinition,
  cert201SendLocalListDifferentialUpdateJson as unknown as ScenarioDefinition,
  cert201SendLocalListDifferentialRemoveJson as unknown as ScenarioDefinition,
  cert201SendLocalListFullEmptyJson as unknown as ScenarioDefinition,
  cert201ReservationExpiredJson as unknown as ScenarioDefinition,
  cert201ReservationRemovedFaultedJson as unknown as ScenarioDefinition,
  cert201ChargingIdFirstJson as unknown as ScenarioDefinition,
  cert201ChargingPluginFirstJson as unknown as ScenarioDefinition,
  cert201ClearCacheJson as unknown as ScenarioDefinition,
  cert201GetVariablesSingleJson as unknown as ScenarioDefinition,
  cert201GetVariablesMultipleJson as unknown as ScenarioDefinition,
  cert201SetVariablesSingleJson as unknown as ScenarioDefinition,
  cert201SetVariablesMultipleJson as unknown as ScenarioDefinition,
  cert201ClearAuthorizationCacheRejectedJson as unknown as ScenarioDefinition,
  cert201GetLocalListVersionListedJson as unknown as ScenarioDefinition,
  cert201GetLocalListVersionEmptyJson as unknown as ScenarioDefinition,
  cert201TriggerNotImplementedJson as unknown as ScenarioDefinition,
  cert201ColdBootJson as unknown as ScenarioDefinition,
  cert201DataTransferJson as unknown as ScenarioDefinition,
  cert201EvSideDisconnectJson as unknown as ScenarioDefinition,
  cert201MeterValuesJson as unknown as ScenarioDefinition,
  cert201NotifyEventJson as unknown as ScenarioDefinition,
  cert201RemoteStartJson as unknown as ScenarioDefinition,
  cert201RemoteStartRejectedJson as unknown as ScenarioDefinition,
  cert201SetChargingProfileAllEvseJson as unknown as ScenarioDefinition,
  cert201SetChargingProfileRecurringJson as unknown as ScenarioDefinition,
  cert201SetChargingProfileTxRunningJson as unknown as ScenarioDefinition,
  cert201SetChargingProfileMultipleJson as unknown as ScenarioDefinition,
  cert201SetChargingProfileNotSupportedJson as unknown as ScenarioDefinition,
  cert201RemoteStartStopJson as unknown as ScenarioDefinition,
  cert201RemoteStopJson as unknown as ScenarioDefinition,
  cert201RemoteStopRejectedJson as unknown as ScenarioDefinition,
  cert201SetChargingProfileTxDefaultJson as unknown as ScenarioDefinition,
  cert201ClearChargingProfileByIdJson as unknown as ScenarioDefinition,
  cert201GetCompositeScheduleEvseJson as unknown as ScenarioDefinition,
  cert201UpdateFirmwareInstalledJson as unknown as ScenarioDefinition,
  cert201ReserveNowFaultedJson as unknown as ScenarioDefinition,
  cert201SetChargingProfileStationMaxJson as unknown as ScenarioDefinition,
  cert201SetChargingProfileReplaceJson as unknown as ScenarioDefinition,
  cert201ClearChargingProfileByCriteriaJson as unknown as ScenarioDefinition,
  cert201ClearChargingProfileUnknownJson as unknown as ScenarioDefinition,
  cert201UpdateFirmwareAcceptedCanceledJson as unknown as ScenarioDefinition,
  cert201ReserveNowOccupiedJson as unknown as ScenarioDefinition,
  cert201UpdateFirmwareInstallScheduledJson as unknown as ScenarioDefinition,
  cert201UpdateFirmwareDownloadScheduledJson as unknown as ScenarioDefinition,
  cert201UpdateFirmwareInvalidCertificateJson as unknown as ScenarioDefinition,
  cert201UpdateFirmwareInvalidSignatureJson as unknown as ScenarioDefinition,
  cert201UpdateFirmwareDownloadFailedJson as unknown as ScenarioDefinition,
  cert201UpdateFirmwareInstallVerificationFailedJson as unknown as ScenarioDefinition,
  cert201UpdateFirmwareInstallationFailedJson as unknown as ScenarioDefinition,
  cert201GetCompositeScheduleStationJson as unknown as ScenarioDefinition,
  cert201ReserveNowRejectedJson as unknown as ScenarioDefinition,
  cert201ReserveNowUnavailableJson as unknown as ScenarioDefinition,
  cert201ResetImmediateJson as unknown as ScenarioDefinition,
  cert201ResetOnidleJson as unknown as ScenarioDefinition,
  cert201TriggerMessageJson as unknown as ScenarioDefinition,
  cert201TriggerMessageRejectedJson as unknown as ScenarioDefinition,
  cert201UnlockOngoingTransactionJson as unknown as ScenarioDefinition,
  cert201TriggerMeterValuesEvseJson as unknown as ScenarioDefinition,
  cert201TriggerMeterValuesAllJson as unknown as ScenarioDefinition,
  cert201TriggerTransactionEventEvseJson as unknown as ScenarioDefinition,
  cert201TriggerTransactionEventAllJson as unknown as ScenarioDefinition,
  cert201TriggerLogStatusJson as unknown as ScenarioDefinition,
  cert201TriggerFirmwareStatusJson as unknown as ScenarioDefinition,
  cert201TriggerHeartbeatJson as unknown as ScenarioDefinition,
  cert201ResetNoTransactionOnidleJson as unknown as ScenarioDefinition,
  essentialCpBehavior201Json as unknown as ScenarioDefinition,
  fullChargingCycle201Json as unknown as ScenarioDefinition,
  remoteStartAutoMeter201Json as unknown as ScenarioDefinition,
  resilienceAuthorizationRejected201Json as unknown as ScenarioDefinition,
  resilienceConnectorFaultRecovery201Json as unknown as ScenarioDefinition,
  resilienceEvDisconnectRecovery201Json as unknown as ScenarioDefinition,
  resilienceTemporaryUnavailableRecovery201Json as unknown as ScenarioDefinition,

  // Station-initiated CSMS checks (#1213): judged on the CSMS's answers.
  cert201LockFailureEventJson as unknown as ScenarioDefinition,
  cert201AlertEventHardwiredMonitorJson as unknown as ScenarioDefinition,
  cert201AlertEventWriteOnlyJson as unknown as ScenarioDefinition,
  cert201AlertEventClearedJson as unknown as ScenarioDefinition,
  cert201ExternalLimitSetJson as unknown as ScenarioDefinition,
  cert201ExternalLimitClearedJson as unknown as ScenarioDefinition,
  cert201ExternalLimitClearedTransactionJson as unknown as ScenarioDefinition,
  cert201CustomDataJson as unknown as ScenarioDefinition,
  cert201TransactionStartEvDetectedJson as unknown as ScenarioDefinition,
  cert201TransactionStopEvConnectTimeoutJson as unknown as ScenarioDefinition,
  cert201TransactionStopEvDepartedJson as unknown as ScenarioDefinition,
  cert201TransactionStopEnergyTransferEndedJson as unknown as ScenarioDefinition,
  cert201TransactionStopSuspendedEvJson as unknown as ScenarioDefinition,
  cert201TransactionStopLocalAuthorizedJson as unknown as ScenarioDefinition,
  cert201TransactionStartEvNotReadyJson as unknown as ScenarioDefinition,
  cert201TransactionSeqnoRestartJson as unknown as ScenarioDefinition,
  cert201TransactionEvSideDisconnectSuspendJson as unknown as ScenarioDefinition,
  cert201ClockAlignedValuesTransactionJson as unknown as ScenarioDefinition,
  cert201ClockAlignedValuesEndedJson as unknown as ScenarioDefinition,
  cert201ClockAlignedValuesSignedJson as unknown as ScenarioDefinition,
  cert201TransactionBeginMeterValueJson as unknown as ScenarioDefinition,
  cert201TransactionBeginEvseUnknownJson as unknown as ScenarioDefinition,
  cert201SampledValuesUpdatedJson as unknown as ScenarioDefinition,
  cert201SampledValuesEndedJson as unknown as ScenarioDefinition,
  cert201SampledValuesSignedJson as unknown as ScenarioDefinition,
  cert16DiagnosticsStatusNotificationJson as unknown as ScenarioDefinition,
  cert16FirmwareStatusNotificationJson as unknown as ScenarioDefinition,
  cert16TransactionDeliveredLateJson as unknown as ScenarioDefinition,
  cert16TimeNotationJson as unknown as ScenarioDefinition,
  cert201TransactionStartPowerPathClosedJson as unknown as ScenarioDefinition,
  cert201TransactionStartEnergyTransferJson as unknown as ScenarioDefinition,
  cert201TransactionStartDataSignedJson as unknown as ScenarioDefinition,
  cert201TransactionStopEvSideDeauthorizedJson as unknown as ScenarioDefinition,
  cert201TransactionStopEvDisconnectedStationSideJson as unknown as ScenarioDefinition,
];
