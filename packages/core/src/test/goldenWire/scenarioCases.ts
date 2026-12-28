// Golden cases for the built-in scenario templates: each template is run by a
// real ScenarioExecutor on a real ChargePoint, and the "CSMS operator" the
// template's README describes is played by the fake CSMS.
import { ScenarioExecutor } from "../../cp/application/scenario/ScenarioExecutor";
import { createScenarioExecutorCallbacks } from "../../cp/application/scenario/ScenarioRuntime";
import {
  ScenarioNodeType,
  type ScenarioDefinition,
  type ScenarioEvents,
} from "../../cp/application/scenario/ScenarioTypes";
import { EventEmitter } from "../../cp/shared/EventEmitter";
import { OCPPStatus } from "../../cp/domain/types/OcppTypes";
import { scenarioTemplates } from "../../utils/scenarioTemplates";
import type { GoldenCase } from "./cases";
import { payloadSourceOf, respondersOf } from "./expectationDriver";
import type { Rig } from "./rig";

const PAST = "2020-01-01T00:00:00.000Z";
const FUTURE = "2099-01-01T00:00:00.000Z";

/** How long after a wait node starts the fake CSMS sends the call it waits
 *  for. It keeps the call clear of the 5 s meter ticks the templates run, so
 *  that "call before tick" does not hinge on a few milliseconds. */
const OPERATOR_DELAY_MS = 700;

interface NodeLike {
  readonly id: string;
  readonly type: string;
  readonly data: Record<string, unknown>;
}

/**
 * Built-in templates that cannot run to completion unattended, with the
 * reason. They are recorded for a fixed window (see {@link WINDOWED_MS}) and
 * then stopped, so the frames up to that point are still pinned.
 */
export const NOT_UNATTENDED: Readonly<Record<string, string>> = {
  "status-triggered-actions":
    "loops forever (a heartbeat every 10 s) until it is stopped",
  "essential-cp-behavior-201":
    "its Auto MeterValue node (stopMode evSettings) runs until the EV's target SoC, about 75 s, and the RequestStop wait comes after it",
  "full-charging-cycle-201":
    "its Auto MeterValue node runs until 25000 Wh or 300 s, about five minutes",
  "full-charging-cycle":
    "its Auto MeterValue node runs until 25000 Wh or 300 s, about five minutes",
  "essential-cp-behavior":
    "its Auto MeterValue node (stopMode evSettings) runs until the EV's target SoC, about 75 s, and the RemoteStop wait comes after it",
  "smart-charging":
    "its Auto MeterValue node runs until 30000 Wh (300 s) unless the transaction is stopped",
  "multi-status-monitor":
    "its Charging branch ends in an Auto MeterValue node that runs until 20000 Wh (200 s)",
};

/** How long each of those is run before it is stopped. The windows end well
 *  clear of the 5 s and 10 s meter ticks. */
const WINDOWED_MS: Readonly<Record<string, number>> = {
  "status-triggered-actions": 1500,
  "full-charging-cycle": 7500,
  "essential-cp-behavior": 6000,
  "essential-cp-behavior-201": 6000,
  "full-charging-cycle-201": 7500,
  "smart-charging": 3500,
  "multi-status-monitor": 3000,
};

type Operator = (rig: Rig, node: NodeLike) => Promise<void> | void;

