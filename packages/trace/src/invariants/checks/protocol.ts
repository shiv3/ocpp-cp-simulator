/**
 * Meter value timestamps, transaction message order and StatusNotification
 * transitions.
 */
import type { Sample, Session, StatusReport } from "../session";
import { fmt, type Report } from "../report";
import type { CheckOptions, RecordRef } from "../types";

const RULE_TIMESTAMPS =
  "Samples of a transaction are reported in the order they were taken; periodic samples are acquired every MeterValueSampleInterval seconds from the start of the transaction (1.6 §3.16.1, §9.1.19; 2.0.1 E02.FR.10, SampledDataCtrlr.TxUpdatedInterval), 0 meaning no sampled data. TransactionEvent(Ended) carries the Transaction.Begin reading once more (2.0.1 E06.FR.11) and, when TxEndedInterval / TxEndedAlignedInterval ask for it, the sampled history of the transaction (Sample.Periodic / Sample.Clock, in order, spaced by those intervals)";
const RULE_TX16 =
  "1.6: MeterValues of a transaction only after the StartTransaction.conf that gave its id and before its StopTransaction; one StopTransaction per transaction (§4.8, §4.10, §4.7)";
const RULE_TX2 =
  "2.0.1: seqNo increases by 1 per TransactionEventRequest of the EVSE (Part 2 E, 1.3.2.1 Sequence number generation; E01.FR.07): one Started with the lowest seqNo, at most one Ended with the highest, no gaps or repeats in between";
const RULE_STATUS16 =
  "1.6 §4.9 transition table (with errata 3.20: B6 Preparing->Finishing allowed); connector 0 only Available, Unavailable, Faulted";
const RULE_STATUS2 =
  "2.0.1 G01 (plug in Available->Occupied G01.FR.03, unplug Occupied->Available G01.FR.04 or ->Unavailable when scheduled G03.FR.05), G03.FR.06/07, H01: a reservation is refused on an Occupied (H01.FR.11), Faulted (H01.FR.12) or Unavailable (H01.FR.14) EVSE, so those never move to Reserved";

function intervalAt(
  session: Session,
  index: number,
  fallback: number | undefined,
): number | undefined {
  let value = fallback;
  for (const s of session.intervals) if (s.index < index) value = s.seconds;
  return value;
}

function bootBetween(session: Session, a: number, b: number): boolean {
  return session.boots.some((i) => i > a && i < b);
}

