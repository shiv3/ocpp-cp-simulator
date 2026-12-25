/**
 * Power and current within the limits in force; phase currents consistent
 * with power and voltage.
 */
import { limitsInForce, transactionsOf, type Limit } from "../profiles";
import { byPhase, total, type Reading } from "../sampledValues";
import type { Sample, Session } from "../session";
import { fmt, type Report } from "../report";
import type { CheckOptions } from "../types";
import { importPower } from "./energy";

const RULE_LIMIT =
  "Power and current never exceed the connector / EVSE rating, the offered value of the same sample (1.6 §7.31 Power.Offered, Current.Offered) or the charging-profile limit in force (1.6 §3.13.3: the composite schedule is the minimum of the prevailing profiles; 2.0.1 K01.FR.17, SC Composite Schedule). A sample within limitGraceS of a lower limit is checked against the one before it";
const RULE_PHASES =
  "Active power of a phase cannot exceed its apparent power: P <= V * I, and P >= powerFactorMin * V * I; the phase powers add up to the total (1.6 §7.31 Measurand and Phase; 2.0.1 MeasurandEnumType, PhaseEnumType). Without a sampled voltage the nominal voltage +-10 % is used (supply voltage band)";

const LINES = ["L1", "L2", "L3"] as const;

function lineCurrents(readings: readonly Reading[]): Reading[] {
  const phases = byPhase(readings, "Current.Import");
  return LINES.map((l) => phases.get(l)).filter(
    (r): r is Reading => r !== undefined,
  );
}

function maxCurrent(readings: readonly Reading[]): Reading | undefined {
  const lines = lineCurrents(readings);
  if (lines.length > 0)
    return lines.reduce((a, b) => (b.value > a.value ? b : a));
  return total(readings, "Current.Import");
}

function voltage(
  readings: readonly Reading[],
  line?: string,
): Reading | undefined {
  if (line) {
    const phases = byPhase(readings, "Voltage");
    const v = phases.get(`${line}-N`) ?? phases.get(line);
    if (v) return v;
  }
  return total(readings, "Voltage");
}

/** The sample's measuring instant shifted by `ms`, or undefined. */
const shifted = (s: Sample, ms: number) =>
  s.time === undefined ? undefined : s.time - ms;

export function checkLimits(
  session: Session,
  options: CheckOptions,
  report: Report,
): void {
  const rel = options.limitTolerance ?? 0.01;
  const graceMs = (options.limitGraceS ?? 1) * 1000;
  const nominal = options.nominalVoltageV ?? 230;
  const txs = transactionsOf(session);
  for (const s of session.samples) {
    if (s.connectorId === 0 || s.source === "StopTransaction") continue;
    const power = importPower(s.readings);
    const current = maxCurrent(s.readings);
    if (!power && !current) continue;
    const base = {
      invariant: "limit.power" as const,
      rule: RULE_LIMIT,
      chargePointId: session.chargePointId,
      connectorId: s.connectorId,
      ...(s.transactionId !== undefined
        ? { transactionId: s.transactionId }
        : {}),
    };
    const over = (
      what: string,
      actual: Reading,
      limit: number,
      unit: string,
      extra: Record<string, number | string>,
      refs = [s.ref],
    ) => {
      report.checked("limit.power");
      const allowed = limit * (1 + rel) + actual.rounding;
      if (actual.value > allowed) {
        report.add({
          ...base,
          message: `${actual.measurand} ${fmt(actual.value)} ${unit} is above ${what} ${fmt(limit)} ${unit}`,
          values: { actual: actual.value, limit, allowed, ...extra },
          records: refs,
        });
      }
    };
    if (options.maxPowerW !== undefined && power)
      over("the connector rating", power, options.maxPowerW, "W", {});
    if (options.maxCurrentA !== undefined && current)
      over("the connector rating", current, options.maxCurrentA, "A", {});
    const offeredP = total(s.readings, "Power.Offered");
    if (offeredP && power)
      over("Power.Offered", power, offeredP.value, "W", {});
    const offeredI = total(s.readings, "Current.Offered");
    if (offeredI && current)
      over("Current.Offered", current, offeredI.value, "A", {});

    // Without times a limit is in force by position: the begin reading in Ended
    // belongs to the position of Started.
    const index =
      (s.repeatsBegin && s.transactionId !== undefined
        ? session.tx2
            .get(s.transactionId)
            ?.events.find((e) => e.eventType === "Started")?.ref.index
        : undefined) ?? s.ref.index;
    const now = limitsInForce(
      session,
      txs,
      s.connectorId,
      s.transactionId,
      index,
      s.time,
    );
    const before =
      s.time === undefined
        ? now
        : limitsInForce(
            session,
            txs,
            s.connectorId,
            s.transactionId,
            index,
            shifted(s, graceMs),
          );
    if (now.unknown || before.unknown) {
      report.skipped("limit.power");
      continue;
    }
    for (const limit of now.limits) {
      // The same purpose a grace period earlier; a missing one means no limit then.
      const earlier = before.limits.find((l) => l.purpose === limit.purpose);
      if (!earlier) continue;
      const effective: Limit =
        earlier.limit > limit.limit && earlier.unit === limit.unit
          ? earlier
          : limit;
      const refs = [effective.ref, s.ref];
      const extra = { purpose: effective.purpose, unit: effective.unit };
      if (effective.unit === "W") {
        if (power)
          over(
            `the ${effective.purpose} limit`,
            power,
            effective.limit,
            "W",
            extra,
            refs,
          );
        continue;
      }
      if (current) {
        over(
          `the ${effective.purpose} limit`,
          current,
          effective.limit,
          "A",
          extra,
          refs,
        );
      } else if (power) {
        const v = voltage(s.readings)?.value ?? nominal;
        over(
          `the ${effective.purpose} limit`,
          power,
          effective.limit * v * effective.phases,
          "W",
          { ...extra, voltageV: v, phases: effective.phases },
          refs,
        );
      }
    }
  }
}

