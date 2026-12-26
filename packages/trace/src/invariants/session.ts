/**
 * One pass over the records that turns the frames into what the checks read:
 * meter samples, StatusNotifications, transactions, charging profiles and
 * sample-interval settings, per charge point, in wire order.
 */
import { readSampledValues, type Reading } from "./sampledValues";
import type { InvariantRecord, RecordRef } from "./types";

export type Version = "1.6" | "2.x";

export interface Sample {
  readonly ref: RecordRef;
  readonly connectorId: number;
  readonly transactionId?: string;
  /** Sample time in ms since the epoch, when the trace carries it. */
  readonly time?: number;
  readonly context: string;
  readonly readings: readonly Reading[];
  /** Which message carried it. */
  readonly source: "MeterValues" | "StopTransaction" | "TransactionEvent";
  /**
   * The begin reading that TransactionEvent(Ended) carries once more (2.0.1
   * E06.FR.11): every reading of this meter value has the context
   * Transaction.Begin. It describes the start of the transaction, not the time
   * it is sent.
   */
  readonly repeatsBegin?: true;
  /**
   * A reading of the history TransactionEvent(Ended) carries when
   * `SampledDataCtrlr.TxEndedInterval` / `TxEndedAlignedInterval` ask for it
   * (2.0.1 E06; contexts `Sample.Periodic` / `Sample.Clock`): taken during
   * the transaction at those intervals and reported at its end, so it is older
   * than the Updated events before it and spaced by the Ended interval, not by
   * the sample interval of the Updated events.
   */
  readonly endedHistory?: true;
}

export interface StatusReport {
  readonly ref: RecordRef;
  readonly connectorId: number;
  readonly status: string;
}

export interface Tx16 {
  /** Key in {@link Session.tx16}: the wire id, `id#2` when the CSMS reused it. */
  readonly key: string;
  /** transactionId on the wire. */
  readonly id: string;
  connectorId?: number;
  start?: RecordRef;
  /** Position of the StartTransaction.conf that assigned the id. */
  assignedAt?: number;
  meterStart?: number;
  startTime?: number;
  stops: RecordRef[];
  meterStop?: number;
  stopTime?: number;
}

export interface TxEvent {
  readonly ref: RecordRef;
  readonly eventType: string;
  readonly seqNo?: number;
  readonly time?: number;
  readonly chargingState?: string;
}

export interface Tx2 {
  readonly id: string;
  connectorId?: number;
  evseId?: number;
  readonly events: TxEvent[];
}

/** A charging profile the station accepted (or a clear it accepted). */
export type ProfileChange =
  | {
      readonly kind: "set";
      readonly ref: RecordRef;
      /** 1.6 connectorId / 2.x evseId the profile was installed on. */
      readonly target: number;
      readonly profile: Record<string, unknown>;
      readonly time?: number;
      /** For a profile sent with a remote start: bound to the next transaction there. */
      readonly withRemoteStart?: boolean;
    }
  | {
      readonly kind: "clear";
      readonly ref: RecordRef;
      readonly time?: number;
      readonly id?: number;
      readonly target?: number;
      readonly purpose?: string;
      readonly stackLevel?: number;
    };

export interface IntervalSetting {
  readonly index: number;
  readonly seconds: number;
}

export interface Session {
  readonly chargePointId: string | undefined;
  readonly version: Version;
  readonly samples: Sample[];
  readonly statuses: StatusReport[];
  readonly boots: number[];
  readonly tx16: Map<string, Tx16>;
  readonly tx2: Map<string, Tx2>;
  readonly profiles: ProfileChange[];
  readonly intervals: IntervalSetting[];
  /** Status changes and charging-state changes per connector, by record position. */
  readonly connectorEvents: {
    index: number;
    connectorId: number;
    time?: number;
  }[];
}

export function asObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;
const str = (v: unknown): string | undefined =>
  typeof v === "string" ? v : undefined;

/** Milliseconds of an ISO-8601 string, or undefined (masked or absent). */
export function timeOf(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value)) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