/** Payload the fake CSMS sends for a csmsCallTrigger, by template then action. */
function callPayload(
  rig: Rig,
  templateId: string,
  action: string,
  nth: number,
): unknown {
  const specific: Record<string, unknown> = {
    "cert16-tc013-hard-reset:Reset": { type: "Hard" },
    "cert16-tc014-soft-reset:Reset": { type: "Soft" },
    "cert16-tc019-get-configuration-key:GetConfiguration": {
      key: ["HeartbeatInterval"],
    },
    "cert16-tc031-unlock-unknown-connector:UnlockConnector": {
      connectorId: 99,
    },
    "cert16-tc043-3-send-local-list-failed:SendLocalList": {
      listVersion: 1,
      updateType: "Full",
      localAuthorizationList: [],
    },
    "cert16-tc043-5-send-local-list-differential:SendLocalList#1": {
      listVersion: 2,
      updateType: "Differential",
      localAuthorizationList: [
        { idTag: "LOCAL-2", idTagInfo: { status: "Accepted" } },
      ],
    },
    "resilience-temporary-unavailable-recovery:ChangeAvailability#0": {
      connectorId: 1,
      type: "Inoperative",
    },
    "resilience-temporary-unavailable-recovery:ChangeAvailability#1": {
      connectorId: 1,
      type: "Operative",
    },
    "cert16-tc052-cancel-reservation-rejected:CancelReservation": {
      reservationId: 4242,
    },
    "cert16-tc055-trigger-message-rejected:TriggerMessage": {
      requestedMessage: "Heartbeat",
    },
    // The template starts with its hardcoded CERT-RES01, so that is the tag
    // the CSMS reserves for (a start by another tag is refused, 1.6 §5.13).
    "cert16-reservation-basic:ReserveNow": {
      connectorId: 1,
      expiryDate: FUTURE,
      idTag: "CERT-RES01",
      reservationId: 1,
    },
    "cert16-tc056-central-smart-charging-txdefault:SetChargingProfile": {
      connectorId: 1,
      csChargingProfiles: {
        chargingProfileId: 56,
        stackLevel: 0,
        chargingProfilePurpose: "TxDefaultProfile",
        chargingProfileKind: "Absolute",
        chargingSchedule: {
          chargingRateUnit: "W",
          chargingSchedulePeriod: [{ startPeriod: 0, limit: 7000 }],
        },
      },
    },
    "cert16-tc057-central-smart-charging-txprofile:SetChargingProfile": {
      connectorId: 1,
      csChargingProfiles: {
        chargingProfileId: 57,
        transactionId: 1,
        stackLevel: 1,
        chargingProfilePurpose: "TxProfile",
        chargingProfileKind: "Absolute",
        chargingSchedule: {
          chargingRateUnit: "W",
          chargingSchedulePeriod: [{ startPeriod: 0, limit: 5000 }],
        },
      },
    },
  };
  const generic: Record<string, unknown> = {
    Reset: { type: "Soft" },
    GetConfiguration: {},
    ChangeConfiguration: { key: "MeterValueSampleInterval", value: "30" },
    RemoteStartTransaction: { idTag: "CSMS-RS", connectorId: 1 },
    RequestStartTransaction: {
      idToken: { idToken: "CSMS-RS", type: "ISO14443" },
      remoteStartId: 1,
      evseId: 1,
    },
    RemoteStopTransaction: { transactionId: rig.transactionId(1) },
    GetLocalListVersion: {},
    SendLocalList: {
      listVersion: 1,
      updateType: "Full",
      localAuthorizationList: [
        { idTag: "LOCAL-1", idTagInfo: { status: "Accepted" } },
      ],
    },
    UpdateFirmware: {
      location: "https://fw.example.test/fw.bin",
      retrieveDate: PAST,
    },
    GetDiagnostics: { location: rig.uploadUrl() },
    ReserveNow: {
      connectorId: 1,
      expiryDate: FUTURE,
      idTag: "RES-1",
      reservationId: 1,
    },
    CancelReservation: { reservationId: 1 },
    TriggerMessage: { requestedMessage: "StatusNotification", connectorId: 1 },
    UnlockConnector: { connectorId: 1 },
    SetChargingProfile: {
      connectorId: 1,
      csChargingProfiles: {
        chargingProfileId: 1,
        stackLevel: 0,
        chargingProfilePurpose: "TxDefaultProfile",
        chargingProfileKind: "Absolute",
        chargingSchedule: {
          chargingRateUnit: "W",
          chargingSchedulePeriod: [{ startPeriod: 0, limit: 7000 }],
        },
      },
    },
    GetCompositeSchedule: { connectorId: 1, duration: 600 },
    ClearChargingProfile: { id: 1 },
    ClearCache: {},
    DataTransfer: { vendorId: "com.example" },
  };
  const key = `${templateId}:${action}`;
  if (`${key}#${nth}` in specific) return specific[`${key}#${nth}`];
  if (key in specific) return specific[key];
  if (action in generic) return generic[action];
  throw new Error(
    `golden scenarios: no payload for ${action} in ${templateId}`,
  );
}

