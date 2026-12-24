import { afterEach, describe, expect, test } from "bun:test";
import {
  checkSamples,
  generatePlan,
  planScenarios,
  sampleConnector,
  samplesToJsonl,
  sessionsAt,
  supplyLimitAt,
  ceilingA,
  phasesOf,
  type LoadBenchmarkPlan,
  type LoadSample,
  type LoadBenchmarkSpec,
} from "..";
import { runBehavior, type BehaviorRun } from "../../test/behavior/runBehavior";
import { startScenario } from "../../test/behavior/runScenario";

// The CSMS side of the benchmark: a stand-in for the LMS under test. It is a
// priority-first greedy allocator per phase, written only to drive the run;
// the benchmark judges whatever allocator the CSMS has.
function allocate(plan: LoadBenchmarkPlan, atSeconds: number) {
  const remaining = { 1: 0, 2: 0, 3: 0 } as Record<1 | 2 | 3, number>;
  for (const p of [1, 2, 3] as const)
    remaining[p] = supplyLimitAt(plan, atSeconds);
  const out = new Map<string, number>();
  const active = [...sessionsAt(plan, atSeconds)].sort(
    (a, b) => b.priority - a.priority || a.id.localeCompare(b.id),
  );
  for (const s of active) {
    const phases = phasesOf(plan, s);
    const a = Math.floor(
      Math.min(ceilingA(plan, s), ...phases.map((p) => remaining[p])),
    );
    for (const p of phases) remaining[p] -= a;
    out.set(s.cpId, a);
  }
  return out;
}

const spec: LoadBenchmarkSpec = {
  seed: "e2e-1",
  stations: 3,
  horizonSeconds: 240,
  supply: { limitA: 32, changes: [{ atSeconds: 120, limitA: 16 }] },
  arrivals: {
    minGapSeconds: 0,
    maxGapSeconds: 20,
    minStaySeconds: 60,
    maxStaySeconds: 120,
  },
  vehicles: {
    reconnectShare: 0.5,
    minReconnectGapSeconds: 5,
    maxReconnectGapSeconds: 10,
  },
};

const STEP_S = 1;
let runs: BehaviorRun[] = [];
afterEach(async () => {
  // Newest first: each in-memory transport restores the one it replaced.
  for (const run of runs.reverse()) await run.dispose();
  runs = [];
});

async function execute(
  lms = true,
): Promise<{ plan: LoadBenchmarkPlan; samples: LoadSample[] }> {
  const plan = generatePlan(spec);
  const stations = new Map<string, BehaviorRun>();
  for (let n = 1; n <= spec.stations; n++) {
    const cpId = `CP-${String(n).padStart(3, "0")}`;
    const run = await runBehavior({
      version: "1.6",
      seed: `${spec.seed}:${cpId}`,
    });
    runs.push(run);
    stations.set(cpId, run);
  }
  const origin = new Map([...stations].map(([id, r]) => [id, r.clock.now()]));
  const pending = planScenarios(plan);
  const lastW = new Map<string, number>();
  const samples: LoadSample[] = [];
  for (let t = 0; t <= spec.horizonSeconds; t += STEP_S) {
    for (const item of pending.filter((p) => p.startAtSeconds === t)) {
      startScenario(stations.get(item.cpId)!, item.scenario);
    }
    // Let the scenarios just started run their first nodes.
    for (const run of stations.values()) await run.settle();
    // The LMS reacts to what the plan says is plugged in.
    for (const [cpId, a] of lms ? allocate(plan, t) : []) {
      const session = sessionsAt(plan, t).find((s) => s.cpId === cpId)!;
      const limitW = a * session.phases * plan.spec.voltageV;
      if (lastW.get(cpId) === limitW) continue;
      lastW.set(cpId, limitW);
      await stations.get(cpId)!.call("SetChargingProfile", {
        connectorId: 1,
        csChargingProfiles: {
          chargingProfileId: 1161,
          stackLevel: 0,
          chargingProfilePurpose: "TxDefaultProfile",
          chargingProfileKind: "Relative",
          chargingSchedule: {
            chargingRateUnit: "W",
            chargingSchedulePeriod: [{ startPeriod: 0, limit: limitW }],
          },
        },
      });
    }
    for (const [cpId, run] of stations) {
      await run.advanceInSteps(STEP_S * 1000, 1000);
      samples.push(
        sampleConnector(
          { id: cpId, getConnector: (n) => run.cp.getConnector(n) },
          1,
          (run.clock.now() - origin.get(cpId)!) / 1000,
        ),
      );
    }
  }
  return { plan, samples };
}

describe("load management benchmark on virtual time", () => {
  test("a seeded run is reproducible and stays inside the physical bounds", async () => {
    const first = await execute();
    for (const run of runs.reverse()) await run.dispose();
    runs = [];
    const second = await execute();

    expect(samplesToJsonl(second.samples)).toBe(samplesToJsonl(first.samples));
    // The run really charged: power flowed and the supply drop was honoured.
    expect(first.samples.filter((s) => s.actualW > 0).length).toBeGreaterThan(
      10,
    );
    expect(
      new Set(first.samples.map((s) => s.actualCurrentA)).size,
    ).toBeGreaterThan(2);
    expect(
      first.samples
        .filter((s) => s.atSeconds > 130)
        .every((s) => s.actualCurrentA <= 16.1),
    ).toBe(true);
    const violations = checkSamples(first.plan, first.samples, {
      graceSeconds: 2,
    });
    expect(violations).toEqual([]);
  }, 120_000);

  test("without an LMS the benchmark reports the supply being exceeded", async () => {
    const { plan, samples } = await execute(false);
    const kinds = new Set(
      checkSamples(plan, samples, { graceSeconds: 2 }).map((v) => v.kind),
    );
    expect(kinds.has("above-supply-phase")).toBe(true);
    // The physical checks hold even then: only the LMS's job failed.
    expect(kinds.has("above-vehicle-ceiling")).toBe(false);
    expect(kinds.has("no-session-power")).toBe(false);
  }, 120_000);
});