function versionOf(
  records: readonly RecordRef[],
  fallback: string | undefined,
): Version {
  const declared = records.find((r) => typeof r.record.ocppVersion === "string")
    ?.record.ocppVersion;
  const v = declared ?? fallback;
  if (v !== undefined) return v.startsWith("1.") ? "1.6" : "2.x";
  for (const { record } of records) {
    if (record.action === "TransactionEvent") return "2.x";
    if (
      record.action === "StartTransaction" ||
      record.action === "StopTransaction"
    )
      return "1.6";
    if (record.action === "StatusNotification") {
      const p = asObject(record.payload);
      if (p?.connectorStatus !== undefined) return "2.x";
      if (p?.status !== undefined) return "1.6";
    }
  }
  return "1.6";
}

/** Splits the input per charge point, keeping each record's input position. */
export function splitByChargePoint(
  records: readonly InvariantRecord[],
): Map<string | undefined, RecordRef[]> {
  const out = new Map<string | undefined, RecordRef[]>();
  records.forEach((record, index) => {
    const key = record.chargePointId;
    let list = out.get(key);
    if (!list) out.set(key, (list = []));
    list.push({ index, record });
  });
  return out;
}

const isCall = (r: InvariantRecord, action: string, fromCp: boolean) =>
  r.messageType === "CALL" &&
  r.action === action &&
  (r.direction === "cp-to-csms") === fromCp;

function samplesOf(
  ref: RecordRef,
  meterValue: unknown,
  connectorId: number,
  transactionId: string | undefined,
  source: Sample["source"],
  ended = false,
): Sample[] {
  if (!Array.isArray(meterValue)) return [];
  const out: Sample[] = [];
  for (const mv of meterValue) {
    const entry = asObject(mv);
    if (!entry) continue;
    const readings = readSampledValues(entry.sampledValue);
    const time = timeOf(entry.timestamp);
    const context = readings[0]?.context ?? "Sample.Periodic";
    out.push({
      ref,
      connectorId,
      ...(transactionId !== undefined ? { transactionId } : {}),
      ...(time !== undefined ? { time } : {}),
      context,
      readings,
      source,
      ...(ended &&
      readings.length > 0 &&
      readings.every((r) => r.context === "Transaction.Begin")
        ? { repeatsBegin: true as const }
        : {}),
      ...(ended &&
      source === "TransactionEvent" &&
      readings.length > 0 &&
      readings.every(
        (r) => r.context === "Sample.Periodic" || r.context === "Sample.Clock",
      )
        ? { endedHistory: true as const }
        : {}),
    });
  }
  return out;
}