function operatorFor(templateId: string, payloadFor?: PayloadSource): Operator {
  const nth = new Map<string, number>();
  const payload = (rig: Rig, action: string, n: number): unknown =>
    payloadFor
      ? payloadFor(rig, action, n)
      : callPayload(rig, templateId, action, n);
  // A template that waits for the UnlockConnector call in a csmsCallTrigger
  // (#1166) is called by that node; its unlockOutcome node only arms the answer.
  const unlockTriggered = scenarioTemplates
    .find((t) => t.id === templateId)
    ?.createScenario("CP", 1)
    .nodes.some(
      (n) =>
        n.type === "csmsCallTrigger" &&
        (n.data as { action?: unknown }).action === "UnlockConnector",
    );
  return async (rig, node) => {
    const send = async (action: string, body: unknown) => {
      await new Promise((r) => setTimeout(r, OPERATOR_DELAY_MS));
      await rig.csms.call(action, body);
    };
    // The nth call of an action, counting every trigger kind that sends it.
    const next = (action: string): number => {
      const n = nth.get(action) ?? 0;
      nth.set(action, n + 1);
      return n;
    };
    switch (node.type) {
      case "csmsCallTrigger": {
        const action = String(node.data.action);
        await send(action, payload(rig, action, next(action)));
        return;
      }
      case "remoteStartTrigger": {
        const action = rig.is16
          ? "RemoteStartTransaction"
          : "RequestStartTransaction";
        await send(action, payload(rig, action, next(action)));
        return;
      }
      case "remoteStopTrigger": {
        const action = rig.is16
          ? "RemoteStopTransaction"
          : "RequestStopTransaction";
        await send(action, payload(rig, action, next(action)));
        return;
      }
      case "reservationTrigger":
        await send(
          "ReserveNow",
          payload(rig, "ReserveNow", next("ReserveNow")),
        );
        return;
      case "unlockOutcome":
        if (unlockTriggered) return;
        await send(
          "UnlockConnector",
          payload(rig, "UnlockConnector", next("UnlockConnector")),
        );
        return;
      default:
        return;
    }
  };
}

/** Per-template extra CSMS-side or EV-side steps run once the run started. */
export const SIDE_STEPS: Readonly<Record<string, (rig: Rig) => Promise<void>>> =
  {
    // #444: the operator cuts the connection once the run is waiting for it.
    "resilience-communication-loss-recovery": async (rig) => {
      await new Promise((r) => setTimeout(r, 600));
      rig.csms.dropConnection();
    },
    // Station options: the operator cuts the connection once the run waits for it.
    "station-option-boot-every-reconnect-201": async (rig) => {
      await new Promise((r) => setTimeout(r, 600));
      rig.csms.dropConnection();
    },
    // ... and a second time once the run has switched the option.
    "station-option-switch-mid-run-201": async (rig) => {
      await new Promise((r) => setTimeout(r, 600));
      rig.csms.dropConnection();
      // Without the option in force (the run negative) the wait ends at the
      // deadline and the drop comes anyway: the template judges what follows.
      const deadline = Date.now() + 8_000;
      while (
        rig.cp.stationOptions.view().options.boot.onReconnect !== "always" &&
        Date.now() < deadline
      ) {
        await new Promise((r) => setTimeout(r, 20));
      }
      await new Promise((r) => setTimeout(r, 600));
      rig.csms.dropConnection();
    },
    // #455: the power goes once a transaction runs, and comes back 300 ms later.
    "resilience-power-loss-recovery": async (rig) => {
      const deadline = Date.now() + 20_000;
      while (!rig.cp.getConnector(1)?.hasRunningTransaction) {
        if (Date.now() > deadline)
          throw new Error("no transaction to interrupt");
        await new Promise((r) => setTimeout(r, 20));
      }
      await new Promise((r) => setTimeout(r, 300));
      rig.cp.powerLoss();
      await new Promise((r) => setTimeout(r, 300));
      rig.cp.restorePower({ transactions: "end" });
    },
    // These three wait for the connector to reach a status; the EV side
    // (plug-in, a local start, a fault) is what the operator does by hand.
    "multi-status-monitor": async (rig) => {
      await new Promise((r) => setTimeout(r, 400));
      rig.plugIn();
      await new Promise((r) => setTimeout(r, 400));
      await rig.cp.startTransaction("MSM-1", 1);
      await new Promise((r) => setTimeout(r, 400));
      rig.cp.updateConnectorStatus(1, OCPPStatus.Faulted);
      await new Promise((r) => setTimeout(r, 400));
    },
    "smart-charging": async (rig) => {
      await new Promise((r) => setTimeout(r, 400));
      rig.plugIn();
      await new Promise((r) => setTimeout(r, 400));
      await rig.cp.startTransaction("SC-1", 1);
      await new Promise((r) => setTimeout(r, 700));
      rig.cp.stopTransaction(1);
    },
  };

