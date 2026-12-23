import type {
  AssertionType,
  CsmsExpectations,
  ScenarioDefinition,
} from "../cp/application/scenario/ScenarioTypes";

import essentialCpBehaviorJson from "./scenarios/essential-cp-behavior.json";
import fullChargingCycleJson from "./scenarios/full-charging-cycle.json";
import smartChargingJson from "./scenarios/smart-charging.json";
import multiStatusMonitorJson from "./scenarios/multi-status-monitor.json";
import statusTriggeredActionsJson from "./scenarios/status-triggered-actions.json";
import remoteStartAutoMeterJson from "./scenarios/remote-start-auto-meter.json";
import remoteStartTimeoutFallbackJson from "./scenarios/remote-start-timeout-fallback.json";
import parallelHeartbeatSessionJson from "./scenarios/parallel-heartbeat-session.json";

// OCPP 1.6 Core certification scenarios (issue #110, first slice). TC
// numbers follow the issue's own numbering, not an external test suite.
import cert16Tc001ColdBootJson from "./scenarios/cert16-tc001-cold-boot.json";
import cert16Tc003ChargingPluginFirstJson from "./scenarios/cert16-tc003-charging-plugin-first.json";
import cert16Tc004ChargingIdFirstJson from "./scenarios/cert16-tc004-charging-id-first.json";
import cert16Tc005EvSideDisconnectJson from "./scenarios/cert16-tc005-ev-side-disconnect.json";
import cert16Tc010RemoteStartJson from "./scenarios/cert16-tc010-remote-start.json";
import cert16Tc011RemoteStartStopJson from "./scenarios/cert16-tc011-remote-start-stop.json";
import cert16Tc012RemoteStopJson from "./scenarios/cert16-tc012-remote-stop.json";
import cert16Tc013HardResetJson from "./scenarios/cert16-tc013-hard-reset.json";
import cert16Tc014SoftResetJson from "./scenarios/cert16-tc014-soft-reset.json";
import cert16Tc017UnlockOccupiedJson from "./scenarios/cert16-tc017-unlock-occupied.json";
import cert16Tc018UnlockFailureJson from "./scenarios/cert16-tc018-unlock-failure.json";
import cert16Tc019GetConfigAllJson from "./scenarios/cert16-tc019-get-configuration-all.json";
import cert16Tc019GetConfigKeyJson from "./scenarios/cert16-tc019-get-configuration-key.json";
import cert16Tc021ChangeConfigJson from "./scenarios/cert16-tc021-change-configuration.json";
import cert16Tc031UnlockUnknownJson from "./scenarios/cert16-tc031-unlock-unknown-connector.json";
import cert16Tc061ClearCacheJson from "./scenarios/cert16-tc061-clear-cache.json";
import cert16Tc064DataTransferJson from "./scenarios/cert16-tc064-data-transfer.json";
import cert16Tc024LockFailureJson from "./scenarios/cert16-tc024-lock-failure.json";
import cert16Tc026RemoteStartRejectedJson from "./scenarios/cert16-tc026-remote-start-rejected.json";
import cert16Tc028RemoteStopRejectedJson from "./scenarios/cert16-tc028-remote-stop-rejected.json";
import cert16ReservationBasicJson from "./scenarios/cert16-reservation-basic.json";

// OCPP 1.6 LocalList certification scenarios (issue #110, PR 3).
import cert16Tc042_1GetLocalListVersionNotSupportedJson from "./scenarios/cert16-tc042-1-get-local-list-version-not-supported.json";
import cert16Tc042_2GetLocalListVersionEmptyJson from "./scenarios/cert16-tc042-2-get-local-list-version-empty.json";
import cert16Tc043_1SendLocalListNotSupportedJson from "./scenarios/cert16-tc043-1-send-local-list-not-supported.json";
import cert16Tc043_3SendLocalListFailedJson from "./scenarios/cert16-tc043-3-send-local-list-failed.json";
import cert16Tc043_4SendLocalListFullJson from "./scenarios/cert16-tc043-4-send-local-list-full.json";
import cert16Tc043_5SendLocalListDifferentialJson from "./scenarios/cert16-tc043-5-send-local-list-differential.json";

