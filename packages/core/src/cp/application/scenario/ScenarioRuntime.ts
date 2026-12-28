import { LedgerRegistry } from "./stationSettingLedger";
import type { JsonObject } from "@ocpp-cp-simulator/contracts/behavior";
import { cancellablePromise } from "./cancellable";
import type { ChargePoint } from "../../domain/charge-point/ChargePoint";
import type { Connector } from "../../domain/connector/Connector";
import type { ConfigurationValue } from "../../domain/charge-point/Configuration";
import { isWriteOnlyConfigurationKey } from "../../domain/charge-point/configurationRedaction";
import { OCPPStatus, ReservationStatus } from "../../domain/types/OcppTypes";
import {
  releaseReserved,
  reserveNowRefusal,
} from "../../domain/reservation/reservationModel";
import { LogType, type LogEntry } from "../../shared/Logger";
import { parseFrameMessage } from "../verification/ocpp";
import type {
  ScenarioExecutionContext,
  ScenarioExecutorCallbacks,
  ScenarioWaitIntervention,
} from "./ScenarioTypes";
import type { RuleOwner } from "../behavior/BehaviorRegistry";
import { clockOf, type TimerHandle } from "../../shared/clock";
import { rngOf } from "../../shared/rng";
import { whenWireQuiet } from "../verification/wireQuiet";
import { waitForRemoteStart, waitForRemoteStop } from "./remoteTriggerWaits";
import { waitForCsmsCall, waitForCsmsCallReplacing } from "./csmsCallWaits";
import { applyExternalLimitNode } from "./externalLimitNode";
import { stationOptionFromText } from "@ocpp-cp-simulator/contracts/stationOptions";
import { StationOptionError } from "../../domain/charge-point/StationOptionsControl";
import type { ScenarioHooks } from "./ScenarioHooks";
import { runModemCommand } from "../../domain/modem/modemCommands";
import {
  waitForStatus,
  waitForConnection,
  waitForReservation,
  waitForMeterValue,
} from "./stateWaits";

export interface ScenarioRuntimeHooks {
  onStateChange?: (context: ScenarioExecutionContext) => void;
  onNodeExecute?: (nodeId: string) => void;
  onNodeProgress?: (nodeId: string, remaining: number, total: number) => void;
  onError?: (error: Error) => void;
  /** #240: an operator extended, retried or continued a parked wait. */
  onWaitIntervention?: (intervention: ScenarioWaitIntervention) => void;
  /**
   * Fired the moment this run has *actually* applied its EV settings to the
   * connector — after `applyEvSettingsOverride` returns, never before, and
   * never at all if it throws (#314).
   *
   * A run's owner of the connector's EV settings override is written here and
   * nowhere else, because this is the only point at which a claim exists. A
   * definition that merely *declares* `evSettings` has claimed nothing: it may
   * be installed under an id whose run never starts. See
   * `shouldReleaseEvSettingsOverride` in the CLI service, which is the only
   * consumer today.
   */
  onEvSettingsApplied?: () => void;
  log?: (message: string, level?: "debug" | "info" | "warn" | "error") => void;
}

interface ScenarioRuntimeParams {
  chargePoint: ChargePoint;
  connector: Connector;
  hooks?: ScenarioRuntimeHooks;
  /**
   * #1166: the runner for the `hook` of a `csmsCallTrigger`. Per run, supplied
   * by an embedder that may start processes (the CLI's suite driver); never
   * through RPC, JSON-Lines, MCP or the scenario file. Absent: hooks are hints
   * and the node only waits.
   */
  scenarioHooks?: ScenarioHooks;
  /** #1166: the run's profile, read through the `$from` root `profile`.
   *  Free-form JSON; the runtime reads a frozen copy. */
  profile?: Readonly<Record<string, unknown>>;
}

/** A deep copy of JSON data (no `structuredClone`: k6 has none). */
const cloneJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const deepFreeze = <T>(value: T): T => {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
};