/** Where the operator takes the body of a CSMS call from (default: the table above). */
export type PayloadSource = (rig: Rig, action: string, nth: number) => unknown;

export interface RunTemplateOptions {
  /** Payload of each CSMS call, by action and occurrence. */
  readonly payloadFor?: PayloadSource;
  /**
   * How long to run before stopping the scenario. Default: the window of
   * {@link WINDOWED_MS} for a template in it, else until it ends. `null`
   * runs to the end whatever the template.
   */
  readonly windowMs?: number | null;
  /** Change the instantiated definition before it runs (shorter waits). */
  readonly edit?: (def: ScenarioDefinition) => void;
  /** Receives the id of every node the executor runs, in order, repeats included. */
  readonly visited?: string[];
}

export async function runTemplate(
  rig: Rig,
  templateId: string,
  opts: RunTemplateOptions = {},
): Promise<void> {
  const template = scenarioTemplates.find((t) => t.id === templateId);
  if (!template) throw new Error(`unknown template ${templateId}`);
  const cp = rig.cp;
  const connector = cp.getConnector(1);
  if (!connector) throw new Error("connector 1 missing");
  const def: ScenarioDefinition = template.createScenario(cp.id, 1);
  opts.edit?.(def);
  const callbacks = createScenarioExecutorCallbacks({
    chargePoint: cp,
    connector,
  });
  const originalStart = callbacks.onStartTransaction;
  callbacks.onStartTransaction = async (...args) => {
    const outcome = await originalStart?.(...args);
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const tx = connector.transaction;
      if (
        (tx?.id ?? 0) > 0 ||
        (typeof tx?.cpTransactionId === "string" &&
          tx.cpTransactionId.length > 0)
      )
        break;
      await new Promise((r) => setTimeout(r, 10));
    }
    return outcome as never;
  };
  const events = new EventEmitter<ScenarioEvents>();
  let finished: (error?: unknown) => void = () => undefined;
  const done = new Promise<void>((resolve, reject) => {
    finished = (error) => (error ? reject(error) : resolve());
  });
  events.on("execution.completed", () => finished());
  events.on("execution.error", (info) =>
    finished(new Error(String(JSON.stringify(info)))),
  );
  const operator = operatorFor(templateId, opts.payloadFor);
  let chain: Promise<void> = Promise.resolve();
  const seen = new Set<string>();
  events.on("node.execute", (data) => {
    const { nodeId } = data as { nodeId?: string };
    if (nodeId) opts.visited?.push(nodeId);
    const node = (def.nodes as unknown as NodeLike[]).find(
      (n) => n.id === nodeId,
    );
    if (!node || seen.has(node.id)) return;
    seen.add(node.id);
    chain = chain.then(() => operator(rig, node));
  });
  const executor = new ScenarioExecutor(def, callbacks, events);
  const side = SIDE_STEPS[templateId]?.(rig);
  const running = executor.start();
  const windowMs =
    opts.windowMs === undefined ? WINDOWED_MS[templateId] : opts.windowMs;
  try {
    if (windowMs !== undefined && windowMs !== null) {
      await new Promise((r) => setTimeout(r, windowMs));
    } else {
      await Promise.race([
        done,
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error(`scenario ${templateId} did not finish`)),
            80_000,
          ),
        ),
      ]);
    }
    await side;
    await chain;
  } finally {
    executor.stop();
    await running.catch(() => undefined);
  }
  await rig.csms.settle(400);
}

/**
 * The built-in template ids the base commit shipped. The golden test fails if
 * the set of templates differs, so removing or adding one is a deliberate edit
 * here (and a fixture), never a silent change of what "every template" covers.
 */