// OCPP 1.6 Reservation certification scenarios (issue #110, PR 3).
import cert16Tc048_1ReserveNowFaultedJson from "./scenarios/cert16-tc048-1-reserve-now-faulted.json";
import cert16Tc048_2ReserveNowOccupiedJson from "./scenarios/cert16-tc048-2-reserve-now-occupied.json";
import cert16Tc048_3ReserveNowUnavailableJson from "./scenarios/cert16-tc048-3-reserve-now-unavailable.json";
import cert16Tc048_4ReserveNowRejectedJson from "./scenarios/cert16-tc048-4-reserve-now-rejected.json";
import cert16Tc051CancelReservationJson from "./scenarios/cert16-tc051-cancel-reservation.json";
import cert16Tc052CancelReservationRejectedJson from "./scenarios/cert16-tc052-cancel-reservation-rejected.json";

// OCPP 1.6 RemoteTrigger certification scenarios (issue #110, PR 4).
import cert16Tc054TriggerMessageJson from "./scenarios/cert16-tc054-trigger-message.json";
import cert16Tc055TriggerMessageRejectedJson from "./scenarios/cert16-tc055-trigger-message-rejected.json";

// OCPP 1.6 SmartCharging certification scenarios (issue #110, PR 4).
import cert16Tc056CentralSmartChargingTxDefaultJson from "./scenarios/cert16-tc056-central-smart-charging-txdefault.json";
import cert16Tc057CentralSmartChargingTxProfileJson from "./scenarios/cert16-tc057-central-smart-charging-txprofile.json";
import cert16Tc059RemoteStartWithProfileJson from "./scenarios/cert16-tc059-remote-start-with-profile.json";
import cert16Tc066GetCompositeScheduleJson from "./scenarios/cert16-tc066-get-composite-schedule.json";
import cert16Tc067ClearChargingProfileJson from "./scenarios/cert16-tc067-clear-charging-profile.json";

// OCPP 1.6 Firmware certification scenarios (issue #110, PR 5).
import cert16Tc044_1FirmwareUpdateJson from "./scenarios/cert16-tc044-1-firmware-update.json";
import cert16Tc044_2FirmwareDownloadFailedJson from "./scenarios/cert16-tc044-2-firmware-download-failed.json";
import cert16Tc044_3FirmwareInstallFailedJson from "./scenarios/cert16-tc044-3-firmware-install-failed.json";
import cert16Tc045_1GetDiagnosticsJson from "./scenarios/cert16-tc045-1-get-diagnostics.json";

// OCPP 1.6 Authorize outcome certification scenarios (issue #181): the
// local-start Authorize gate landed in #181 makes these newly expressible
// (a denied Authorize.conf is now a non-throwing scenario skip instead of
// an unmodeled no-op) — see the README's Out-of-Scope section history.
import cert16Tc023_1AuthorizeInvalidJson from "./scenarios/cert16-tc023-1-authorize-invalid.json";
import cert16Tc023_2AuthorizeExpiredJson from "./scenarios/cert16-tc023-2-authorize-expired.json";
import cert16Tc023_3AuthorizeBlockedJson from "./scenarios/cert16-tc023-3-authorize-blocked.json";

// OCPP 1.6 Certificate quirks (issue #247 Phase 3): probe with OCTT legacy
// behaviors (RSA CSR, CRLF PEM, RSASSA-PKCS1-v1_5 only, hidden CpoName).
import cert16OcttStrictnessProbeJson from "./scenarios/cert16-octt-strictness-probe.json";