export function checkTimestamps(
  session: Session,
  options: CheckOptions,
  report: Report,
): void {
  const byTx = new Map<string, Sample[]>();
  for (const s of session.samples) {
    if (s.transactionId === undefined || s.source === "StopTransaction")
      continue;
    const list = byTx.get(s.transactionId) ?? [];
    list.push(s);
    byTx.set(s.transactionId, list);
  }
  const txIds = new Set([
    ...byTx.keys(),
    ...session.tx16.keys(),
    ...session.tx2.keys(),
  ]);
  for (const txId of txIds) {
    const samples = byTx.get(txId) ?? [];
    const connectorId =
      samples[0]?.connectorId ??
      session.tx16.get(txId)?.connectorId ??
      session.tx2.get(txId)?.evseId;
    const base = {
      invariant: "meter.timestamps" as const,
      rule: RULE_TIMESTAMPS,
      chargePointId: session.chargePointId,
      ...(connectorId !== undefined ? { connectorId } : {}),
      transactionId: session.tx16.get(txId)?.id ?? txId,
    };
    const inOrder = (a: Sample, b: Sample): void => {
      if (a.time === undefined || b.time === undefined) {
        report.skipped("meter.timestamps");
        return;
      }
      report.checked("meter.timestamps");
      if (b.time < a.time) {
        report.add({
          ...base,
          message: `sample taken at ${new Date(b.time).toISOString()} reported after one taken at ${new Date(a.time).toISOString()}`,
          values: { earlierMs: a.time, laterMs: b.time },
          records: [a.ref, b.ref],
        });
      }
    };
    // The last sample that was new when it was reported.
    let latest: Sample | undefined;
    // The history Ended carries is older than what was reported before it, but
    // in order within its own message.
    let lastHistory: Sample | undefined;
    samples.forEach((s, i) => {
      const previous = samples[i - 1];
      const sameMessage = previous?.ref === s.ref ? previous : undefined;
      if (s.endedHistory) {
        if (lastHistory?.ref === s.ref) inOrder(lastHistory, s);
        lastHistory = s;
        return;
      }
      if (!s.repeatsBegin) {
        if (latest) inOrder(latest, s);
        if (sameMessage?.repeatsBegin) inOrder(sameMessage, s);
        latest = s;
        return;
      }
      // Ended repeats the begin reading after newer samples (E06.FR.11): it
      // keeps the order inside its message, and nothing is older than it.
      if (sameMessage) inOrder(sameMessage, s);
      const older = samples
        .slice(0, i)
        .filter((p) => p.ref !== s.ref && p.time !== undefined)
        .reduce<Sample | undefined>(
          (min, p) => (min && min.time! <= p.time! ? min : p),
          undefined,
        );
      if (!older) return;
      if (s.time === undefined) {
        report.skipped("meter.timestamps");
        return;
      }
      report.checked("meter.timestamps");
      if (s.time > older.time!) {
        report.add({
          ...base,
          message: `the Transaction.Begin reading in Ended, taken at ${new Date(s.time).toISOString()}, is later than a sample already reported for ${new Date(older.time!).toISOString()}`,
          values: { beginMs: s.time, reportedMs: older.time! },
          records: [older.ref, s.ref],
        });
      }
    });
    const tx16 = session.tx16.get(txId);
    const tx2 = session.tx2.get(txId);
    const startTime =
      tx16?.startTime ??
      tx2?.events.find((e) => e.eventType === "Started")?.time;
    const startRef: RecordRef | undefined =
      tx16?.start ?? tx2?.events.find((e) => e.eventType === "Started")?.ref;
    // The history of an Ended event is spaced by TxEndedInterval, which is not
    // the sample interval checked below.
    const periodic = samples.filter(
      (s) => s.context === "Sample.Periodic" && !s.endedHistory,
    );
    let prev: { time?: number; ref: RecordRef; index: number } | undefined =
      startRef
        ? { time: startTime, ref: startRef, index: startRef.index }
        : undefined;
    for (const s of periodic) {
      const interval = intervalAt(
        session,
        s.ref.index,
        options.sampleIntervalS,
      );
      if (interval === undefined) {
        report.skipped("meter.timestamps");
        prev = { time: s.time, ref: s.ref, index: s.ref.index };
        continue;
      }
      if (interval === 0) {
        report.checked("meter.timestamps");
        report.add({
          ...base,
          message:
            "a periodic sample was sent while the sample interval is 0 (no sampled data)",
          values: { intervalS: 0 },
          records: [s.ref],
        });
        prev = { time: s.time, ref: s.ref, index: s.ref.index };
        continue;
      }
      const changed =
        prev !== undefined &&
        intervalAt(session, prev.index + 1, options.sampleIntervalS) !==
          interval;
      if (
        prev &&
        prev.time !== undefined &&
        s.time !== undefined &&
        !changed &&
        !bootBetween(session, prev.index, s.ref.index)
      ) {
        const tol =
          options.sampleIntervalToleranceS ?? Math.max(1, interval * 0.1);
        const gap = (s.time - prev.time) / 1000;
        report.checked("meter.timestamps");
        if (Math.abs(gap - interval) > tol) {
          report.add({
            ...base,
            message: `periodic sample ${fmt(gap)} s after the ${prev.ref === startRef ? "transaction start" : "previous one"}; the interval is ${fmt(interval)} s +- ${fmt(tol)} s`,
            values: { gapS: gap, intervalS: interval, toleranceS: tol },
            records: [prev.ref, s.ref],
          });
        }
      } else if (prev) {
        report.skipped("meter.timestamps");
      }
      prev = { time: s.time, ref: s.ref, index: s.ref.index };
    }
    // The last interval before the transaction ended must hold a sample too.
    const endRef =
      tx16?.stops[0] ?? tx2?.events.find((e) => e.eventType === "Ended")?.ref;
    const endTime =
      tx16?.stopTime ?? tx2?.events.find((e) => e.eventType === "Ended")?.time;
    const interval = endRef
      ? intervalAt(session, endRef.index, options.sampleIntervalS)
      : undefined;
    if (
      endRef &&
      prev &&
      prev.time !== undefined &&
      endTime !== undefined &&
      interval !== undefined &&
      interval > 0 &&
      !bootBetween(session, prev.index, endRef.index)
    ) {
      const tol =
        options.sampleIntervalToleranceS ?? Math.max(1, interval * 0.1);
      const gap = (endTime - prev.time) / 1000;
      report.checked("meter.timestamps");
      if (gap > interval + tol) {
        report.add({
          ...base,
          message: `no periodic sample in the last ${fmt(gap)} s before the transaction ended; the interval is ${fmt(interval)} s +- ${fmt(tol)} s`,
          values: { gapS: gap, intervalS: interval, toleranceS: tol },
          records: [prev.ref, endRef],
        });
      }
    }
  }
}