export const PINNED_TEMPLATE_IDS: readonly string[] = [
  "resilience-communication-loss-recovery",
  "resilience-connector-fault-recovery",
  "resilience-ev-disconnect-recovery",
  "resilience-temporary-unavailable-recovery",
  "resilience-authorization-rejected",
  "resilience-power-loss-recovery",
  "cert16-octt-strictness-probe",
  "cert16-meter-values",
  "cert16-reservation-basic",
  "cert16-tc001-cold-boot",
  "cert16-tc003-charging-plugin-first",
  "cert16-tc004-charging-id-first",
  "cert16-tc005-ev-side-disconnect",
  "cert16-tc010-remote-start",
  "cert16-tc011-remote-start-stop",
  "cert16-tc012-remote-stop",
  "cert16-tc013-hard-reset",
  "cert16-tc014-soft-reset",
  "cert16-tc017-unlock-occupied",
  "cert16-tc018-unlock-failure",
  "cert16-tc019-get-configuration-all",
  "cert16-tc019-get-configuration-key",
  "cert16-tc021-change-configuration",
  "cert16-tc023-1-authorize-invalid",
  "cert16-tc023-2-authorize-expired",
  "cert16-tc023-3-authorize-blocked",
  "cert16-tc024-lock-failure",
  "cert16-tc026-remote-start-rejected",
  "cert16-tc028-remote-stop-rejected",
  "cert16-tc031-unlock-unknown-connector",
  "cert16-tc042-1-get-local-list-version-not-supported",
  "cert16-tc042-2-get-local-list-version-empty",
  "cert16-tc043-1-send-local-list-not-supported",
  "cert16-tc043-3-send-local-list-failed",
  "cert16-tc043-4-send-local-list-full",
  "cert16-tc043-5-send-local-list-differential",
  "cert16-tc044-1-firmware-update",
  "cert16-tc044-2-firmware-download-failed",
  "cert16-tc044-3-firmware-install-failed",
  "cert16-tc045-1-get-diagnostics",
  "cert16-tc048-1-reserve-now-faulted",
  "cert16-tc048-2-reserve-now-occupied",
  "cert16-tc048-3-reserve-now-unavailable",
  "cert16-tc048-4-reserve-now-rejected",
  "cert16-tc051-cancel-reservation",
  "cert16-tc052-cancel-reservation-rejected",
  "cert16-tc054-trigger-message",
  "cert16-tc055-trigger-message-rejected",
  "cert16-tc056-central-smart-charging-txdefault",
  "cert16-tc057-central-smart-charging-txprofile",
  "cert16-tc059-remote-start-with-profile",
  "cert16-tc061-clear-cache",
  "cert16-tc064-data-transfer",
  "cert16-tc066-get-composite-schedule",
  "cert16-tc067-clear-charging-profile",
  "essential-cp-behavior",
  "full-charging-cycle",
  "multi-status-monitor",
  "remote-start-auto-meter",
  "smart-charging",
  "status-triggered-actions",
  "cert201-authorize-blocked",
  "cert201-authorize-expired",
  "cert201-authorize-invalid",
  "cert201-cancel-reservation",
  "cert201-cancel-reservation-rejected",
  "cert201-send-local-list-full-entries",
  "cert201-send-local-list-differential-update",
  "cert201-send-local-list-differential-remove",
  "cert201-send-local-list-full-empty",
  "cert201-reservation-expired",
  "cert201-reservation-removed-faulted",
  "cert201-charging-id-first",
  "cert201-charging-plugin-first",
  "cert201-clear-cache",
  "cert201-get-variables-single",
  "cert201-get-variables-multiple",
  "cert201-set-variables-single",
  "cert201-set-variables-multiple",
  "cert201-clear-authorization-cache-rejected",
  "cert201-get-local-list-version-listed",
  "cert201-get-local-list-version-empty",
  "cert201-trigger-not-implemented",
  "cert201-cold-boot",
  "cert201-data-transfer",
  "cert201-ev-side-disconnect",
  "cert201-meter-values",
  "cert201-notify-event",
  "cert201-remote-start",
  "cert201-remote-start-rejected",
  "cert201-set-charging-profile-all-evse",
  "cert201-set-charging-profile-recurring",
  "cert201-set-charging-profile-tx-running",
  "cert201-set-charging-profile-multiple",
  "cert201-set-charging-profile-not-supported",
  "cert201-remote-start-stop",
  "cert201-remote-stop",
  "cert201-remote-stop-rejected",
  "cert201-set-charging-profile-tx-default",
  "cert201-clear-charging-profile-by-id",
  "cert201-get-composite-schedule-evse",
  "cert201-update-firmware-installed",
  "cert201-reserve-now-faulted",
  "cert201-set-charging-profile-station-max",
  "cert201-set-charging-profile-replace",
  "cert201-clear-charging-profile-by-criteria",
  "cert201-clear-charging-profile-unknown",
  "cert201-update-firmware-accepted-canceled",
  "cert201-reserve-now-occupied",
  "cert201-update-firmware-install-scheduled",
  "cert201-update-firmware-download-scheduled",
  "cert201-update-firmware-invalid-certificate",
  "cert201-update-firmware-invalid-signature",
  "cert201-update-firmware-download-failed",
  "cert201-update-firmware-install-verification-failed",
  "cert201-update-firmware-installation-failed",
  "cert201-get-composite-schedule-station",
  "cert201-reserve-now-rejected",
  "cert201-reserve-now-unavailable",
  "cert201-reset-immediate",
  "cert201-reset-onidle",
  "cert201-trigger-message",
  "cert201-trigger-message-rejected",
  "cert201-unlock-ongoing-transaction",
  "cert201-trigger-meter-values-evse",
  "cert201-trigger-meter-values-all",
  "cert201-trigger-transaction-event-evse",
  "cert201-trigger-transaction-event-all",
  "cert201-trigger-log-status",
  "cert201-trigger-firmware-status",
  "cert201-trigger-heartbeat",
  "cert201-reset-no-transaction-onidle",
  "essential-cp-behavior-201",
  "full-charging-cycle-201",
  "remote-start-auto-meter-201",
  "resilience-authorization-rejected-201",
  "resilience-connector-fault-recovery-201",
  "resilience-ev-disconnect-recovery-201",
  "resilience-temporary-unavailable-recovery-201",
  "rpc-unknown-action-16",
  "rpc-unknown-action-201",
  "rpc-malformed-frame-16",
  "rpc-malformed-frame-201",
  "rpc-invalid-payload-16",
  "rpc-invalid-payload-201",
  "rpc-reconnect-after-reboot-16",
  "rpc-reconnect-after-reboot-201",
  "tariff-running-cost-201",
  "tariff-final-cost-201",
  "station-option-boot-every-reconnect-201",
  "station-option-switch-mid-run-201",
  "station-option-reservation-lost-on-boot-201",
  "dataflow-authorize-branch-16",
  "dataflow-authorize-branch-201",
  "dataflow-call-error-handling",
  "dataflow-charge-to-soc",
  "dataflow-remote-start-reauthorize-16",
  "dataflow-remote-start-reauthorize-201",
  "remote-start-timeout-fallback",
  "parallel-heartbeat-session",
  "cert201-lock-failure-event",
  "cert201-alert-event-hardwired-monitor",
  "cert201-alert-event-write-only",
  "cert201-alert-event-cleared",
  "cert201-external-limit-set",
  "cert201-external-limit-cleared",
  "cert201-external-limit-cleared-transaction",
  "cert201-custom-data",
  "cert201-transaction-start-ev-detected",
  "cert201-transaction-stop-ev-connect-timeout",
  "cert201-transaction-stop-ev-departed",
  "cert201-transaction-stop-energy-transfer-ended",
  "cert201-transaction-stop-suspended-ev",
  "cert201-transaction-stop-local-authorized",
  "cert201-transaction-start-ev-not-ready",
  "cert201-transaction-seqno-restart",
  "cert201-transaction-ev-side-disconnect-suspend",
  "cert201-clock-aligned-values-transaction",
  "cert201-clock-aligned-values-ended",
  "cert201-clock-aligned-values-signed",
  "cert201-transaction-begin-meter-value",
  "cert201-transaction-begin-evse-unknown",
  "cert201-sampled-values-updated",
  "cert201-sampled-values-ended",
  "cert201-sampled-values-signed",
  "cert16-diagnostics-status-notification",
  "cert16-firmware-status-notification",
  "cert16-transaction-delivered-late",
  "cert16-time-notation",
  "cert201-transaction-start-power-path-closed",
  "cert201-transaction-start-energy-transfer",
  "cert201-transaction-start-data-signed",
  "cert201-transaction-stop-ev-side-deauthorized",
  "cert201-transaction-stop-ev-disconnected-station-side",
];