// Operational failure / recovery scenarios (issue #444, #455): assertion-driven,
// each ends in a machine-readable run verdict.
import resilienceCommunicationLossRecoveryJson from "./scenarios/resilience-communication-loss-recovery.json";
import resilienceConnectorFaultRecoveryJson from "./scenarios/resilience-connector-fault-recovery.json";
import resilienceEvDisconnectRecoveryJson from "./scenarios/resilience-ev-disconnect-recovery.json";
import resilienceTemporaryUnavailableRecoveryJson from "./scenarios/resilience-temporary-unavailable-recovery.json";
import resilienceAuthorizationRejectedJson from "./scenarios/resilience-authorization-rejected.json";
import resiliencePowerLossRecoveryJson from "./scenarios/resilience-power-loss-recovery.json";

// Data-flow showcase templates (schema 1.7): branch on the answer to an
// ocppCall (`$from` root `response`), `$match` switch cases, a loop that
// exits on the connector's SoC, and a replaced CSMS call.
import dataflowAuthorizeBranch16Json from "./scenarios/dataflow-authorize-branch-16.json";
import dataflowAuthorizeBranch201Json from "./scenarios/dataflow-authorize-branch-201.json";
import dataflowRemoteStartReauthorize16Json from "./scenarios/dataflow-remote-start-reauthorize-16.json";
import dataflowRemoteStartReauthorize201Json from "./scenarios/dataflow-remote-start-reauthorize-201.json";
import dataflowCallErrorHandlingJson from "./scenarios/dataflow-call-error-handling.json";
import dataflowChargeToSocJson from "./scenarios/dataflow-charge-to-soc.json";

// RPC robustness templates (#1169): how the CSMS handles an unknown action, a
// malformed frame, a schema-invalid payload and a reconnect after a reboot.
// Tagged `rpc` and left out of the default suite set.
import rpcUnknownAction16Json from "./scenarios/rpc-unknown-action-16.json";
import rpcUnknownAction201Json from "./scenarios/rpc-unknown-action-201.json";
import rpcMalformedFrame16Json from "./scenarios/rpc-malformed-frame-16.json";
import rpcMalformedFrame201Json from "./scenarios/rpc-malformed-frame-201.json";
import rpcInvalidPayload16Json from "./scenarios/rpc-invalid-payload-16.json";
import rpcInvalidPayload201Json from "./scenarios/rpc-invalid-payload-201.json";
import rpcReconnectAfterReboot16Json from "./scenarios/rpc-reconnect-after-reboot-16.json";
import rpcReconnectAfterReboot201Json from "./scenarios/rpc-reconnect-after-reboot-201.json";

export interface ScenarioTemplate {
  id: string;
  name: string;
  description: string;
  targetType: "chargePoint" | "connector";
  /** OCPP versions the template's wire shapes are written for (schema 1.12). */
  ocppVersions: string[];
  /** What the template needs from the CSMS to take its intended path (schema 1.12). */
  csmsExpectations?: CsmsExpectations;
  /** Labels the template declares for selection (schema 1.14). */
  tags?: string[];
  /** Specification requirement ids the template checks (schema 1.14). */
  specRefs?: string[];
  /** One line per assertion the template's run is judged by. */
  assertions: ScenarioTemplateAssertionInfo[];
  createScenario: (
    chargePointId: string,
    connectorId: number | null,
  ) => ScenarioDefinition;
}

// OCPP 2.0.1 / 2.1 variants of the core flows, the OCA-style CP-side cases and the
// resilience scenarios: the graph of the 1.6 template with 2.x payloads, expectations and assertions.
import cert201AuthorizeBlockedJson from "./scenarios/cert201-authorize-blocked.json";
import cert201AuthorizeExpiredJson from "./scenarios/cert201-authorize-expired.json";
import cert201AuthorizeInvalidJson from "./scenarios/cert201-authorize-invalid.json";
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
import cert201SetChargingProfileTxNoTransactionJson from "./scenarios/cert201-set-charging-profile-tx-no-transaction.json";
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

// Station-initiated CSMS checks (#1213): judged on the CSMS's answers.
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

