/**
 * The meter samples of each transaction in measurement order, shared by the
 * energy, SoC and timing checks.
 */
import type { Reading } from "./sampledValues";
import type { Sample, Session } from "./session";
import type { RecordRef } from "./types";

export interface TxSequence {
  readonly transactionId: string;
  readonly connectorId: number;
  /** Samples in measurement order; 1.6 meterStart / meterStop as register-only points. */
  readonly points: readonly Point[];
}

export interface Point {
  readonly ref: RecordRef;
  readonly time?: number;
  readonly context: string;
  readonly readings: readonly Reading[];
  readonly source: Sample["source"] | "meterStart" | "meterStop";
}

const register = (value: number): Reading[] => [
  {
    measurand: "Energy.Active.Import.Register",
    context: "Transaction.Begin",
    value,
    rounding: 0.5,
  },
];

/**
 * Orders the samples of every transaction. With a timestamp on every sample the
 * order is by time (StopTransaction `transactionData` repeats earlier samples,
 * so wire order would go back in time); otherwise wire order, and of the
 * `transactionData` only the Transaction.End samples are kept. The begin
 * reading that TransactionEvent(Ended) repeats stands where it was taken, at the
 * start, in both cases.
 */
export function transactionSequences(session: Session): TxSequence[] {
  const byTx = new Map<string, Sample[]>();
  for (const s of session.samples) {
    if (s.transactionId === undefined) continue;
    const list = byTx.get(s.transactionId) ?? [];
    list.push(s);
    byTx.set(s.transactionId, list);
  }
  const ids = new Set<string>([...byTx.keys(), ...session.tx16.keys()]);
  const out: TxSequence[] = [];
  for (const id of ids) {
    const samples = byTx.get(id) ?? [];
    const tx = session.tx16.get(id);
    const points: Point[] = [];
    if (tx?.start && tx.meterStart !== undefined) {
      points.push({
        ref: tx.start,
        ...(tx.startTime !== undefined ? { time: tx.startTime } : {}),
        context: "Transaction.Begin",
        readings: register(tx.meterStart),
        source: "meterStart",
      });
    }
    const allTimed = samples.every((s) => s.time !== undefined);
    const kept = allTimed
      ? samples
      : samples.filter(
          (s) =>
            s.source !== "StopTransaction" || s.context === "Transaction.End",
        );
    points.push(
      ...kept.filter((s) => s.repeatsBegin),
      ...kept.filter((s) => !s.repeatsBegin),
    );
    if (tx?.stops[0] && tx.meterStop !== undefined) {
      points.push({
        ref: tx.stops[0],
        ...(tx.stopTime !== undefined ? { time: tx.stopTime } : {}),
        context: "Transaction.End",
        readings: register(tx.meterStop),
        source: "meterStop",
      });
    }
    const timed = points.every((p) => p.time !== undefined);
    if (timed) {
      // Stable: equal times keep wire order (meterStart before the Begin sample).
      points.sort((a, b) => a.time! - b.time!);
    }
    const connectorId =
      tx?.connectorId ??
      session.tx2.get(id)?.evseId ??
      samples[0]?.connectorId ??
      0;
    out.push({ transactionId: id, connectorId, points });
  }
  return out;
}