/**
 * #565, §3.7: a scenario that starts a transaction and stops it 0.3 s later,
 * while the StartTransaction.req waits out its 1 s retry interval after a
 * CALLERROR. The StopTransaction.req follows the resend and carries the id
 * its conf assigns.
 */
function stopDuringStartRetry(): ScenarioDefinition {
  const at = (y: number) => ({ x: 0, y });
  return {
    id: "golden-stop-during-start-retry",
    name: "golden-stop-during-start-retry",
    targetType: "connector",
    targetId: 1,
    nodes: [
      {
        id: "start",
        type: ScenarioNodeType.START,
        position: at(0),
        data: { label: "Start" },
      },
      {
        id: "tx-start",
        type: ScenarioNodeType.TRANSACTION,
        position: at(100),
        data: { label: "Transaction Start", action: "start", tagId: "SC-565" },
      },
      {
        id: "pause",
        type: ScenarioNodeType.DELAY,
        position: at(200),
        data: { label: "Delay", delaySeconds: 0.3 },
      },
      {
        id: "tx-stop",
        type: ScenarioNodeType.TRANSACTION,
        position: at(300),
        data: { label: "Transaction Stop", action: "stop" },
      },
      {
        id: "end",
        type: ScenarioNodeType.END,
        position: at(400),
        data: { label: "End" },
      },
    ],
    edges: [
      { id: "e1", source: "start", target: "tx-start" },
      { id: "e2", source: "tx-start", target: "pause" },
      { id: "e3", source: "pause", target: "tx-stop" },
      { id: "e4", source: "tx-stop", target: "end" },
    ],
    createdAt: "2026-11-08T00:00:00.000Z",
    updatedAt: "2026-11-08T00:00:00.000Z",
    defaultExecutionMode: "oneshot",
    enabled: true,
    trigger: { type: "manual" },
  };
}

