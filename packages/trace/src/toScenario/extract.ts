/**
 * Reads the visible steps of one connector out of a station's records: plug
 * in, token, start, energy register, stop, plug out. Whatever the scenario
 * cannot say is collected in `notExpressed`, never dropped silently.
 */
import { pairReplies } from "../replay/pairing";
import { stationIds } from "../replay/plan";
import { readSampledValues } from "../invariants/sampledValues";
import type {
  BootIdentity,
  ConfigKey,
  Extraction,
  ExtractResult,
  InvariantRecord,
  Step,
  ToScenarioOptions,
} from "./types";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Obj)
    : undefined;
const str = (v: unknown): string | undefined =>
  typeof v === "string" && v !== "" ? v : undefined;
const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;
const time = (r: InvariantRecord): number | undefined => {
  const ms = r.timestamp === undefined ? NaN : Date.parse(r.timestamp);
  return Number.isNaN(ms) ? undefined : ms;
};

/** Energy.Active.Import.Register of a MeterValues / TransactionEvent list, in Wh. */
export function energyWh(
  meterValue: unknown,
  context?: (c: string) => boolean,
): number | undefined {
  if (!Array.isArray(meterValue)) return undefined;
  for (const entry of meterValue) {
    for (const r of readSampledValues(obj(entry)?.sampledValue)) {
      if (
        r.measurand === "Energy.Active.Import.Register" &&
        r.phase === undefined &&
        (context === undefined || context(r.context))
      )
        return Math.round(r.value);
    }
  }
  return undefined;
}

/**
 * The configuration keys a scenario sets: those that change what a session
 * looks like on the wire. Identity, URL, credential, security and simulator
 * keys are never set from a recording.
 */
export const SESSION_CONFIG_KEYS: ReadonlySet<string> = new Set([
  "MeterValueSampleInterval",
  "MeterValuesSampledData",
  "ClockAlignedDataInterval",
  "MeterValuesAlignedData",
  "StopTxnSampledData",
  "StopTxnAlignedData",
  "ConnectionTimeOut",
  "HeartbeatInterval",
  "AuthorizeRemoteTxRequests",
  "LocalAuthorizeOffline",
  "LocalPreAuthorize",
  "AllowOfflineTxForUnknownId",
  "StopTransactionOnEVSideDisconnect",
  "StopTransactionOnInvalidId",
  "UnlockConnectorOnEVSideDisconnect",
  "TransactionMessageAttempts",
  "TransactionMessageRetryInterval",
  "MinimumStatusDuration",
]);

const count = (counts: Map<string, number>, key: string): void => {
  counts.set(key, (counts.get(key) ?? 0) + 1);
};

/** "3 x A, 1 x B" */
const tally = (counts: Map<string, number>): string =>
  [...counts].map(([k, n]) => `${n} x ${k}`).join(", ");