/**
 * Scenario log lines are prefixed with the bound connector so a CP running the
 * same scenario on every connector stays readable. The executor's own prefix is
 * the scenario NAME, and a template instantiated per connector shares it, so a
 * disconnect used to emit N byte-identical "Scenario execution failed:
 * Disconnected while waiting for remote start" lines with nothing to say which
 * connector each came from.
 *
 * The prefix goes on before `hooks.log` too, so the CLI event stream and the
 * web console see the same disambiguated text as the CP log.
 */
const buildLogger = (
  chargePoint: ChargePoint,
  connector: Connector,
  hooks?: ScenarioRuntimeHooks,
): NonNullable<ScenarioExecutorCallbacks["log"]> => {
  return (rawMessage, level = "info") => {
    const message = `[connector ${connector.id}] ${rawMessage}`;
    switch (level) {
      case "debug":
        chargePoint.logger.debug(message, LogType.SCENARIO);
        break;
      case "info":
        chargePoint.logger.info(message, LogType.SCENARIO);
        break;
      case "warn":
        chargePoint.logger.warn(message, LogType.SCENARIO);
        break;
      case "error":
        chargePoint.logger.error(message, LogType.SCENARIO);
        break;
    }
    hooks?.log?.(message, level);
  };
};

/**
 * `chargePoint.sendOcppCall`, plus when the CALL went out on the wire and when
 * its answer came in, taken from the same `Sent:` / `Received:` log lines the
 * transcript reads, stamped with the station clock. Listens only while the
 * call is pending.
 */
async function sendOcppCallTimed(
  chargePoint: ChargePoint,
  request: Parameters<ChargePoint["sendOcppCall"]>[0],
): ReturnType<NonNullable<ScenarioExecutorCallbacks["onSendOcppCall"]>> {
  const clock = clockOf(chargePoint);
  const seen = new Map<string, { sentAt?: number; answeredAt?: number }>();
  const off = chargePoint.logger.on(
    `log.${LogType.WEBSOCKET}`,
    (entry: LogEntry) => {
      const frame = parseFrameMessage(entry.message, "");
      if (!frame) return;
      const times = seen.get(frame.uniqueId) ?? {};
      if (frame.kind === "call" && frame.direction === "sent") {
        times.sentAt ??= clock.now();
      } else if (frame.kind !== "call" && frame.direction === "received") {
        times.answeredAt ??= clock.now();
      }
      seen.set(frame.uniqueId, times);
    },
  );
  try {
    const outcome = await chargePoint.sendOcppCall(request);
    const times = seen.get(outcome.messageId);
    return times?.sentAt !== undefined && times.answeredAt !== undefined
      ? {
          ...outcome,
          wire: { sentAt: times.sentAt, answeredAt: times.answeredAt },
        }
      : outcome;
  } finally {
    off();
  }
}

/** A configuration value as ChangeConfiguration writes it (the
 *  GetConfiguration text). */
const configurationValueText = (entry: ConfigurationValue): string =>
  Array.isArray(entry.value) ? entry.value.join(",") : String(entry.value);

let wireOwnerSeq = 0;
const configLedgers = new LedgerRegistry<object, string>();
const unlockLedgers = new LedgerRegistry<object, Connector["unlockResponse"]>();