async function runStopDuringStartRetry(rig: Rig): Promise<void> {
  rig.cp.configuration.applyChange("TransactionMessageAttempts", "3");
  rig.cp.configuration.applyChange("TransactionMessageRetryInterval", "1");
  rig.csms.responders.StartTransaction = (_p, c) =>
    c.nth < 2
      ? { error: { code: "InternalError", description: "x" } }
      : { transactionId: 7, idTagInfo: { status: "Accepted" } };
  rig.plugIn();
  await rig.csms.settle();
  const connector = rig.cp.getConnector(1)!;
  const events = new EventEmitter<ScenarioEvents>();
  let finished: (error?: unknown) => void = () => undefined;
  const done = new Promise<void>((resolve, reject) => {
    finished = (error) => (error ? reject(error) : resolve());
  });
  events.on("execution.completed", () => finished());
  events.on("execution.error", (info) =>
    finished(new Error(String(JSON.stringify(info)))),
  );
  const callbacks = createScenarioExecutorCallbacks({
    chargePoint: rig.cp,
    connector,
  });
  const executor = new ScenarioExecutor(
    stopDuringStartRetry(),
    callbacks,
    events,
  );
  const running = executor.start();
  try {
    await done;
    await new Promise((r) => setTimeout(r, 2500));
  } finally {
    executor.stop();
    await running.catch(() => undefined);
  }
  await rig.csms.settle(400);
}

export const scenarioCases: GoldenCase[] = [
  ...scenarioTemplates.map((t): GoldenCase => {
    // The 2.x templates (the `-201` data-flow pair and the variants of #1105)
    // carry 2.0.1 payloads.
    const is2x = !t.ocppVersions.includes("1.6");
    if (!is2x) {
      return {
        name: `16-scenario-${t.id}`,
        version: "1.6",
        run: (rig) => runTemplate(rig, t.id),
      };
    }
    // The data-flow pair keeps the operator table; the variants are driven
    // by their own declared `csmsExpectations`.
    if (t.id.startsWith("dataflow-")) {
      return {
        name: `201-scenario-${t.id}`,
        version: "2.0.1",
        run: (rig) => runTemplate(rig, t.id),
      };
    }
    const def = t.createScenario("CP-GOLDEN", 1);
    return {
      name: `201-scenario-${t.id}`,
      version: "2.0.1",
      options: { responders: respondersOf(t.csmsExpectations ?? {}) },
      run: (rig) =>
        runTemplate(rig, t.id, { payloadFor: payloadSourceOf(def) }),
    };
  }),
  {
    name: "16-scenario-stop-during-start-retry",
    version: "1.6",
    run: runStopDuringStartRetry,
  },
  // #921: with AuthorizeRemoteTxRequests on, a remote start a scenario owns
  // still sends Authorize.req, after RemoteStartTransaction.conf (the order
  // the OCA TC_010 / TC_011_1 / TC_059 cases check); the scenario starts.
  {
    name: "16-scenario-cert16-tc010-remote-start-authorize",
    version: "1.6",
    run: (rig) => {
      rig.cp.configuration.applyChange("AuthorizeRemoteTxRequests", "true");
      return runTemplate(rig, "cert16-tc010-remote-start");
    },
  },
];