export interface ScenarioTemplateAssertionInfo {
  id: string;
  type: AssertionType;
  description: string;
}

/**
 * What the template catalogue (`list_scenario_templates`, `scenario.templates`,
 * the MCP `scenario_templates` tool, the web console) reports for one template.
 */
export interface ScenarioTemplateSummary {
  id: string;
  name: string;
  description: string;
  targetType: "chargePoint" | "connector";
  ocppVersions: string[];
  csmsExpectations?: CsmsExpectations;
  tags?: string[];
  specRefs?: string[];
  assertions: ScenarioTemplateAssertionInfo[];
}

/** The catalogue entry of a template (see {@link ScenarioTemplateSummary}). */
export function summarizeTemplate(
  t: ScenarioTemplate,
): ScenarioTemplateSummary {
  return {
    id: t.id,
    name: t.name,
    description: t.description,
    targetType: t.targetType,
    ocppVersions: t.ocppVersions,
    ...(t.csmsExpectations ? { csmsExpectations: t.csmsExpectations } : {}),
    ...(t.tags ? { tags: t.tags } : {}),
    ...(t.specRefs ? { specRefs: t.specRefs } : {}),
    assertions: t.assertions,
  };
}

/**
 * Each built-in template is a flat ScenarioDefinition JSON file under
 * ./scenarios/. The same shape that
 * docs/examples/scenarios/demo-charging.json uses, so the daemon's
 * --scenario-template-file path can load any of these straight off
 * disk without going through this loader.
 *
 * `templateFromJson` wraps the JSON in the editor-facing ScenarioTemplate
 * interface and `createScenario` deep-clones the nodes/edges + synthesizes
 * a per-instance `id` so:
 *   1. the daemon's per-connector seed loop in CPRegistry.create doesn't
 *      collide on Date.now() and overwrite earlier connectors' rows
 *   2. editing one loaded instance doesn't leak mutations back into the
 *      shared JSON module.
 */
function templateFromJson(json: ScenarioDefinition): ScenarioTemplate {
  return {
    id: json.id,
    name: json.name,
    description: json.description ?? "",
    targetType: json.targetType,
    ocppVersions: json.ocppVersions ?? ["1.6"],
    csmsExpectations: json.csmsExpectations,
    ...(json.tags ? { tags: json.tags } : {}),
    ...(json.specRefs ? { specRefs: json.specRefs } : {}),
    assertions: (json.assertions ?? []).map((a) => ({
      id: a.id,
      type: a.type,
      description: a.description ?? a.id,
    })),
    createScenario: (chargePointId, connectorId) => {
      const now = new Date().toISOString();
      const suffix = Math.random().toString(36).slice(2, 8);
      return {
        ...json,
        id: `${json.id}-${chargePointId}-c${connectorId ?? "cp"}-${Date.now()}-${suffix}`,
        // Which template this came from. The instance id embeds Date.now(), so
        // without this the daemon can't tell "another instance of the same
        // template" from "a different scenario" and every boot stacked up one
        // more copy per connector.
        templateId: json.id,
        targetType: json.targetType,
        targetId: connectorId ?? undefined,
        nodes: structuredClone(json.nodes),
        edges: structuredClone(json.edges),
        trigger: json.trigger ?? { type: "manual" },
        defaultExecutionMode: json.defaultExecutionMode ?? "oneshot",
        enabled: json.enabled ?? true,
        evSettings: json.evSettings
          ? structuredClone(json.evSettings)
          : undefined,
        createdAt: now,
        updatedAt: now,
      };
    },
  };
}

/**
 * All available templates. Essential first so it surfaces at the top of
 * the template picker and as the seed in CPRegistry.create.
 */