export function extractSteps(
  all: readonly InvariantRecord[],
  options: ToScenarioOptions,
): ExtractResult {
  const ids = stationIds(all);
  let cp: string;
  if (options.cpId !== undefined) {
    if (!ids.includes(options.cpId))
      return {
        ok: false,
        message: `no station "${options.cpId}" in the trace; it has: ${ids.map((i) => `"${i}"`).join(", ")}`,
      };
    cp = options.cpId;
  } else if (ids.length === 1) cp = ids[0];
  else
    return {
      ok: false,
      message: ids.length
        ? `the trace holds ${ids.length} stations; choose one with --cp-id: ${ids.map((i) => `"${i}"`).join(", ")}`
        : "the trace is empty",
    };
  const records = all.filter((r) => (r.chargePointId ?? "") === cp);
  const version = records.find((r) => r.ocppVersion)?.ocppVersion ?? "1.6";
  if (version !== "1.6" && version !== "2.0.1")
    return {
      ok: false,
      message: `OCPP ${version} cannot be converted; supported: 1.6, 2.0.1`,
    };
  const v2 = version !== "1.6";
  const calls = records.filter(
    (r) => r.messageType === "CALL" && r.direction === "cp-to-csms",
  );
  const action = (r: InvariantRecord) => r.action ?? "";
  const pl = (r: InvariantRecord): Obj => obj(r.payload) ?? {};

  // Which connector: the one asked for, else the first with a transaction.
  const startOf = (r: InvariantRecord): number | undefined =>
    v2
      ? action(r) === "TransactionEvent" && pl(r).eventType === "Started"
        ? (num(obj(pl(r).evse)?.id) ?? num(obj(pl(r).evse)?.connectorId))
        : undefined
      : action(r) === "StartTransaction"
        ? num(pl(r).connectorId)
        : undefined;
  const connectors = [...new Set(calls.flatMap((r) => startOf(r) ?? []))];
  const connector = options.connectorId ?? connectors[0];
  if (connector === undefined)
    return {
      ok: false,
      message: `station "${cp}" has no transaction to convert (no ${v2 ? "TransactionEvent Started" : "StartTransaction"})`,
    };
  const notExpressed: string[] = [];
  const others = connectors.filter((c) => c !== connector);
  if (others.length > 0)
    notExpressed.push(
      `transactions on connector${others.length > 1 ? "s" : ""} ${others.join(", ")} (a scenario is bound to one connector; convert them with --connector)`,
    );

  const steps: Step[] = [];
  // The reply of every CALL: one pairing rule with the replay planner, so a
  // reused message id (a reboot restarts the counter) answers the right CALL.
  const replyAt = pairReplies(records);
  // 1.6: transaction id -> connector, from StartTransaction.conf.
  const txConnector = new Map<unknown, number>();
  // Authorize waiting for the start it belongs to (the engine sends its own).
  const authorizeSteps: Array<{ tag: string; index: number }> = [];
  const consumed = new Set<number>();
  let plugged = false;
  let active = false;
  let skippedMeter = 0;
  let startWithoutEvse = 0;
  let unknownStop = 0;
  let meterOutside = 0;
  let unknownTxEvents = 0;
  /** A start of the connector whose StartTransaction.conf is not in the recording. */
  let startWithoutConf = false;
  /** 2.x: transactionInfo.transactionId -> evse id, from Started. */
  const v2TxEvse = new Map<string, number>();
  let startWithoutAuthorize = 0;
  const ignoredStatus = new Map<string, number>();
  const otherCalls = new Map<string, number>();
  const periodic = new Map<string, number>();
  let identity: BootIdentity = {};
  const config: ConfigKey[] = [];

  /** 1.6: the transaction started on the converted connector in the recording. */
  const ownsTransaction = (id: unknown): boolean =>
    id !== undefined
      ? txConnector.get(id) === connector || (startWithoutConf && active)
      : false;
  for (const [index, r] of records.entries()) {
    const at = time(r);
    if (r.direction === "csms-to-cp" && r.messageType === "CALL") {
      count(otherCalls, `${action(r)} (from the CSMS)`);
      continue;
    }
    if (r.direction !== "cp-to-csms" || r.messageType !== "CALL") continue;
    const p = pl(r);
    switch (action(r)) {
      case "BootNotification": {
        const cs = obj(p.chargingStation);
        identity = {
          vendor: str(p.chargePointVendor) ?? str(cs?.vendorName),
          model: str(p.chargePointModel) ?? str(cs?.model),
          firmwareVersion: str(p.firmwareVersion) ?? str(cs?.firmwareVersion),
          serialNumber: str(p.chargePointSerialNumber) ?? str(cs?.serialNumber),
        };
        break;
      }
      case "Authorize": {
        const tag = str(p.idTag) ?? str(obj(p.idToken)?.idToken);
        if (tag !== undefined) {
          authorizeSteps.push({ tag, index: steps.length });
          steps.push({ kind: "present", atMs: at, tagId: tag });
        }
        break;
      }
      case "StatusNotification": {
        const id = v2
          ? (num(p.evseId) ?? num(p.connectorId))
          : num(p.connectorId);
        const status = str(v2 ? p.connectorStatus : p.status) ?? "";
        if (id !== connector) {
          if (id !== 0 && id !== undefined)
            count(ignoredStatus, `${status} on connector ${id}`);
          break;
        }
        if ((status === "Preparing" || status === "Occupied") && !plugged) {
          plugged = true;
          steps.push({ kind: "plugin", atMs: at });
        } else if (status === "Available" && plugged && !active) {
          plugged = false;
          steps.push({ kind: "plugout", atMs: at });
        } else count(ignoredStatus, `${status} on connector ${id}`);
        break;
      }
      case "StartTransaction": {
        if (num(p.connectorId) !== connector) break;
        const tag = str(p.idTag) ?? "";
        const authorize = [...authorizeSteps]
          .reverse()
          .find((a) => a.tag === tag);
        if (authorize) {
          consumed.add(authorize.index);
          authorizeSteps.splice(authorizeSteps.indexOf(authorize), 1);
        } else startWithoutAuthorize++;
        const meterStart = num(p.meterStart);
        if (meterStart !== undefined)
          steps.push({ kind: "register", atMs: at, wh: meterStart });
        steps.push({ kind: "start", atMs: at, tagId: tag });
        active = true;
        const replyIndex = replyAt.get(index);
        const conf =
          replyIndex === undefined
            ? undefined
            : obj(records[replyIndex].payload);
        if (conf?.transactionId !== undefined)
          txConnector.set(conf.transactionId, connector);
        else startWithoutConf = true;
        break;
      }
      case "MeterValues": {
        if (num(p.connectorId) !== connector) break;
        if (!ownsTransaction(p.transactionId)) {
          meterOutside++;
          break;
        }
        for (const e of Array.isArray(p.meterValue) ? p.meterValue : [])
          for (const s of readSampledValues(obj(e)?.sampledValue))
            if (s.measurand !== "Energy.Active.Import.Register" || s.phase)
              count(periodic, s.measurand);
        const wh = energyWh(p.meterValue);
        if (wh === undefined) skippedMeter++;
        else steps.push({ kind: "meter", atMs: at, wh });
        break;
      }
      case "StopTransaction": {
        if (!ownsTransaction(p.transactionId)) {
          if (!txConnector.has(p.transactionId)) unknownStop++;
          break;
        }
        const meterStop = num(p.meterStop);
        if (meterStop !== undefined)
          steps.push({ kind: "register", atMs: at, wh: meterStop });
        steps.push({ kind: "stop", atMs: at, reason: str(p.reason) });
        active = false;
        break;
      }
      case "TransactionEvent": {
        const evse = obj(p.evse);
        const info = obj(p.transactionInfo);
        const txId = str(info?.transactionId);
        const type = str(p.eventType);
        let id = num(evse?.id) ?? num(evse?.connectorId);
        if (type === "Started") {
          if (id === undefined) {
            startWithoutEvse++;
            break;
          }
          if (txId !== undefined) v2TxEvse.set(txId, id);
        } else if (id === undefined && txId !== undefined) {
          id = v2TxEvse.get(txId);
        }
        if (id === undefined) {
          unknownTxEvents++;
          break;
        }
        if (id !== connector) break;
        const tag = str(obj(p.idToken)?.idToken);
        if (type === "Started") {
          const authorize = [...authorizeSteps]
            .reverse()
            .find((a) => a.tag === tag);
          if (authorize) {
            consumed.add(authorize.index);
            authorizeSteps.splice(authorizeSteps.indexOf(authorize), 1);
          } else startWithoutAuthorize++;
          const begin = energyWh(p.meterValue);
          if (begin !== undefined)
            steps.push({ kind: "register", atMs: at, wh: begin });
          steps.push({ kind: "start", atMs: at, tagId: tag ?? "" });
          active = true;
        } else if (type === "Updated") {
          const wh = energyWh(p.meterValue, (c) => c !== "Transaction.Begin");
          if (wh !== undefined) steps.push({ kind: "meter", atMs: at, wh });
          else skippedMeter++;
        } else if (type === "Ended") {
          const end = energyWh(p.meterValue, (c) => c !== "Transaction.Begin");
          if (end !== undefined)
            steps.push({ kind: "register", atMs: at, wh: end });
          steps.push({
            kind: "stop",
            atMs: at,
            reason: str(info?.stoppedReason),
          });
          active = false;
        }
        break;
      }
      default:
        count(otherCalls, action(r));
    }
  }
  // 1.6 GetConfiguration answers: the keys the station reported.
  const csmsAction = new Map<string, string>();
  for (const r of records)
    if (r.direction === "csms-to-cp" && r.messageType === "CALL")
      csmsAction.set(r.messageId ?? "", action(r));
  for (const r of records) {
    if (
      r.direction !== "cp-to-csms" ||
      r.messageType !== "CALLRESULT" ||
      v2 ||
      (r.action ?? csmsAction.get(r.messageId ?? "")) !== "GetConfiguration"
    )
      continue;
    for (const k of Array.isArray(pl(r).configurationKey)
      ? (pl(r).configurationKey as unknown[])
      : []) {
      const key = obj(k);
      const name = str(key?.key);
      if (name === undefined || typeof key?.value !== "string") continue;
      if (!config.some((c) => c.key === name))
        config.push({
          key: name,
          value: key.value,
          readonly: key.readonly === true,
        });
    }
  }

  // An Authorize that a start follows is the engine's own: no step for it.
  const kept = steps.filter((_, i) => !consumed.has(i));
  const readOnly = config.filter((c) => c.readonly).map((c) => c.key);
  if (readOnly.length > 0)
    notExpressed.push(
      `${readOnly.length} read-only configuration key(s) the station reported (${readOnly.join(", ")})`,
    );
  const notSet = config
    .filter((c) => !c.readonly && !SESSION_CONFIG_KEYS.has(c.key))
    .map((c) => c.key);
  if (notSet.length > 0)
    notExpressed.push(
      `${notSet.length} writable configuration key(s) not set because they do not shape a session (identity, URLs, credentials, security, simulator keys; ${notSet.join(", ")})`,
    );
  const identityLeft = [
    identity.firmwareVersion && `firmware ${identity.firmwareVersion}`,
    identity.serialNumber && `serial number ${identity.serialNumber}`,
  ].filter(Boolean);
  if (identityLeft.length > 0)
    notExpressed.push(
      `BootNotification ${identityLeft.join(", ")} (a scenario cannot set the station identity; vendor and model go on the command line)`,
    );
  if (!kept.some((s) => s.kind === "plugin"))
    notExpressed.push(
      `no plug-in was recorded on connector ${connector} (no StatusNotification ${v2 ? "Occupied" : "Preparing"}): the scenario starts the transaction without a cable step`,
    );
  if (startWithoutAuthorize > 0)
    notExpressed.push(
      `${startWithoutAuthorize} transaction start(s) without a recorded Authorize: the station engine decides itself whether it authorizes first`,
    );
  if (startWithoutEvse > 0)
    notExpressed.push(
      `${startWithoutEvse} TransactionEvent Started without evse (the connector of the transaction is unknown, so it cannot be converted)`,
    );
  if (unknownTxEvents > 0)
    notExpressed.push(
      `${unknownTxEvents} TransactionEvent Updated/Ended message(s) of a transaction whose connector is unknown (it started before the recording, or without evse)`,
    );
  if (unknownStop > 0)
    notExpressed.push(
      `${unknownStop} StopTransaction message(s) of a transaction that was not started in the recording`,
    );
  if (meterOutside > 0)
    notExpressed.push(
      `${meterOutside} MeterValues message(s) outside a transaction of the converted connector (no transaction id, or one not started in the recording)`,
    );
  if (skippedMeter > 0)
    notExpressed.push(
      `${skippedMeter} meter value message(s) of the transaction without an Energy.Active.Import.Register reading`,
    );
  if (periodic.size > 0)
    notExpressed.push(
      `sampled values other than the energy register (${tally(periodic)}): the station engine's own model produces them`,
    );
  if (ignoredStatus.size > 0)
    notExpressed.push(
      `StatusNotifications the engine sends by itself or the scenario cannot cause (${tally(ignoredStatus)})`,
    );
  if (otherCalls.size > 0)
    notExpressed.push(
      `messages that are not station steps (${tally(otherCalls)}): CSMS CALLs come from the CSMS, and the rest is sent by the engine when its own rules say so`,
    );
  if (v2 && kept.some((s) => s.kind === "meter"))
    notExpressed.push(
      "a meter step sends a MeterValues message; the recording carried these readings in TransactionEvent Updated",
    );
  const callErrors = new Map<string, number>();
  for (const r of records)
    if (r.messageType === "CALLERROR") {
      const code =
        (r as { error?: { code?: string } }).error?.code ?? "unknown code";
      callErrors.set(code, (callErrors.get(code) ?? 0) + 1);
    }
  if (callErrors.size > 0)
    notExpressed.push(
      `${[...callErrors.values()].reduce((a, b) => a + b, 0)} message(s) answered with a CALLERROR (${tally(callErrors)}): the scenario only drives the station, the CSMS decides its answers`,
    );
  if ((options.skippedRecords ?? 0) > 0)
    notExpressed.push(
      `${options.skippedRecords} record(s) without a messageType (frames that were not OCPP-J, meta.malformed) that the reader left out`,
    );
  notExpressed.push(
    "message ids, wire timestamps and the replies the station gave to the CSMS (replay the trace with `trace replay` for those)",
  );
  return {
    ok: true,
    extraction: {
      chargePointId: cp,
      ocppVersion: version,
      connectorId: connector,
      steps: kept,
      identity,
      config,
      notExpressed,
    } satisfies Extraction,
  };
}