export const createScenarioExecutorCallbacks = (
  params: ScenarioRuntimeParams,
): ScenarioExecutorCallbacks => {
  const { chargePoint, connector, hooks, scenarioHooks } = params;
  // A private frozen copy: the profile is read-only for the run and for the
  // caller's object alike.
  const profile = params.profile
    ? deepFreeze(cloneJson(params.profile))
    : undefined;
  // Hooks a node let go on (its call had arrived): ended with the run.
  const openHooks = new Set<AbortController>();
  const log = buildLogger(chargePoint, connector, hooks);
  // Anchors the "did a CSMS call bypass this scenario before it could arm?"
  // check in waitForRemoteStart/waitForRemoteStop: only a bypass that
  // happened during THIS run is worth warning about, not a stale one from
  // an earlier, unrelated run on the same connector.
  const runStartedAt = clockOf(chargePoint).now();
  // Schema 1.5 (#566): the rules this run armed, released when it ends.
  const armedOwners = new Map<string, RuleOwner>();
  // SCN-13: station settings this run changed, put back when it ends so the
  // next run on the station does not inherit them: only while the value is
  // still the one the runs wrote (see StationSettingLedger).
  const run = {};
  // The wire rules this run armed, taken out when it ends (overlapping runs
  // each own theirs; frames the rules held go out when they are removed).
  let wireArmed = false;
  const wireOwner = `scenario:${(wireOwnerSeq += 1)}`;
  // The owner of the station options this run wrote (the scenario layer).
  const optionsOwner = wireOwner;
  let optionsWritten = false;
  const configKeys = new Set<string>();
  let unlockWritten = false;
  const restoreStationSettings = (): void => {
    if (unlockWritten) {
      const back = unlockLedgers
        .ledger(connector, "unlockResponse")
        .ended(run, connector.unlockResponse);
      if (back) connector.unlockResponse = back.value;
      unlockWritten = false;
    }
    for (const key of configKeys) {
      const entry = chargePoint.configuration.get(key);
      const back = configLedgers
        .ledger(chargePoint.configuration, key)
        .ended(run, entry ? configurationValueText(entry) : "");
      if (back) {
        chargePoint.configuration.applyChange(key, back.value, {
          operator: true,
          bypassGuard: true,
        });
      }
    }
    configKeys.clear();
  };

  const callbacks: ScenarioExecutorCallbacks & {
    onGetTransactionMeterStart: () => number | null;
  } = {
    onStatusChange: async (status, options) => {
      if (options) {
        chargePoint.updateConnectorStatus(connector.id, status, options);
      } else {
        chargePoint.updateConnectorStatus(connector.id, status);
      }
    },
    // #299: the executor has no connector of its own, so the connector it is
    // bound to is closed over here.
    onResolveIdTag: () => chargePoint.nextIdTag(connector.id),
    onStartTransaction: async (
      tagId,
      batteryCapacityKwh,
      initialSoc,
      options,
    ) => {
      // Issue #181: surface the domain outcome (denied vs started) instead
      // of discarding it — ScenarioExecutor.executeTransaction uses this to
      // log-and-continue on a denied local-authorize gate rather than
      // erroring the scenario.
      return chargePoint.startTransaction(
        tagId,
        connector.id,
        batteryCapacityKwh,
        initialSoc,
        options,
      );
    },
    onStopTransaction: async (reason, options) => {
      // The cast keeps stopTransaction's StopTransactionReason union
      // happy without dragging the enum import into the callbacks
      // declaration. ChargePoint.stopTransaction safely no-ops if there
      // is no active transaction, so we don't guard here either.
      chargePoint.stopTransaction(
        connector.id,
        reason as Parameters<typeof chargePoint.stopTransaction>[1],
        options,
      );
    },
    onHasTransaction: () => connector.transaction != null,
    onSetMeterValue: (value) => {
      chargePoint.setMeterValue(connector.id, value);
    },
    onGetMeterValue: () => connector.meterValue,
    onGetTransactionMeterStart: () => connector.transaction?.meterStart ?? null,
    onSendMeterValue: async () => {
      chargePoint.sendMeterValue(connector.id);
    },
    onStartAutoMeterValue: (config) => {
      const extendedConfig = config as typeof config & {
        sendMessage?: boolean;
      };
      connector.startManualMeterStrategy({
        kind: "increment",
        intervalSeconds: config.intervalSeconds,
        incrementValue: config.incrementValue,
        maxTimeSeconds: config.maxTimeSeconds,
        maxValue: config.maxValue,
        sendMeterValues: extendedConfig.sendMessage !== false,
      });
    },
    onStopAutoMeterValue: () => {
      connector.stopAutoMeterValue();
    },
    onSetEVSettings: (settings) => {
      // Merge — only specified fields land on the connector. Routes through
      // the override path (#105) so this scenario's evSettings win over any
      // later Default EV Settings propagation until the scenario
      // stops/completes (see ScenarioManager/CLIChargePointService scenario
      // stop paths, which clear the override). Still emits
      // `evSettingsChange`, which surfaces to subscribers and (in remote
      // mode) the browser via the `connector_ev_settings` event.
      connector.applyEvSettingsOverride(settings);
      // Only now — the claim is the write, not the declaration, and a throw
      // above means this run never took the override (#314).
      hooks?.onEvSettingsApplied?.();
    },
    onGetEVSettings: () => connector.evSettings,
    onSendNotification: async (messageType, payload) => {
      switch (messageType) {
        case "Heartbeat":
          chargePoint.sendHeartbeat();
          break;
        case "StatusNotification":
          if (!payload?.status) {
            throw new Error(
              "notification StatusNotification needs payload.status; nothing was sent",
            );
          }
          chargePoint.updateConnectorStatus(
            connector.id,
            payload.status as OCPPStatus,
          );
          break;
        default:
          // A step that sends nothing must not read as done.
          throw new Error(
            `notification: message type "${messageType}" is not supported (Heartbeat, StatusNotification); nothing was sent — use an ocppCall node`,
          );
      }
    },
    // #453: the node drives the connector's EV and cable model, the same
    // operations as the control plane. A plug-in moves an idle Available
    // connector to Preparing; a plug-out is an EV-side disconnect, which
    // StopTransactionOnEVSideDisconnect turns into a stop or a suspension
    // when a transaction runs (#488) and otherwise returns a Preparing or
    // Finishing connector to Available.
    onConnectorPlug: async (action) => {
      if (action === "plugin") {
        chargePoint.evPlugIn(connector.id);
      } else {
        chargePoint.evDisconnected(connector.id);
      }
    },
    onDelay: (seconds) => {
      // Cancellable, so a stopped or cancelled delay clears its timer.
      const clock = clockOf(chargePoint);
      let handle: TimerHandle | null = null;
      const promise = new Promise<void>((resolve) => {
        handle = clock.setTimeout(() => {
          handle = null;
          resolve();
        }, seconds * 1000);
      });
      return cancellablePromise({
        promise,
        cancel: () => {
          if (handle !== null) clock.clearTimeout(handle);
          handle = null;
        },
      });
    },
    onWaitForRemoteStart: () => {
      return cancellablePromise(
        waitForRemoteStart(chargePoint, connector, log, runStartedAt),
      );
    },
    onWaitForRemoteStop: () => {
      return cancellablePromise(
        waitForRemoteStop(chargePoint, connector, log, runStartedAt),
      );
    },
    onWaitForCsmsCall: (action, payload, replace, scope) => {
      if (replace) {
        return cancellablePromise(
          waitForCsmsCallReplacing(
            chargePoint,
            connector,
            action,
            payload,
            replace,
            armedOwners,
          ),
        );
      }
      return cancellablePromise(
        waitForCsmsCall(chargePoint, action, payload, scope),
      );
    },
    ...(scenarioHooks
      ? {
          onHookReady: (signal: AbortSignal) => {
            const limit = scenarioHooks.transactionIdWaitMs ?? 0;
            const pending = (): boolean =>
              connector.transaction?.startUnanswered === true &&
              connector.transaction.cpTransactionId === undefined;
            if (limit <= 0 || !pending()) return undefined;
            const clock = clockOf(chargePoint);
            const began = clock.now();
            return new Promise<number>((resolve, reject) => {
              const tick = (): void => {
                if (signal.aborted) {
                  reject(new Error("the wait was withdrawn"));
                } else if (!pending() || clock.now() - began >= limit) {
                  resolve(clock.now() - began);
                } else {
                  clock.setTimeout(tick, 20);
                }
              };
              tick();
            });
          },
          onRunHook: (
            name: string,
            signal: AbortSignal,
            nodeId: string,
            waitedMs: number,
          ) => {
            const own = new AbortController();
            const abort = () => own.abort();
            if (signal.aborted) own.abort();
            signal.addEventListener("abort", abort, { once: true });
            openHooks.add(own);
            const transaction = connector.transaction;
            const started = scenarioHooks.run(
              name,
              {
                cpId: chargePoint.id,
                connectorId: connector.id,
                evseId:
                  chargePoint.topology.evseOf(connector.id) ?? connector.id,
                idToken: transaction?.tagId ?? "",
                // The id the CSMS knows: the UUID a 2.x station sent, or the
                // number a 1.x StartTransaction.conf assigned (none before).
                transactionId: !transaction
                  ? ""
                  : (transaction.cpTransactionId ??
                    (transaction.startUnanswered
                      ? ""
                      : String(transaction.id))),
                nodeId,
                waitedMs,
              },
              own.signal,
            );
            return started.finally(() => {
              openHooks.delete(own);
              signal.removeEventListener("abort", abort);
            });
          },
        }
      : {}),
    ...(profile ? { onReadProfile: () => profile } : {}),
    onUseBehavior: (behaviorId, nodeId, options) => {
      const disable = options?.mode === "disable";
      const owner: RuleOwner = {
        kind: "scenario",
        scenarioId: `${disable ? "disable" : "use"}:${behaviorId}`,
        connectorId: connector.id,
        nodeId,
      };
      if (disable) {
        chargePoint.engine.disableBehavior(behaviorId, owner);
      } else {
        chargePoint.engine.activateBehavior(
          behaviorId,
          owner,
          options?.params as JsonObject | undefined,
        );
      }
      armedOwners.set(`${behaviorId}:${connector.id}:${nodeId}`, owner);
    },
    onStationOption: (data) => {
      const options = chargePoint.stationOptions;
      optionsWritten = true;
      if (data.action === "unset") {
        options.release(optionsOwner, [data.option]);
        return;
      }
      try {
        options.set(
          "scenario",
          stationOptionFromText(data.option, data.value ?? ""),
          optionsOwner,
        );
      } catch (error) {
        if (error instanceof StationOptionError) {
          throw new Error(`stationOption: ${error.message}`, { cause: error });
        }
        throw error;
      }
    },
    onRunEnded: () => {
      if (optionsWritten) chargePoint.stationOptions.release(optionsOwner);
      restoreStationSettings();
      if (wireArmed) chargePoint.wireRules.disarm(wireOwner);
      for (const hook of openHooks) hook.abort();
      openHooks.clear();
      if (armedOwners.size === 0) return;
      const mine = new Set(armedOwners.values());
      armedOwners.clear();
      const open = chargePoint.behaviors.release((owner) => mine.has(owner));
      chargePoint.engine.deactivateBehaviors((owner) => mine.has(owner));
      for (const exchange of open) {
        chargePoint.logger.warn(
          `${exchange.action}: the scenario ended before it answered this call; answering InternalError (use callResponse kind "none" to stay silent)`,
          LogType.OCPP,
        );
        exchange.replyError(
          "InternalError",
          "The scenario ended before it answered this call",
        );
      }
    },
    onWaitForConnection: (event) => {
      return cancellablePromise(waitForConnection(chargePoint, event));
    },
    onWaitForStatus: (targetStatus) =>
      cancellablePromise(waitForStatus(connector, targetStatus)),
    onWaitForMeterValue: (targetValue, timeout) =>
      cancellablePromise(
        waitForMeterValue(
          connector,
          targetValue,
          timeout,
          clockOf(chargePoint),
        ),
      ),
    onReserveNow: async (expiryMinutes, idTag, parentIdTag, reservationId) => {
      const expiryDate = new Date(
        clockOf(chargePoint).now() + expiryMinutes * 60 * 1000,
      );
      const resolvedId =
        reservationId ||
        rngOf(chargePoint, "scenario-reservation").int(0, 1000000);
      // The CSMS's ReserveNow is refused for a connector that is occupied,
      // faulted or unavailable (1.6 §5.13); a node does not get around that.
      const refusal = reserveNowRefusal(chargePoint, connector.id, resolvedId);
      if (refusal) {
        log(
          `ReserveNow of connector ${connector.id} not made: ${refusal} (§5.13)`,
          "warn",
        );
        return resolvedId;
      }
      const status = chargePoint.reservationManager.createReservation(
        connector.id,
        expiryDate,
        idTag,
        parentIdTag,
        resolvedId,
      );
      if (status === ReservationStatus.Accepted) {
        chargePoint.updateConnectorStatus(connector.id, OCPPStatus.Reserved);
      }
      return resolvedId;
    },
    onCancelReservation: async (reservationId) => {
      const reservation =
        chargePoint.reservationManager.getReservation(reservationId);
      const cancelled =
        chargePoint.reservationManager.cancelReservation(reservationId);
      if (cancelled && reservation) {
        // Free the connector the reservation was actually for — NOT the
        // scenario-bound connector — so cancelling a reservation on another
        // connector of a multi-connector CP doesn't clear the wrong one.
        // It shows what a free connector does: Preparing with a cable in
        // (§4.9).
        releaseReserved(chargePoint, reservation.connectorId);
      }
    },
    onWaitForReservation: (options) =>
      cancellablePromise(waitForReservation(chargePoint, connector, options)),
    onStateChange: hooks?.onStateChange,
    onNodeExecute: hooks?.onNodeExecute,
    onNodeProgress: hooks?.onNodeProgress,
    onError: hooks?.onError,
    onWaitIntervention: hooks?.onWaitIntervention,
    log,
    // §4.9: connectorId === -1 sentinel means "use the scenario's bound
    // connector"; otherwise the node specified an explicit target (0 for
    // CP main controller, >0 for another connector).
    onSendStatusNotification: (connectorId, status, opts) => {
      const targetId = connectorId === -1 ? connector.id : connectorId;
      chargePoint.sendStatusNotificationRaw(targetId, status, opts);
    },
    onSetUnlockOutcome: (outcome) => {
      const current = connector.unlockResponse;
      connector.unlockResponse = outcome;
      unlockLedgers
        .ledger(connector, "unlockResponse")
        .wrote(run, current, outcome);
      unlockWritten = true;
    },
    onArmResponseOverride: (action, status) => {
      chargePoint.armResponseOverride(action, status);
    },
    onSetResponseOverride: (request) => {
      chargePoint.setResponseOverride(request);
    },
    onClearResponseOverride: (action) => {
      chargePoint.clearResponseOverride(action);
    },
    onSetInboundPolicy: (action, policy, errorCode, errorDescription) => {
      if (policy === "callerror") {
        chargePoint.setInboundCallPolicy(action, {
          kind: "callerror",
          errorCode: errorCode ?? "NotImplemented",
          errorDescription: errorDescription ?? "",
        });
      } else if (policy === "ignore") {
        chargePoint.setInboundCallPolicy(action, { kind: "ignore" });
      }
    },
    onClearInboundPolicy: (action) => {
      chargePoint.clearInboundCallPolicy(action);
    },
    onSetCertificateQuirks: (quirks) => {
      chargePoint.setCertificateQuirks(quirks);
    },
    onClearCertificateQuirks: () => {
      chargePoint.clearCertificateQuirks();
    },
    onConfigSet: (key, value, options) => {
      const before = chargePoint.configuration.get(key);
      const beforeText = before ? configurationValueText(before) : undefined;
      // `failIfRefused`: a secret is not written from a scenario, and a
      // refusal ends the run with the reason instead of a log line.
      if (
        options?.failIfRefused &&
        isWriteOnlyConfigurationKey(before?.key ?? key)
      ) {
        throw new Error(
          `configSet: ${key} is a secret and is not set from a scenario`,
        );
      }
      const status = chargePoint.configuration.applyChange(key, value, {
        operator: true,
      });
      if (
        options?.failIfRefused &&
        (status === "NotSupported" || status === "Rejected")
      ) {
        throw new Error(
          status === "NotSupported"
            ? `configSet: ${key} is not a key of this station`
            : `configSet: ${key} refuses the value "${value}" (wrong type, outside its range or not allowed)`,
        );
      }
      // Only a write that changed the value is put back: a refused one left
      // it as it was.
      const after = chargePoint.configuration.get(key);
      const afterText = after ? configurationValueText(after) : undefined;
      if (beforeText === undefined || afterText === undefined) return;
      configLedgers
        .ledger(chargePoint.configuration, key)
        .wrote(run, beforeText, afterText);
      if (beforeText !== afterText) configKeys.add(key);
    },
    onSendOcppCall: (request) => sendOcppCallTimed(chargePoint, request),
    onSendOcppSend: (request) => chargePoint.sendOcppSend(request),
    onSendRawFrame: (request) => chargePoint.sendRawFrame(request),
    onRebootStation: () => chargePoint.reset("LocalReset"),
    onFrameRule: (data) => {
      if (data.action === "release") {
        return chargePoint.wireRules.release(data.ruleId);
      }
      if (data.action === "disarm")
        return chargePoint.wireRules.disarm(wireOwner);
      wireArmed = true;
      chargePoint.wireRules.arm(wireOwner, data.rules ?? []);
      return data.rules?.length ?? 0;
    },
    onExternalLimit: (data) =>
      applyExternalLimitNode(chargePoint, connector, data),
    // Schema 1.16: the station verbs, each the control-plane operation of
    // the same name on this run's connector.
    onSetEvReady: (ready) => chargePoint.evSetReady(connector.id, ready),
    onPresentToken: (tagId, idTokenType) =>
      chargePoint.authorize(tagId, idTokenType),
    onPowerCycle: (options) => {
      chargePoint.powerLoss(options);
    },
    onTriggerNetworkFault: (ruleId) =>
      chargePoint.triggerNetworkSimDisconnect(ruleId),
    onModemCommand: (command) => {
      const result = runModemCommand(chargePoint.modem, command);
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    },
    onNotify: (kind, status, requestId) => {
      const engineKind =
        kind === "firmwareStatus"
          ? "firmware"
          : kind === "signedFirmwareStatus"
            ? "signedFirmware"
            : kind === "logStatus"
              ? "log"
              : "diagnostics";
      chargePoint.engine.notifyStatus(engineKind, status, requestId);
    },
    onReadStation: (root) =>
      root === "charger"
        ? chargePoint.engine.snapshotCharger()
        : chargePoint.engine.snapshotConnector(connector.id),
    onSendDataTransfer: (vendorId, messageId, data) => {
      // The node is fire-and-forget by design: the transport logs the answer
      // (or the failure), and a scenario that needs to react to it would be
      // a different node. Swallow the rejection so it cannot surface as an
      // unhandled promise from inside a scenario step (#348).
      // `Promise.resolve` so a test double that returns nothing is fine too.
      void Promise.resolve(
        chargePoint.sendDataTransfer(vendorId, messageId, data),
      ).catch(() => undefined);
    },
    onRunEnding: (wait) => whenWireQuiet(chargePoint, wait),
  };

  return callbacks;
};