export function checkTransactions(session: Session, report: Report): void {
  for (const tx of session.tx16.values()) {
    const base = {
      invariant: "transaction.order" as const,
      rule: RULE_TX16,
      chargePointId: session.chargePointId,
      ...(tx.connectorId !== undefined ? { connectorId: tx.connectorId } : {}),
      transactionId: tx.id,
    };
    if (tx.id === "-1") continue; // 1.6 errata 3.18: no id was ever assigned
    const meters = session.samples.filter(
      (s) => s.transactionId === tx.key && s.source === "MeterValues",
    );
    const seen = new Set<number>();
    for (const m of meters) {
      if (seen.has(m.ref.index)) continue;
      seen.add(m.ref.index);
      report.checked("transaction.order");
      if (tx.assignedAt !== undefined && m.ref.index < tx.assignedAt) {
        report.add({
          ...base,
          message: `MeterValues for transaction ${tx.id} sent before the StartTransaction.conf that assigned the id`,
          records: [m.ref, ...(tx.start ? [tx.start] : [])],
        });
      }
      const stop = tx.stops[0];
      if (stop && m.ref.index > stop.index) {
        report.add({
          ...base,
          message: `MeterValues for transaction ${tx.id} sent after its StopTransaction`,
          records: [stop, m.ref],
        });
      }
    }
    if (tx.stops.length > 0) {
      report.checked("transaction.order");
      if (tx.stops.length > 1) {
        report.add({
          ...base,
          message: `transaction ${tx.id} was stopped ${tx.stops.length} times`,
          values: { stops: tx.stops.length },
          records: tx.stops,
        });
      }
      if (tx.start && tx.stops[0].index < tx.start.index) {
        report.add({
          ...base,
          message: `StopTransaction for ${tx.id} before its StartTransaction`,
          records: [tx.stops[0], tx.start],
        });
      }
    }
  }
  for (const tx of session.tx2.values()) {
    const base = {
      invariant: "transaction.order" as const,
      rule: RULE_TX2,
      chargePointId: session.chargePointId,
      ...(tx.evseId !== undefined ? { connectorId: tx.evseId } : {}),
      transactionId: tx.id,
    };
    const events = tx.events.filter((e) => e.seqNo !== undefined);
    if (events.length === 0) continue;
    report.checked("transaction.order");
    const sorted = [...events].sort((a, b) => a.seqNo! - b.seqNo!);
    const started = events.filter((e) => e.eventType === "Started");
    const ended = events.filter((e) => e.eventType === "Ended");
    if (started.length > 1)
      report.add({
        ...base,
        message: `${started.length} Started events`,
        records: started.map((e) => e.ref),
      });
    if (ended.length > 1)
      report.add({
        ...base,
        message: `${ended.length} Ended events`,
        records: ended.map((e) => e.ref),
      });
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    if (started[0] && started[0].seqNo! !== first.seqNo) {
      report.add({
        ...base,
        message: `Started has seqNo ${started[0].seqNo}, an ${first.eventType} event has the lower ${first.seqNo}`,
        values: { started: started[0].seqNo!, lowest: first.seqNo! },
        records: [started[0].ref, first.ref],
      });
    }
    if (ended[0] && ended[0].seqNo! !== last.seqNo) {
      report.add({
        ...base,
        message: `Ended has seqNo ${ended[0].seqNo}, an ${last.eventType} event has the higher ${last.seqNo}`,
        values: { ended: ended[0].seqNo!, highest: last.seqNo! },
        records: [ended[0].ref, last.ref],
      });
    }
    for (let i = 1; i < sorted.length; i++) {
      const step = sorted[i].seqNo! - sorted[i - 1].seqNo!;
      if (step === 1) continue;
      report.add({
        ...base,
        message:
          step === 0
            ? `seqNo ${sorted[i].seqNo} used twice`
            : `seqNo jumps from ${sorted[i - 1].seqNo} to ${sorted[i].seqNo}`,
        values: { from: sorted[i - 1].seqNo!, to: sorted[i].seqNo! },
        records: [sorted[i - 1].ref, sorted[i].ref],
      });
    }
  }
}

