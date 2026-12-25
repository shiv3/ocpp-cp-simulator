/**
 * Energy register monotonic, energy vs integrated power, SoC vs energy.
 */
import { byPhase, total, type Reading } from "../sampledValues";
import type { Session } from "../session";
import type { Point, TxSequence } from "../sequences";
import { fmt, type Report } from "../report";
import type { CheckOptions } from "../types";

const IMPORT = "Energy.Active.Import.Register";
const EXPORT = "Energy.Active.Export.Register";

const RULE_MONOTONIC =
  "A register is cumulative (1.6 §7.31 Measurand Energy.Active.Import.Register: numerical value read from the energy meter; 2.0.1 MeasurandEnumType); within a transaction it never decreases, meterStart <= every sample <= meterStop";
const RULE_BEGIN =
  "2.0.1 E06.FR.11: TransactionEvent(Ended) carries the reading taken at the start of the transaction; it is the one already reported with context Transaction.Begin";
const RULE_INTEGRAL =
  "dE = integral of P dt. For a power that moves monotonically between two samples the integral lies between min(P1,P2)*dt and max(P1,P2)*dt; the band is widened by the relative tolerance and the wire rounding of E and P. A status or charging-state change between the samples lowers the bound to 0";
const RULE_SOC =
  "SoC is the battery's state of charge (1.6 §7.31 SoC, 2.0.1 MeasurandEnumType SoC): within 0..100, not falling while the EV imports, and dSoC * capacity / 100 within [efficiencyMin * dE, dE] plus the wire rounding";

/** Total active import power of a sample: the unphased value, else the phase sum. */
export function importPower(readings: readonly Reading[]): Reading | undefined {
  const t = total(readings, "Power.Active.Import");
  if (t) return t;
  const phases = byPhase(readings, "Power.Active.Import");
  const lines = ["L1", "L2", "L3"].map(
    (l) => phases.get(l) ?? phases.get(`${l}-N`),
  );
  if (lines.some((r) => r === undefined)) return undefined;
  return {
    measurand: "Power.Active.Import",
    context: lines[0]!.context,
    value: lines.reduce((s, r) => s + r!.value, 0),
    rounding: lines.reduce((s, r) => s + r!.rounding, 0),
  };
}

const refsOf = (...points: Point[]) => points.map((p) => p.ref);

function eventBetween(
  session: Session,
  seq: TxSequence,
  a: Point,
  b: Point,
): boolean {
  return session.connectorEvents.some((e) => {
    if (e.connectorId !== seq.connectorId) return false;
    if (a.time !== undefined && b.time !== undefined && e.time !== undefined) {
      return e.time > a.time && e.time < b.time;
    }
    return e.index > a.ref.index && e.index < b.ref.index;
  });
}

/**
 * The begin reading that TransactionEvent(Ended) repeats (E06.FR.11) is the
 * reading of the same instant as the one reported at the start, so its register
 * is the same.
 */
function checkRepeatedBegin(session: Session, report: Report): void {
  for (const repeat of session.samples) {
    if (!repeat.repeatsBegin) continue;
    const first = session.samples.find(
      (s) =>
        s.transactionId === repeat.transactionId &&
        s.ref.index < repeat.ref.index &&
        s.context === "Transaction.Begin",
    );
    if (!first) continue;
    for (const measurand of [IMPORT, EXPORT]) {
      const a = total(first.readings, measurand);
      const b = total(repeat.readings, measurand);
      if (!a || !b) continue;
      report.checked("energy.monotonic");
      const slack = a.rounding + b.rounding;
      if (Math.abs(b.value - a.value) <= slack) continue;
      report.add({
        invariant: "energy.monotonic",
        message: `${measurand} at the transaction begin was reported as ${fmt(a.value)} Wh and in Ended as ${fmt(b.value)} Wh within transaction ${repeat.transactionId}`,
        rule: RULE_BEGIN,
        chargePointId: session.chargePointId,
        connectorId: repeat.connectorId,
        transactionId: repeat.transactionId,
        values: { before: a.value, after: b.value, toleranceWh: slack },
        records: [first.ref, repeat.ref],
      });
    }
  }
}

export function checkEnergyMonotonic(
  session: Session,
  seqs: readonly TxSequence[],
  report: Report,
): void {
  checkRepeatedBegin(session, report);
  for (const seq of seqs) {
    for (const measurand of [IMPORT, EXPORT]) {
      let prev: { point: Point; reading: Reading } | undefined;
      for (const point of seq.points) {
        const reading = total(point.readings, measurand);
        if (!reading) continue;
        if (prev) {
          report.checked("energy.monotonic");
          const drop = prev.reading.value - reading.value;
          const slack = prev.reading.rounding + reading.rounding;
          if (drop > slack) {
            report.add({
              invariant: "energy.monotonic",
              message: `${measurand} went from ${fmt(prev.reading.value)} Wh to ${fmt(reading.value)} Wh (${point.source === "meterStop" ? "meterStop" : point.context}) within transaction ${seq.transactionId}`,
              rule: RULE_MONOTONIC,
              chargePointId: session.chargePointId,
              connectorId: seq.connectorId,
              transactionId: seq.transactionId,
              values: {
                before: prev.reading.value,
                after: reading.value,
                dropWh: drop,
                toleranceWh: slack,
              },
              records: refsOf(prev.point, point),
            });
          }
        }
        prev = { point, reading };
      }
    }
  }
}

