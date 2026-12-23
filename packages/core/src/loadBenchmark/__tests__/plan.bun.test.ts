import { describe, expect, test } from "bun:test";
import {
  checkSamples,
  generatePlan,
  physicalBoundsAt,
  planScenarios,
  samplesToJsonl,
  sessionsAt,
  supplyLimitAt,
  type LoadBenchmarkSpec,
  type LoadSample,
} from "..";

const spec: LoadBenchmarkSpec = {
  seed: "bench-1",
  stations: 6,
  horizonSeconds: 3600,
  supply: {
    limitA: 32,
    changes: [{ atSeconds: 1200, limitA: 16 }],
    randomChanges: { count: 2, minA: 10, maxA: 24 },
  },
  vehicles: { reconnectShare: 0.5 },
};

describe("generatePlan", () => {
  test("the same seed gives the same plan, a new seed another", () => {
    const a = generatePlan(spec);
    expect(JSON.stringify(generatePlan(spec))).toBe(JSON.stringify(a));
    expect(JSON.stringify(generatePlan({ ...spec, seed: "other" }))).not.toBe(
      JSON.stringify(a),
    );
  });

  test("adding a station leaves the visits of the others unchanged", () => {
    const small = generatePlan({ ...spec, stations: 3 });
    const large = generatePlan({ ...spec, stations: 6 });
    const first3 = (p: typeof small) =>
      p.sessions.filter((s) => ["CP-001", "CP-002", "CP-003"].includes(s.cpId));
    expect(JSON.stringify(first3(large))).toBe(JSON.stringify(first3(small)));
  });

  test("sessions stay in the horizon, never overlap on a station, carry priority and phases", () => {
    const plan = generatePlan(spec);
    expect(plan.sessions.length).toBeGreaterThan(6);
    expect(plan.sessions.some((s) => s.phases === 1)).toBe(true);
    expect(plan.sessions.some((s) => s.phases === 3)).toBe(true);
    expect(plan.sessions.some((s) => s.reconnect)).toBe(true);
    for (const s of plan.sessions) {
      expect(s.arriveAtSeconds).toBeGreaterThanOrEqual(0);
      expect(s.departAtSeconds).toBeLessThanOrEqual(3600);
      expect(s.departAtSeconds).toBeGreaterThan(s.arriveAtSeconds);
      expect(s.idTag).toBe(`P${s.priority}-${s.vehicleId}`);
    }
    for (let n = 1; n <= 6; n++) {
      const mine = plan.sessions.filter(
        (s) => s.cpId === `CP-${String(n).padStart(3, "0")}`,
      );
      for (let i = 1; i < mine.length; i++) {
        expect(mine[i].arriveAtSeconds).toBeGreaterThanOrEqual(
          mine[i - 1].departAtSeconds,
        );
      }
    }
  });

  test("the supply timeline starts at 0 with the limit and holds the changes", () => {
    const plan = generatePlan(spec);
    expect(plan.supply[0]).toEqual({ atSeconds: 0, limitA: 32 });
    expect(plan.supply).toHaveLength(4);
    expect(supplyLimitAt(plan, 1199)).toBeGreaterThan(0);
    expect(supplyLimitAt(plan, 1200)).toBeDefined();
    const times = plan.supply.map((c) => c.atSeconds);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  test("refuses a spec outside its range", () => {
    expect(() => generatePlan({ ...spec, stations: 0 })).toThrow(RangeError);
    expect(() => generatePlan({ ...spec, horizonSeconds: 0 })).toThrow(
      RangeError,
    );
    expect(() =>
      generatePlan({
        ...spec,
        supply: { limitA: 32, changes: [{ atSeconds: 9999, limitA: 8 }] },
      }),
    ).toThrow(RangeError);
  });
});

describe("planScenarios", () => {
  test("one scenario per session, carrying the vehicle and the idTag", () => {
    const plan = generatePlan(spec);
    const scenarios = planScenarios(plan);
    expect(scenarios).toHaveLength(plan.sessions.length);
    const s = plan.sessions[0];
    const first = scenarios[0];
    expect(first.startAtSeconds).toBe(s.arriveAtSeconds);
    expect(first.scenario.evSettings).toMatchObject({
      phases: s.phases,
      voltageV: 230,
    });
    const start = first.scenario.nodes.find((n) => n.id === "start-tx");
    expect((start?.data as { tagId: string }).tagId).toBe(s.idTag);
    expect(JSON.stringify(planScenarios(plan))).toBe(JSON.stringify(scenarios));
  });
});

describe("physical bounds and checks", () => {
  const plan = generatePlan({
    seed: 1,
    stations: 3,
    horizonSeconds: 600,
    supply: { limitA: 20 },
    arrivals: {
      minGapSeconds: 0,
      maxGapSeconds: 0,
      minStaySeconds: 600,
      maxStaySeconds: 600,
    },
    vehicles: { threePhaseShare: 1, maxCurrentA: [16], reconnectShare: 0 },
  });

  test("per-phase demand ceiling and deliverable bound", () => {
    const b = physicalBoundsAt(plan, 10);
    expect(sessionsAt(plan, 10)).toHaveLength(3);
    expect(b.demandCeilingA).toEqual({ 1: 48, 2: 48, 3: 48 });
    expect(b.maxDeliverableA).toEqual({ 1: 20, 2: 20, 3: 20 });
    expect(b.maxDeliverableW).toBe(60 * 230);
    expect(b.perStation["CP-001"].ceilingW).toBe(16 * 3 * 230);
  });

  const sample = (over: Partial<LoadSample>): LoadSample => ({
    atSeconds: 10,
    cpId: "CP-001",
    connectorId: 1,
    offeredW: 11040,
    actualW: 0,
    actualCurrentA: 0,
    phases: 3,
    inTransaction: true,
    ...over,
  });

  test("a feasible allocation passes", () => {
    const ok = [
      sample({ cpId: "CP-001", actualW: 4140, actualCurrentA: 6 }),
      sample({ cpId: "CP-002", actualW: 4140, actualCurrentA: 6 }),
      sample({ cpId: "CP-003", actualW: 4140, actualCurrentA: 6 }),
    ];
    expect(checkSamples(plan, ok)).toEqual([]);
  });

  test("each physical violation is named", () => {
    const bad = [
      sample({ cpId: "CP-001", actualW: 12000, actualCurrentA: 17.4 }),
      sample({
        cpId: "CP-002",
        actualW: 5000,
        actualCurrentA: 7.2,
        offeredW: 100,
      }),
      sample({
        cpId: "CP-003",
        actualW: 3000,
        actualCurrentA: 4.3,
        inTransaction: false,
      }),
    ];
    const kinds = checkSamples(plan, bad).map((v) => v.kind);
    expect(kinds).toContain("above-vehicle-ceiling");
    expect(kinds).toContain("above-offer");
    expect(kinds).toContain("no-session-power");
    expect(kinds).toContain("above-supply-phase");
  });

  test("the supply sum is excused inside the grace window only", () => {
    const over = ["CP-001", "CP-002", "CP-003"].map((cpId) =>
      sample({ cpId, atSeconds: 10, actualW: 11040, actualCurrentA: 16 }),
    );
    expect(
      checkSamples(plan, over).filter((v) => v.kind === "above-supply-phase"),
    ).toHaveLength(3);
    expect(checkSamples(plan, over, { graceSeconds: 30 })).toEqual([]);
  });

  test("the timeline is newline-delimited JSON", () => {
    const text = samplesToJsonl([sample({}), sample({ atSeconds: 11 })]);
    expect(
      text
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l).atSeconds),
    ).toEqual([10, 11]);
  });
});