// 1.6 §4.9: from (row) -> allowed to (columns), errata 3.20 adds B6.
const ALLOWED_16: Readonly<Record<string, readonly string[]>> = {
  Available: [
    "Preparing",
    "Charging",
    "SuspendedEV",
    "SuspendedEVSE",
    "Reserved",
    "Unavailable",
    "Faulted",
  ],
  Preparing: [
    "Available",
    "Charging",
    "SuspendedEV",
    "SuspendedEVSE",
    "Finishing",
    "Faulted",
  ],
  Charging: [
    "Available",
    "SuspendedEV",
    "SuspendedEVSE",
    "Finishing",
    "Unavailable",
    "Faulted",
  ],
  SuspendedEV: [
    "Available",
    "Charging",
    "SuspendedEVSE",
    "Finishing",
    "Unavailable",
    "Faulted",
  ],
  SuspendedEVSE: [
    "Available",
    "Charging",
    "SuspendedEV",
    "Finishing",
    "Unavailable",
    "Faulted",
  ],
  Finishing: ["Available", "Preparing", "Unavailable", "Faulted"],
  Reserved: ["Available", "Preparing", "Unavailable", "Faulted"],
  Unavailable: [
    "Available",
    "Preparing",
    "Charging",
    "SuspendedEV",
    "SuspendedEVSE",
    "Faulted",
  ],
  Faulted: [
    "Available",
    "Preparing",
    "Charging",
    "SuspendedEV",
    "SuspendedEVSE",
    "Finishing",
    "Reserved",
    "Unavailable",
  ],
};
const CONNECTOR0_16 = ["Available", "Unavailable", "Faulted"];
// 2.0.1: every move between the five states except into Reserved from Occupied, Faulted, Unavailable.
const FORBIDDEN_2: Readonly<Record<string, readonly string[]>> = {
  Occupied: ["Reserved"],
  Faulted: ["Reserved"],
  Unavailable: ["Reserved"],
};

export function checkStatusTransitions(session: Session, report: Report): void {
  const last = new Map<number, StatusReport>();
  let boot = 0;
  for (const s of session.statuses) {
    while (boot < session.boots.length && session.boots[boot] < s.ref.index) {
      last.clear(); // a boot reports the current state afresh (1.6 errata 3.22, §4.9 offline rules)
      boot++;
    }
    const base = {
      invariant: "status.transition" as const,
      chargePointId: session.chargePointId,
      connectorId: s.connectorId,
    };
    const prev = last.get(s.connectorId);
    last.set(s.connectorId, s);
    if (session.version === "1.6") {
      if (s.connectorId === 0) {
        report.checked("status.transition");
        if (!CONNECTOR0_16.includes(s.status)) {
          report.add({
            ...base,
            rule: RULE_STATUS16,
            message: `connector 0 reported ${s.status}`,
            records: [s.ref],
          });
        }
        continue;
      }
      if (!prev || prev.status === s.status) continue;
      report.checked("status.transition");
      const allowed = ALLOWED_16[prev.status];
      if (allowed && !allowed.includes(s.status)) {
        report.add({
          ...base,
          rule: RULE_STATUS16,
          message: `${prev.status} -> ${s.status} is not in the 1.6 transition table`,
          values: { from: prev.status, to: s.status },
          records: [prev.ref, s.ref],
        });
      }
      continue;
    }
    if (!prev || prev.status === s.status) continue;
    report.checked("status.transition");
    if (FORBIDDEN_2[prev.status]?.includes(s.status)) {
      report.add({
        ...base,
        rule: RULE_STATUS2,
        message: `${prev.status} -> ${s.status} is not allowed`,
        values: { from: prev.status, to: s.status },
        records: [prev.ref, s.ref],
      });
    }
  }
}