export function checkEnergyIntegral(
  session: Session,
  seqs: readonly TxSequence[],
  options: CheckOptions,
  report: Report,
): void {
  const rel = options.energyTolerance ?? 0.05;
  for (const seq of seqs) {
    const pts = seq.points.filter(
      (p) =>
        p.source !== "meterStart" &&
        p.source !== "meterStop" &&
        p.source !== "StopTransaction",
    );
    // StopTransaction data repeats samples; keep only its End sample.
    const end = seq.points.find(
      (p) => p.source === "StopTransaction" && p.context === "Transaction.End",
    );
    if (end) pts.push(end);
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const ea = total(a.readings, IMPORT);
      const eb = total(b.readings, IMPORT);
      const pa = importPower(a.readings);
      const pb = importPower(b.readings);
      if (!ea || !eb || !pa || !pb) continue;
      if (a.time === undefined || b.time === undefined) {
        report.skipped("energy.integral");
        continue;
      }
      const hours = (b.time - a.time) / 3_600_000;
      if (hours <= 0) continue;
      report.checked("energy.integral");
      const dE = eb.value - ea.value;
      const lo = Math.min(pa.value, pb.value) * hours;
      const hi = Math.max(pa.value, pb.value) * hours;
      const slack =
        ea.rounding + eb.rounding + Math.max(pa.rounding, pb.rounding) * hours;
      const relaxed = eventBetween(session, seq, a, b);
      const min = relaxed ? 0 : lo * (1 - rel) - slack;
      const max = hi * (1 + rel) + slack;
      if (dE < min || dE > max) {
        report.add({
          invariant: "energy.integral",
          message: `energy rose ${fmt(dE)} Wh in ${fmt(hours * 3600)} s while the power read ${fmt(pa.value)} W then ${fmt(pb.value)} W: allowed ${fmt(min)}..${fmt(max)} Wh (transaction ${seq.transactionId})`,
          rule: RULE_INTEGRAL,
          chargePointId: session.chargePointId,
          connectorId: seq.connectorId,
          transactionId: seq.transactionId,
          values: {
            deltaWh: dE,
            seconds: hours * 3600,
            powerBeforeW: pa.value,
            powerAfterW: pb.value,
            trapezoidWh: ((pa.value + pb.value) / 2) * hours,
            minWh: min,
            maxWh: max,
          },
          records: refsOf(a, b),
        });
      }
    }
  }
}

export function checkSoc(
  session: Session,
  seqs: readonly TxSequence[],
  options: CheckOptions,
  report: Report,
): void {
  const capacity = options.batteryCapacityWh;
  const eta = options.chargeEfficiencyMin ?? 0.8;
  for (const seq of seqs) {
    const pts = seq.points.filter(
      (p) => total(p.readings, "SoC") !== undefined,
    );
    const base = {
      invariant: "soc.consistent" as const,
      rule: RULE_SOC,
      chargePointId: session.chargePointId,
      connectorId: seq.connectorId,
      transactionId: seq.transactionId,
    };
    for (const p of pts) {
      const soc = total(p.readings, "SoC")!;
      report.checked("soc.consistent");
      if (soc.value < -soc.rounding || soc.value > 100 + soc.rounding) {
        report.add({
          ...base,
          message: `SoC ${fmt(soc.value)} % is outside 0..100`,
          values: { soc: soc.value },
          records: refsOf(p),
        });
      }
    }
    const pairs: [Point, Point][] = [];
    for (let i = 1; i < pts.length; i++) pairs.push([pts[i - 1], pts[i]]);
    if (pts.length > 2) pairs.push([pts[0], pts[pts.length - 1]]);
    for (const [a, b] of pairs) {
      const sa = total(a.readings, "SoC")!;
      const sb = total(b.readings, "SoC")!;
      const dSoc = sb.value - sa.value;
      const ea = total(a.readings, IMPORT);
      const eb = total(b.readings, IMPORT);
      const xa = total(a.readings, EXPORT)?.value ?? 0;
      const xb = total(b.readings, EXPORT)?.value ?? 0;
      const dE = ea && eb ? eb.value - ea.value : undefined;
      const exporting = xb - xa > 0;
      if (!exporting && dSoc < -(sa.rounding + sb.rounding)) {
        report.checked("soc.consistent");
        report.add({
          ...base,
          message: `SoC fell from ${fmt(sa.value)} % to ${fmt(sb.value)} % while the EV imported`,
          values: { socBefore: sa.value, socAfter: sb.value },
          records: refsOf(a, b),
        });
        continue;
      }
      if (capacity === undefined || dE === undefined || exporting) {
        report.skipped("soc.consistent");
        continue;
      }
      report.checked("soc.consistent");
      const stored = (dSoc * capacity) / 100;
      const slack =
        ((sa.rounding + sb.rounding) * capacity) / 100 +
        ea!.rounding +
        eb!.rounding;
      const max = dE + slack;
      const min = eta * dE - slack;
      if (stored > max || stored < min) {
        report.add({
          ...base,
          message: `SoC moved ${fmt(dSoc)} % (${fmt(stored)} Wh of a ${fmt(capacity)} Wh battery) while the meter counted ${fmt(dE)} Wh: allowed ${fmt(min)}..${fmt(max)} Wh`,
          values: {
            socBefore: sa.value,
            socAfter: sb.value,
            storedWh: stored,
            meteredWh: dE,
            minWh: min,
            maxWh: max,
          },
          records: refsOf(a, b),
        });
      }
    }
  }
}