/** Builds the session model of one charge point's records. */
export function buildSession(
  chargePointId: string | undefined,
  refs: readonly RecordRef[],
  ocppVersion: string | undefined,
): Session {
  const version = versionOf(refs, ocppVersion);
  const session: Session = {
    chargePointId,
    version,
    samples: [],
    statuses: [],
    boots: [],
    tx16: new Map(),
    tx2: new Map(),
    profiles: [],
    intervals: [],
    connectorEvents: [],
  };
  // Answers by message id, for acceptance and assigned transaction ids. A
  // message id is reused only after its answer, so the first answer after
  // the CALL is the one.
  const answers = new Map<string, RecordRef[]>();
  for (const ref of refs) {
    const r = ref.record;
    if (r.messageType !== "CALL" && r.messageId !== undefined) {
      const list = answers.get(r.messageId) ?? [];
      list.push(ref);
      answers.set(r.messageId, list);
    }
  }
  const answerOf = (call: RecordRef): RecordRef | undefined =>
    call.record.messageId === undefined
      ? undefined
      : answers
          .get(call.record.messageId)
          ?.find(
            (a) =>
              a.index > call.index &&
              a.record.direction !== call.record.direction,
          );
  const accepted = (call: RecordRef): boolean => {
    const a = answerOf(call);
    return (
      a?.record.messageType === "CALLRESULT" &&
      asObject(a.record.payload)?.status === "Accepted"
    );
  };
  // A CSMS may hand out an id again after a restart: each StartTransaction.conf
  // opens a new instance, and a later message names the latest one assigned.
  const instances = new Map<string, Tx16[]>();
  const newTx16 = (id: string): Tx16 => {
    const list = instances.get(id) ?? [];
    const key = list.length === 0 ? id : `${id}#${list.length + 1}`;
    const tx: Tx16 = { key, id, stops: [] };
    list.push(tx);
    instances.set(id, list);
    session.tx16.set(key, tx);
    return tx;
  };
  const tx16 = (id: string, index: number): Tx16 => {
    const list = instances.get(id);
    if (!list) return newTx16(id);
    return (
      [...list].reverse().find((t) => (t.assignedAt ?? -1) < index) ?? list[0]
    );
  };
  const tx2 = (id: string): Tx2 => {
    let tx = session.tx2.get(id);
    if (!tx) session.tx2.set(id, (tx = { id, events: [] }));
    return tx;
  };
  const recordTime = (ref: RecordRef) => timeOf(ref.record.timestamp);
  const lastCall = new Map<string, RecordRef>();

  for (const ref of refs) {
    const r = ref.record;
    const p = asObject(r.payload) ?? {};
    if (r.messageType !== "CALL") continue;
    // A resent CALL is one message: the same id again, or (a retry after a
    // CALLERROR or no answer, 1.6 §3.7 TransactionMessageAttempts, 2.0.1 E13) the same action and payload.
    const key = `${r.direction}|${r.action}|${JSON.stringify(r.payload)}`;
    const earlier = lastCall.get(key);
    if (earlier) {
      const answer = answerOf(earlier);
      const sameId =
        earlier.record.messageId !== undefined &&
        earlier.record.messageId === r.messageId;
      const unanswered =
        !answer ||
        answer.index > ref.index ||
        answer.record.messageType === "CALLERROR";
      if (sameId || (r.direction === "cp-to-csms" && unanswered)) continue;
    }
    lastCall.set(key, ref);

    if (isCall(r, "BootNotification", true)) {
      session.boots.push(ref.index);
    } else if (isCall(r, "StatusNotification", true)) {
      const connectorId = num(p.connectorId);
      const status = version === "1.6" ? str(p.status) : str(p.connectorStatus);
      const evseId = num(p.evseId);
      if (connectorId !== undefined && status !== undefined) {
        // 2.x connector ids are per EVSE; key them by EVSE when one is named.
        const id =
          version === "1.6" || evseId === undefined ? connectorId : evseId;
        session.statuses.push({ ref, connectorId: id, status });
        session.connectorEvents.push({
          index: ref.index,
          connectorId: id,
          time: recordTime(ref) ?? timeOf(p.timestamp),
        });
      }
    } else if (isCall(r, "StartTransaction", true)) {
      const answer = answerOf(ref);
      const id = asObject(answer?.record.payload)?.transactionId;
      const tx = newTx16(id === undefined ? `start@${ref.index}` : String(id));
      tx.start = ref;
      tx.connectorId = num(p.connectorId);
      tx.meterStart = num(p.meterStart);
      tx.startTime = timeOf(p.timestamp);
      if (answer && id !== undefined) tx.assignedAt = answer.index;
    } else if (isCall(r, "StopTransaction", true)) {
      const id = p.transactionId;
      if (id === undefined) continue;
      const tx = tx16(String(id), ref.index);
      tx.stops.push(ref);
      tx.meterStop = num(p.meterStop);
      tx.stopTime = timeOf(p.timestamp);
      const connectorId = tx.connectorId ?? r.connectorId ?? 0;
      session.samples.push(
        ...samplesOf(
          ref,
          p.transactionData,
          connectorId,
          tx.key,
          "StopTransaction",
        ),
      );
    } else if (isCall(r, "MeterValues", true)) {
      const connectorId = num(p.connectorId) ?? num(p.evseId) ?? 0;
      const id =
        p.transactionId === undefined
          ? undefined
          : instances.has(String(p.transactionId))
            ? tx16(String(p.transactionId), ref.index).key
            : String(p.transactionId);
      session.samples.push(
        ...samplesOf(ref, p.meterValue, connectorId, id, "MeterValues"),
      );
    } else if (isCall(r, "TransactionEvent", true)) {
      const info = asObject(p.transactionInfo) ?? {};
      const id = str(info.transactionId);
      if (id === undefined) continue;
      const tx = tx2(id);
      const evse = asObject(p.evse);
      if (evse && tx.evseId === undefined) {
        tx.evseId = num(evse.id);
        tx.connectorId = num(evse.connectorId);
      }
      const chargingState = str(info.chargingState);
      tx.events.push({
        ref,
        eventType: str(p.eventType) ?? "",
        ...(num(p.seqNo) !== undefined ? { seqNo: num(p.seqNo) } : {}),
        ...(timeOf(p.timestamp) !== undefined
          ? { time: timeOf(p.timestamp) }
          : {}),
        ...(chargingState !== undefined ? { chargingState } : {}),
      });
      const target = tx.evseId ?? 0;
      if (chargingState !== undefined) {
        session.connectorEvents.push({
          index: ref.index,
          connectorId: target,
          time: timeOf(p.timestamp),
        });
      }
      session.samples.push(
        ...samplesOf(
          ref,
          p.meterValue,
          target,
          id,
          "TransactionEvent",
          p.eventType === "Ended",
        ),
      );
    } else if (isCall(r, "SetChargingProfile", false) && accepted(ref)) {
      const profile =
        asObject(p.csChargingProfiles) ?? asObject(p.chargingProfile);
      const target = num(p.connectorId) ?? num(p.evseId);
      if (profile && target !== undefined) {
        session.profiles.push({
          kind: "set",
          ref,
          target,
          profile,
          time: recordTime(ref),
        });
      }
    } else if (
      (isCall(r, "RemoteStartTransaction", false) ||
        isCall(r, "RequestStartTransaction", false)) &&
      accepted(ref)
    ) {
      const profile = asObject(p.chargingProfile);
      const target = num(p.connectorId) ?? num(p.evseId);
      if (profile && target !== undefined) {
        session.profiles.push({
          kind: "set",
          ref,
          target,
          profile,
          time: recordTime(ref),
          withRemoteStart: true,
        });
      }
    } else if (isCall(r, "ClearChargingProfile", false) && accepted(ref)) {
      const criteria = asObject(p.chargingProfileCriteria) ?? p;
      session.profiles.push({
        kind: "clear",
        ref,
        time: recordTime(ref),
        id: num(p.id) ?? num(p.chargingProfileId),
        target: num(criteria.connectorId) ?? num(criteria.evseId),
        purpose: str(criteria.chargingProfilePurpose),
        stackLevel: num(criteria.stackLevel),
      });
    } else if (isCall(r, "ChangeConfiguration", false) && accepted(ref)) {
      if (p.key === "MeterValueSampleInterval") {
        const seconds = Number(p.value);
        if (Number.isFinite(seconds))
          session.intervals.push({ index: ref.index, seconds });
      }
    } else if (isCall(r, "SetVariables", false)) {
      const answer = asObject(answerOf(ref)?.record.payload);
      const results = Array.isArray(answer?.setVariableResult)
        ? answer.setVariableResult
        : [];
      const data = Array.isArray(p.setVariableData) ? p.setVariableData : [];
      data.forEach((d, i) => {
        const item = asObject(d);
        const component = asObject(item?.component);
        const variable = asObject(item?.variable);
        const result = asObject(results[i]);
        if (
          component?.name === "SampledDataCtrlr" &&
          variable?.name === "TxUpdatedInterval" &&
          result?.attributeStatus === "Accepted"
        ) {
          const seconds = Number(item?.attributeValue);
          if (Number.isFinite(seconds))
            session.intervals.push({ index: ref.index, seconds });
        }
      });
    }
  }
  return session;
}
