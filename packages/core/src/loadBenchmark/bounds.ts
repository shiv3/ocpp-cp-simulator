import { sessionsAt, supplyLimitAt } from "./plan";
import type {
  LoadBenchmarkPlan,
  LoadSample,
  PlannedSession,
  Violation,
} from "./types";

const PHASES = [1, 2, 3] as const;

/** What the plug-in can take per phase: the lower of vehicle and charge point. */
export function ceilingA(
  plan: LoadBenchmarkPlan,
  session: PlannedSession,
): number {
  return Math.min(session.vehicleMaxCurrentA, plan.spec.stationMaxCurrentA);
}

/** The phases a session draws from: all three, or the station's own one. */
export function phasesOf(
  plan: LoadBenchmarkPlan,
  session: PlannedSession,
): readonly (1 | 2 | 3)[] {
  return session.phases === 3 ? PHASES : [plan.stationPhase[session.cpId]];
}

export interface PhysicalBounds {
  readonly atSeconds: number;
  readonly supplyLimitA: number;
  /** Per phase: the sum of the ceilings of the vehicles plugged in on it. */
  readonly demandCeilingA: Readonly<Record<1 | 2 | 3, number>>;
  /**
   * Per phase: the most any allocation can deliver there, the lower of the
   * supply limit and the demand ceiling. A correct LMS keeps the sum of
   * currents at or below `supplyLimitA`; one that delivers less than
   * `maxDeliverableA` leaves capacity unused, which the benchmark reports
   * but does not call a violation.
   */
  readonly maxDeliverableA: Readonly<Record<1 | 2 | 3, number>>;
  readonly maxDeliverableW: number;
  /** Per connector in a session now: its own ceiling. */
  readonly perStation: Readonly<
    Record<string, { ceilingA: number; ceilingW: number; sessionId: string }>
  >;
}

/** The reproducible expected physical bounds at one instant of the plan. */
export function physicalBoundsAt(
  plan: LoadBenchmarkPlan,
  atSeconds: number,
): PhysicalBounds {
  const supplyLimitA = supplyLimitAt(plan, atSeconds);
  const demand: Record<1 | 2 | 3, number> = { 1: 0, 2: 0, 3: 0 };
  const perStation: Record<
    string,
    { ceilingA: number; ceilingW: number; sessionId: string }
  > = {};
  for (const s of sessionsAt(plan, atSeconds)) {
    const a = ceilingA(plan, s);
    for (const p of phasesOf(plan, s)) demand[p] += a;
    perStation[s.cpId] = {
      ceilingA: a,
      ceilingW: a * s.phases * plan.spec.voltageV,
      sessionId: s.id,
    };
  }
  const max: Record<1 | 2 | 3, number> = {
    1: Math.min(supplyLimitA, demand[1]),
    2: Math.min(supplyLimitA, demand[2]),
    3: Math.min(supplyLimitA, demand[3]),
  };
  return {
    atSeconds,
    supplyLimitA,
    demandCeilingA: demand,
    maxDeliverableA: max,
    maxDeliverableW: (max[1] + max[2] + max[3]) * plan.spec.voltageV,
    perStation,
  };
}

export interface CheckOptions {
  /**
   * Seconds after a supply decrease, an arrival or a reconnect during which
   * the per-phase supply sum is not judged: the time an LMS needs to react.
   * Default 0 (judged at once).
   */
  readonly graceSeconds?: number;
  /** Slack in amperes for rounding; default 0.1. */
  readonly toleranceA?: number;
}

/** Instants the plan itself disturbs the allocation. */
function disturbances(plan: LoadBenchmarkPlan): number[] {
  const at = plan.sessions.map((s) => s.arriveAtSeconds);
  for (let i = 1; i < plan.supply.length; i++) {
    if (plan.supply[i].limitA < plan.supply[i - 1].limitA)
      at.push(plan.supply[i].atSeconds);
  }
  return at.sort((a, b) => a - b);
}

/**
 * Judge timestamped samples against the plan's physical bounds. Pure: the
 * same plan and samples give the same list, in time order. An empty list is a
 * pass. Three checks are physical and an LMS cannot excuse them: power with no
 * session, current above the vehicle or charge point ceiling, and draw above
 * the offer. The per-phase sum against the supply limit is the LMS's job and
 * honours `graceSeconds`.
 */
export function checkSamples(
  plan: LoadBenchmarkPlan,
  samples: readonly LoadSample[],
  options: CheckOptions = {},
): Violation[] {
  const grace = options.graceSeconds ?? 0;
  const tol = options.toleranceA ?? 0.1;
  const out: Violation[] = [];
  const disturbed = disturbances(plan);
  const byTime = new Map<number, LoadSample[]>();
  for (const sample of samples) {
    const list = byTime.get(sample.atSeconds) ?? [];
    list.push(sample);
    byTime.set(sample.atSeconds, list);
  }
  for (const atSeconds of [...byTime.keys()].sort((a, b) => a - b)) {
    const group = byTime.get(atSeconds)!;
    const sum: Record<1 | 2 | 3, number> = { 1: 0, 2: 0, 3: 0 };
    for (const sample of group) {
      const session = sessionsAt(plan, atSeconds).find(
        (s) => s.cpId === sample.cpId && s.connectorId === sample.connectorId,
      );
      if (sample.actualW > 1 && (!session || !sample.inTransaction)) {
        out.push({
          kind: "no-session-power",
          atSeconds,
          cpId: sample.cpId,
          detail: `${sample.actualW.toFixed(0)} W with no ${
            session ? "transaction" : "planned session"
          }`,
        });
      }
      if (sample.actualW > sample.offeredW * 1.005 + 1) {
        out.push({
          kind: "above-offer",
          atSeconds,
          cpId: sample.cpId,
          detail: `${sample.actualW.toFixed(0)} W drawn, ${sample.offeredW.toFixed(0)} W offered`,
        });
      }
      if (session) {
        const ceiling = ceilingA(plan, session);
        if (sample.actualCurrentA > ceiling + tol) {
          out.push({
            kind: "above-vehicle-ceiling",
            atSeconds,
            cpId: sample.cpId,
            detail: `${sample.actualCurrentA.toFixed(2)} A, ceiling ${ceiling} A`,
          });
        }
        for (const p of phasesOf(plan, session))
          sum[p] += sample.actualCurrentA;
      }
    }
    const lastDisturbance = disturbed.filter((d) => d <= atSeconds).pop();
    const inGrace =
      lastDisturbance !== undefined && atSeconds - lastDisturbance < grace;
    if (inGrace) continue;
    const limit = supplyLimitAt(plan, atSeconds);
    for (const p of PHASES) {
      if (sum[p] > limit + tol) {
        out.push({
          kind: "above-supply-phase",
          atSeconds,
          phase: p,
          detail: `phase L${p} draws ${sum[p].toFixed(2)} A, supply limit ${limit} A`,
        });
      }
    }
  }
  return out;
}

/** Newline-delimited JSON of the samples: the published timeline. */
export function samplesToJsonl(samples: readonly LoadSample[]): string {
  return samples.map((s) => JSON.stringify(s)).join("\n") + "\n";
}