export function checkPhases(
  session: Session,
  options: CheckOptions,
  report: Report,
): void {
  const rel = options.electricalTolerance ?? 0.02;
  const pfMin = options.powerFactorMin ?? 0.9;
  const nominal = options.nominalVoltageV ?? 230;
  for (const s of session.samples) {
    const base = {
      invariant: "electrical.phases" as const,
      rule: RULE_PHASES,
      chargePointId: session.chargePointId,
      connectorId: s.connectorId,
      ...(s.transactionId !== undefined
        ? { transactionId: s.transactionId }
        : {}),
      records: [s.ref],
    };
    const phasePower = byPhase(s.readings, "Power.Active.Import");
    const currents = byPhase(s.readings, "Current.Import");
    const pf = total(s.readings, "Power.Factor")?.value;
    const band = (
      p: Reading,
      vRead: Reading | undefined,
      i: Reading,
      scale: number,
      label: string,
    ) => {
      const v = vRead?.value ?? nominal;
      const vBand = vRead ? 0 : 0.1;
      const vRound = vRead?.rounding ?? 0;
      const apparent = v * i.value;
      const slack = v * i.rounding + i.value * vRound + p.rounding;
      const hi = scale * apparent * (1 + rel + vBand) + scale * slack;
      const lo =
        (pf !== undefined ? Math.max(0, pf - rel) : pfMin) *
          apparent *
          (1 - rel - vBand) -
        slack;
      report.checked("electrical.phases");
      if (p.value > hi || p.value < lo) {
        report.add({
          ...base,
          message: `${label}: P ${fmt(p.value)} W against V ${fmt(v)} V${vRead ? "" : " (nominal)"} x I ${fmt(i.value)} A: allowed ${fmt(lo)}..${fmt(hi)} W`,
          values: {
            powerW: p.value,
            voltageV: v,
            currentA: i.value,
            minW: lo,
            maxW: hi,
          },
        });
      }
    };
    let perPhase = 0;
    for (const line of LINES) {
      const p = phasePower.get(line) ?? phasePower.get(`${line}-N`);
      const i = currents.get(line);
      if (!p || !i) continue;
      perPhase++;
      band(p, voltage(s.readings, line), i, 1, line);
    }
    const totalP = total(s.readings, "Power.Active.Import");
    const lines = LINES.map(
      (l) => phasePower.get(l) ?? phasePower.get(`${l}-N`),
    );
    if (totalP && lines.every((r) => r !== undefined)) {
      report.checked("electrical.phases");
      const sum = lines.reduce((a, r) => a + r!.value, 0);
      const slack =
        lines.reduce((a, r) => a + r!.rounding, 0) +
        totalP.rounding +
        rel * totalP.value;
      if (Math.abs(sum - totalP.value) > slack) {
        report.add({
          ...base,
          message: `phase powers add up to ${fmt(sum)} W, the total reads ${fmt(totalP.value)} W`,
          values: { sumW: sum, totalW: totalP.value, toleranceW: slack },
        });
      }
    }
    if (perPhase > 0 || !totalP) continue;
    // No per-phase pair: total P against total I, one to three phases.
    const i = total(s.readings, "Current.Import");
    if (!i) continue;
    const lineI = LINES.map((l) => currents.get(l)).filter(
      (r) => r !== undefined,
    );
    if (lineI.length === 3) {
      const sumI: Reading = {
        ...i,
        value: lineI.reduce((a, r) => a + r!.value, 0),
        rounding: lineI.reduce((a, r) => a + r!.rounding, 0),
      };
      band(totalP, voltage(s.readings), sumI, 1, "total (3 phases)");
    } else {
      band(totalP, voltage(s.readings), i, 3, "total (1 to 3 phases)");
    }
  }
}
