import { RngStreams, type Rng } from "../cp/shared/rng";
import type {
  LoadBenchmarkPlan,
  LoadBenchmarkSpec,
  NormalizedSpec,
  PlannedSession,
  SupplyChange,
} from "./types";

export const MAX_STATIONS = 200;
export const MAX_HORIZON_SECONDS = 7 * 24 * 3600;

export function cpIdOf(index: number): string {
  return `CP-${String(index).padStart(3, "0")}`;
}

function need(ok: boolean, what: string): void {
  if (!ok) throw new RangeError(`load benchmark spec: ${what}`);
}

function span(
  name: string,
  min: number | undefined,
  max: number | undefined,
  dMin: number,
  dMax: number,
): [number, number] {
  const lo = min ?? Math.min(dMin, max ?? dMin);
  const hi = max ?? Math.max(dMax, lo);
  need(Number.isFinite(lo) && lo >= 0, `${name} minimum must be 0 or more`);
  need(Number.isFinite(hi) && hi >= lo, `${name} maximum is below its minimum`);
  return [lo, hi];
}

/** Whole seconds in [lo, hi]. */
function seconds(rng: Rng, lo: number, hi: number): number {
  return lo + rng.int(0, Math.floor(hi - lo) + 1);
}

/**
 * A seeded plan: the same spec gives the same plan, byte for byte. Each
 * station draws from its own stream, so adding a station does not change the
 * visits of the others.
 */
export function generatePlan(spec: LoadBenchmarkSpec): LoadBenchmarkPlan {
  need(
    Number.isInteger(spec.stations) &&
      spec.stations >= 1 &&
      spec.stations <= MAX_STATIONS,
    `stations must be a whole number from 1 to ${MAX_STATIONS}`,
  );
  need(
    Number.isFinite(spec.horizonSeconds) &&
      spec.horizonSeconds > 0 &&
      spec.horizonSeconds <= MAX_HORIZON_SECONDS,
    "horizonSeconds must be above 0 and at most one week",
  );
  need(spec.supply.limitA >= 0, "supply.limitA must be 0 or more");
  const voltageV = spec.voltageV ?? 230;
  need(voltageV > 0, "voltageV must be above 0");
  const stationMaxCurrentA = spec.stationMaxCurrentA ?? 32;
  need(stationMaxCurrentA > 0, "stationMaxCurrentA must be above 0");
  const priorityLevels = spec.vehicles?.priorityLevels ?? 3;
  need(
    Number.isInteger(priorityLevels) &&
      priorityLevels >= 1 &&
      priorityLevels <= 9,
    "vehicles.priorityLevels must be a whole number from 1 to 9",
  );
  const threePhaseShare = spec.vehicles?.threePhaseShare ?? 0.5;
  const reconnectShare = spec.vehicles?.reconnectShare ?? 0.2;
  need(
    threePhaseShare >= 0 && threePhaseShare <= 1,
    "vehicles.threePhaseShare must be within 0..1",
  );
  need(
    reconnectShare >= 0 && reconnectShare <= 1,
    "vehicles.reconnectShare must be within 0..1",
  );
  const currents = spec.vehicles?.maxCurrentA ?? [16, 32];
  need(
    currents.length > 0 && currents.every((a) => a > 0),
    "vehicles.maxCurrentA needs at least one positive value",
  );
  const [gapLo, gapHi] = span(
    "arrivals gap",
    spec.arrivals?.minGapSeconds,
    spec.arrivals?.maxGapSeconds,
    30,
    300,
  );
  const [stayLo, stayHi] = span(
    "arrivals stay",
    spec.arrivals?.minStaySeconds,
    spec.arrivals?.maxStaySeconds,
    300,
    1800,
  );
  need(stayLo >= 2, "arrivals minimum stay must be at least 2 seconds");
  const [rcLo, rcHi] = span(
    "reconnect gap",
    spec.vehicles?.minReconnectGapSeconds,
    spec.vehicles?.maxReconnectGapSeconds,
    10,
    60,
  );

  const normalized: NormalizedSpec = {
    seed: spec.seed,
    stations: spec.stations,
    horizonSeconds: spec.horizonSeconds,
    voltageV,
    stationMaxCurrentA,
    priorityLevels,
  };
  const streams = new RngStreams(spec.seed);
  const stationPhase: Record<string, 1 | 2 | 3> = {};
  const sessions: PlannedSession[] = [];

  for (let n = 1; n <= spec.stations; n++) {
    const cpId = cpIdOf(n);
    stationPhase[cpId] = (((n - 1) % 3) + 1) as 1 | 2 | 3;
    const rng = streams.stream(cpId, "benchmark-visits");
    let t = seconds(rng, gapLo, gapHi);
    let visit = 0;
    while (t < spec.horizonSeconds) {
      visit++;
      const phases: 1 | 3 = rng.next() < threePhaseShare ? 3 : 1;
      const vehicleMaxCurrentA = rng.pick(currents);
      const priority = 1 + rng.int(0, priorityLevels);
      const split = rng.next() < reconnectShare;
      const stay = Math.min(
        seconds(rng, stayLo, stayHi),
        Math.floor(spec.horizonSeconds - t),
      );
      if (stay < 2) break;
      const vehicleId = `${cpId}-V${visit}`;
      const part = (
        suffix: string,
        from: number,
        to: number,
        reconnect: boolean,
      ): PlannedSession => ({
        id: `${vehicleId}${suffix}`,
        cpId,
        connectorId: 1,
        vehicleId,
        arriveAtSeconds: from,
        departAtSeconds: to,
        phases,
        vehicleMaxCurrentA,
        priority,
        idTag: `P${priority}-${vehicleId}`,
        reconnect,
      });
      if (split && stay >= 6) {
        const cut = seconds(rng, 2, stay - 4);
        const gap = Math.min(seconds(rng, rcLo, rcHi), stay - cut - 2);
        sessions.push(part("a", t, t + cut, false));
        sessions.push(part("b", t + cut + gap, t + stay, true));
      } else {
        sessions.push(part("", t, t + stay, false));
      }
      t += stay + seconds(rng, gapLo, gapHi);
    }
  }

  return {
    spec: normalized,
    stationPhase,
    sessions: sessions.sort(
      (a, b) =>
        a.arriveAtSeconds - b.arriveAtSeconds || a.id.localeCompare(b.id),
    ),
    supply: supplyTimeline(spec, streams.stream("site", "benchmark-supply")),
  };
}