export const scenarioTemplates: ScenarioTemplate[] = [
  templateFromJson(essentialCpBehaviorJson as unknown as ScenarioDefinition),
  templateFromJson(fullChargingCycleJson as unknown as ScenarioDefinition),
  templateFromJson(smartChargingJson as unknown as ScenarioDefinition),
  templateFromJson(multiStatusMonitorJson as unknown as ScenarioDefinition),
  templateFromJson(statusTriggeredActionsJson as unknown as ScenarioDefinition),
  templateFromJson(remoteStartAutoMeterJson as unknown as ScenarioDefinition),
  templateFromJson(
    remoteStartTimeoutFallbackJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    parallelHeartbeatSessionJson as unknown as ScenarioDefinition,
  ),

  // OCPP 1.6 Core certification scenarios (issue #110, first slice) —
  // grouped together so they surface as a block in the template picker.
  templateFromJson(cert16Tc001ColdBootJson as unknown as ScenarioDefinition),
  templateFromJson(
    cert16Tc003ChargingPluginFirstJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc004ChargingIdFirstJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc005EvSideDisconnectJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(cert16Tc010RemoteStartJson as unknown as ScenarioDefinition),
  templateFromJson(
    cert16Tc011RemoteStartStopJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(cert16Tc012RemoteStopJson as unknown as ScenarioDefinition),
  templateFromJson(cert16Tc013HardResetJson as unknown as ScenarioDefinition),
  templateFromJson(cert16Tc014SoftResetJson as unknown as ScenarioDefinition),
  templateFromJson(
    cert16Tc017UnlockOccupiedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc018UnlockFailureJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc019GetConfigAllJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc019GetConfigKeyJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc021ChangeConfigJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(cert16Tc024LockFailureJson as unknown as ScenarioDefinition),
  templateFromJson(
    cert16Tc026RemoteStartRejectedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc028RemoteStopRejectedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc031UnlockUnknownJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(cert16Tc061ClearCacheJson as unknown as ScenarioDefinition),
  templateFromJson(
    cert16Tc064DataTransferJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(cert16ReservationBasicJson as unknown as ScenarioDefinition),

  // OCPP 1.6 LocalList certification scenarios (issue #110, PR 3) —
  // grouped together so they surface as a block in the template picker.
  templateFromJson(
    cert16Tc042_1GetLocalListVersionNotSupportedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc042_2GetLocalListVersionEmptyJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc043_1SendLocalListNotSupportedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc043_3SendLocalListFailedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc043_4SendLocalListFullJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc043_5SendLocalListDifferentialJson as unknown as ScenarioDefinition,
  ),

  // OCPP 1.6 Reservation certification scenarios (issue #110, PR 3) —
  // grouped together so they surface as a block in the template picker.
  templateFromJson(
    cert16Tc048_1ReserveNowFaultedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc048_2ReserveNowOccupiedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc048_3ReserveNowUnavailableJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc048_4ReserveNowRejectedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc051CancelReservationJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc052CancelReservationRejectedJson as unknown as ScenarioDefinition,
  ),

  // OCPP 1.6 RemoteTrigger certification scenarios (issue #110, PR 4) —
  // grouped together so they surface as a block in the template picker.
  templateFromJson(
    cert16Tc054TriggerMessageJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc055TriggerMessageRejectedJson as unknown as ScenarioDefinition,
  ),

  // OCPP 1.6 SmartCharging certification scenarios (issue #110, PR 4) —
  // grouped together so they surface as a block in the template picker.
  templateFromJson(
    cert16Tc056CentralSmartChargingTxDefaultJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc057CentralSmartChargingTxProfileJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc059RemoteStartWithProfileJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc066GetCompositeScheduleJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc067ClearChargingProfileJson as unknown as ScenarioDefinition,
  ),

  // OCPP 1.6 Firmware certification scenarios (issue #110, PR 5) —
  // grouped together so they surface as a block in the template picker.
  templateFromJson(
    cert16Tc044_1FirmwareUpdateJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc044_2FirmwareDownloadFailedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc044_3FirmwareInstallFailedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc045_1GetDiagnosticsJson as unknown as ScenarioDefinition,
  ),

  // OCPP 1.6 Authorize outcome certification scenarios (issue #181) —
  // grouped together so they surface as a block in the template picker.
  templateFromJson(
    cert16Tc023_1AuthorizeInvalidJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc023_2AuthorizeExpiredJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16Tc023_3AuthorizeBlockedJson as unknown as ScenarioDefinition,
  ),

  // OCPP 1.6 Certificate quirks scenarios (issue #247 Phase 3) —
  // emulate certification-tool behaviors.
  templateFromJson(
    cert16OcttStrictnessProbeJson as unknown as ScenarioDefinition,
  ),

  // Operational failure / recovery scenarios (issue #444).
  templateFromJson(
    resilienceCommunicationLossRecoveryJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    resilienceConnectorFaultRecoveryJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    resilienceEvDisconnectRecoveryJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    resilienceTemporaryUnavailableRecoveryJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    resilienceAuthorizationRejectedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    resiliencePowerLossRecoveryJson as unknown as ScenarioDefinition,
  ),

  // Data-flow showcase templates (schema 1.7).
  templateFromJson(
    dataflowAuthorizeBranch16Json as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    dataflowAuthorizeBranch201Json as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    dataflowRemoteStartReauthorize16Json as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    dataflowRemoteStartReauthorize201Json as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    dataflowCallErrorHandlingJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(dataflowChargeToSocJson as unknown as ScenarioDefinition),

  // OCPP 2.0.1 / 2.1 variants.
  templateFromJson(
    cert201AuthorizeBlockedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201AuthorizeExpiredJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201AuthorizeInvalidJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201CancelReservationJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201CancelReservationRejectedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201SendLocalListFullEntriesJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201SendLocalListDifferentialUpdateJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201SendLocalListDifferentialRemoveJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201SendLocalListFullEmptyJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201ReservationExpiredJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201ReservationRemovedFaultedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(cert201ChargingIdFirstJson as unknown as ScenarioDefinition),
  templateFromJson(
    cert201ChargingPluginFirstJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(cert201ClearCacheJson as unknown as ScenarioDefinition),
  templateFromJson(
    cert201GetVariablesSingleJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201GetVariablesMultipleJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201SetVariablesSingleJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201SetVariablesMultipleJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201ClearAuthorizationCacheRejectedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201GetLocalListVersionListedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201GetLocalListVersionEmptyJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201TriggerNotImplementedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(cert201ColdBootJson as unknown as ScenarioDefinition),
  templateFromJson(cert201DataTransferJson as unknown as ScenarioDefinition),
  templateFromJson(
    cert201EvSideDisconnectJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(cert201RemoteStartJson as unknown as ScenarioDefinition),
  templateFromJson(
    cert201RemoteStartRejectedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201SetChargingProfileAllEvseJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201SetChargingProfileRecurringJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201SetChargingProfileTxRunningJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201SetChargingProfileMultipleJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201SetChargingProfileNotSupportedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(cert201RemoteStartStopJson as unknown as ScenarioDefinition),
  templateFromJson(cert201RemoteStopJson as unknown as ScenarioDefinition),
  templateFromJson(
    cert201RemoteStopRejectedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201SetChargingProfileTxDefaultJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201ClearChargingProfileByIdJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201GetCompositeScheduleEvseJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201UpdateFirmwareInstalledJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201ReserveNowFaultedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201SetChargingProfileTxNoTransactionJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201SetChargingProfileStationMaxJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201SetChargingProfileReplaceJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201ClearChargingProfileByCriteriaJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201ClearChargingProfileUnknownJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201UpdateFirmwareAcceptedCanceledJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201ReserveNowOccupiedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201UpdateFirmwareInstallScheduledJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201UpdateFirmwareDownloadScheduledJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201UpdateFirmwareInvalidCertificateJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201UpdateFirmwareInvalidSignatureJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201UpdateFirmwareDownloadFailedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201UpdateFirmwareInstallVerificationFailedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201UpdateFirmwareInstallationFailedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201GetCompositeScheduleStationJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201ReserveNowRejectedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201ReserveNowUnavailableJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(cert201ResetImmediateJson as unknown as ScenarioDefinition),
  templateFromJson(cert201ResetOnidleJson as unknown as ScenarioDefinition),
  templateFromJson(cert201TriggerMessageJson as unknown as ScenarioDefinition),
  templateFromJson(
    cert201TriggerMessageRejectedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201UnlockOngoingTransactionJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201TriggerMeterValuesEvseJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201TriggerMeterValuesAllJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201TriggerTransactionEventEvseJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201TriggerTransactionEventAllJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201TriggerLogStatusJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201TriggerFirmwareStatusJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201TriggerHeartbeatJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201ResetNoTransactionOnidleJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(essentialCpBehavior201Json as unknown as ScenarioDefinition),
  templateFromJson(fullChargingCycle201Json as unknown as ScenarioDefinition),
  templateFromJson(
    remoteStartAutoMeter201Json as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    resilienceAuthorizationRejected201Json as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    resilienceConnectorFaultRecovery201Json as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    resilienceEvDisconnectRecovery201Json as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    resilienceTemporaryUnavailableRecovery201Json as unknown as ScenarioDefinition,
  ),

  // Station-initiated CSMS checks (#1213): judged on the CSMS's answers.
  templateFromJson(
    cert201LockFailureEventJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201AlertEventHardwiredMonitorJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201AlertEventWriteOnlyJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201AlertEventClearedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201ExternalLimitSetJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201ExternalLimitClearedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201ExternalLimitClearedTransactionJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(cert201CustomDataJson as unknown as ScenarioDefinition),
  templateFromJson(
    cert201TransactionStartEvDetectedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201TransactionStopEvConnectTimeoutJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201TransactionStopEvDepartedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201TransactionStopEnergyTransferEndedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201TransactionStopSuspendedEvJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201TransactionStopLocalAuthorizedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201TransactionStartEvNotReadyJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201TransactionSeqnoRestartJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201TransactionEvSideDisconnectSuspendJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201ClockAlignedValuesTransactionJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201ClockAlignedValuesEndedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201ClockAlignedValuesSignedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201TransactionBeginMeterValueJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201TransactionBeginEvseUnknownJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201SampledValuesUpdatedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201SampledValuesEndedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201SampledValuesSignedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16DiagnosticsStatusNotificationJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16FirmwareStatusNotificationJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert16TransactionDeliveredLateJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(cert16TimeNotationJson as unknown as ScenarioDefinition),
  templateFromJson(
    cert201TransactionStartPowerPathClosedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201TransactionStartEnergyTransferJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201TransactionStartDataSignedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201TransactionStopEvSideDeauthorizedJson as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    cert201TransactionStopEvDisconnectedStationSideJson as unknown as ScenarioDefinition,
  ),

  // RPC robustness (#1169): opt-in, `--tag rpc`.
  templateFromJson(rpcUnknownAction16Json as unknown as ScenarioDefinition),
  templateFromJson(rpcUnknownAction201Json as unknown as ScenarioDefinition),
  templateFromJson(rpcMalformedFrame16Json as unknown as ScenarioDefinition),
  templateFromJson(rpcMalformedFrame201Json as unknown as ScenarioDefinition),
  templateFromJson(rpcInvalidPayload16Json as unknown as ScenarioDefinition),
  templateFromJson(rpcInvalidPayload201Json as unknown as ScenarioDefinition),
  templateFromJson(
    rpcReconnectAfterReboot16Json as unknown as ScenarioDefinition,
  ),
  templateFromJson(
    rpcReconnectAfterReboot201Json as unknown as ScenarioDefinition,
  ),
];

export function getTemplateById(
  templateId: string,
): ScenarioTemplate | undefined {
  return scenarioTemplates.find((t) => t.id === templateId);
}