function supplyTimeline(
  spec: LoadBenchmarkSpec,
  rng: Rng,
): readonly SupplyChange[] {
  const changes: SupplyChange[] = [...(spec.supply.changes ?? [])];
  for (const c of changes) {
    need(
      c.atSeconds > 0 && c.atSeconds < spec.horizonSeconds && c.limitA >= 0,
      "supply.changes need 0 < atSeconds < horizonSeconds and limitA 0 or more",
    );
  }
  const random = spec.supply.randomChanges;
  if (random) {
    need(
      Number.isInteger(random.count) &&
        random.count >= 0 &&
        random.minA >= 0 &&
        random.maxA >= random.minA,
      "supply.randomChanges needs a whole count and 0 <= minA <= maxA",
    );
    const used = new Set(changes.map((c) => c.atSeconds));
    for (let i = 0; i < random.count; i++) {
      let at = 1 + rng.int(0, Math.max(1, Math.floor(spec.horizonSeconds) - 1));
      while (used.has(at) && at < spec.horizonSeconds - 1) at++;
      if (used.has(at)) continue;
      used.add(at);
      changes.push({
        atSeconds: at,
        limitA: random.minA + rng.int(0, random.maxA - random.minA + 1),
      });
    }
  }
  changes.sort((a, b) => a.atSeconds - b.atSeconds);
  return [{ atSeconds: 0, limitA: spec.supply.limitA }, ...changes];
}

/** The supply limit per phase in force at `atSeconds`. */
export function supplyLimitAt(
  plan: LoadBenchmarkPlan,
  atSeconds: number,
): number {
  let limit = plan.supply[0].limitA;
  for (const c of plan.supply) {
    if (c.atSeconds <= atSeconds) limit = c.limitA;
    else break;
  }
  return limit;
}

/** The sessions plugged in at `atSeconds` (arrival inclusive, departure exclusive). */
export function sessionsAt(
  plan: LoadBenchmarkPlan,
  atSeconds: number,
): readonly PlannedSession[] {
  return plan.sessions.filter(
    (s) => s.arriveAtSeconds <= atSeconds && atSeconds < s.departAtSeconds,
  );
}
