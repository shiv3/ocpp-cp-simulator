import { describe, expect, it } from "vitest";
import {
  resolveVehicleBehaviorConfig,
  vehicleBehaviorConfigProblem,
} from "../config";
import type { VehicleBehaviorSpec, VehicleProfile } from "../contracts";
import { VehicleBehaviorEngine } from "../VehicleBehaviorEngine";
import {
  evaluateVehicleBehavior,
  inDailyWindow,
  objectiveOf,
  startVehicleSession,
  vehicleBehaviorSpecProblem,
} from "../evaluate";
import {
  isVehicleBehaviorPresetId,
  VEHICLE_BEHAVIOR_PRESETS,
} from "../presets";

const MIN = 60_000;
const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);
const profile: VehicleProfile = { maxPowerW: 11_000 };
const run = (
  spec: VehicleBehaviorSpec,
  ms: number,
  obs: { soc: number | null; deliveredWh: number } = {
    soc: 20,
    deliveredWh: 0,
  },
  p: VehicleProfile = profile,
) => evaluateVehicleBehavior(spec, p, startVehicleSession(T0), obs, T0 + ms);

describe("inDailyWindow", () => {
  it("is [start, end): the start minute is in, the end minute is out", () => {
    const w = { startMinute: 60, endMinute: 120 };
    expect(inDailyWindow(w, 59)).toBe(false);
    expect(inDailyWindow(w, 60)).toBe(true);
    expect(inDailyWindow(w, 119)).toBe(true);
    expect(inDailyWindow(w, 120)).toBe(false);
  });
  it("start equal to end is the whole day", () => {
    const w = { startMinute: 300, endMinute: 300 };
    for (const m of [0, 299, 300, 1439]) expect(inDailyWindow(w, m)).toBe(true);
  });
  it("an overnight window covers both sides of midnight", () => {
    expect(inDailyWindow({ startMinute: 0, endMinute: 1440 }, 1439)).toBe(true);
    const night = { startMinute: 1320, endMinute: 420 };
    expect(inDailyWindow(night, 1320)).toBe(true);
    expect(inDailyWindow(night, 0)).toBe(true);
    expect(inDailyWindow(night, 419)).toBe(true);
    expect(inDailyWindow(night, 420)).toBe(false);
    expect(inDailyWindow(night, 1319)).toBe(false);
  });
});

describe("objectiveOf", () => {
  it("is none without an intent or with an empty one", () => {
    expect(objectiveOf(undefined, { soc: 10, deliveredWh: 0 }, 0)).toEqual({
      status: "none",
    });
    expect(objectiveOf({}, { soc: 10, deliveredWh: 0 }, 0)).toEqual({
      status: "none",
    });
  });
  it("is met exactly at the target SoC, not below it, and reports what remains", () => {
    expect(
      objectiveOf({ targetSoc: 80 }, { soc: 80, deliveredWh: 0 }, 0),
    ).toEqual({ status: "met", remainingSoc: 0 });
    expect(
      objectiveOf({ targetSoc: 80 }, { soc: 79.5, deliveredWh: 0 }, 0),
    ).toEqual({ status: "pending", remainingSoc: 0.5 });
  });
  it("an unknown SoC never meets a SoC target and reports no remaining SoC", () => {
    expect(
      objectiveOf({ targetSoc: 80 }, { soc: null, deliveredWh: 0 }, 0),
    ).toEqual({ status: "pending" });
  });
  it("either criterion is enough", () => {
    expect(
      objectiveOf(
        { targetSoc: 90, requestedEnergyWh: 1000 },
        { soc: 10, deliveredWh: 1000 },
        0,
      ).status,
    ).toBe("met");
  });
  it("remaining energy never goes negative", () => {
    expect(
      objectiveOf(
        { requestedEnergyWh: 500 },
        { soc: null, deliveredWh: 900 },
        0,
      ),
    ).toEqual({ status: "met", remainingWh: 0 });
  });
  it("an open objective is unmet from the departure instant on, pending before", () => {
    const intent = { targetSoc: 90, departureAt: 1000 };
    const obs = { soc: 10, deliveredWh: 0 };
    expect(objectiveOf(intent, obs, 999).status).toBe("pending");
    expect(objectiveOf(intent, obs, 1000).status).toBe("unmet");
  });
  it("a departure time alone is no objective", () => {
    expect(
      objectiveOf({ departureAt: 1 }, { soc: 1, deliveredWh: 0 }, 99).status,
    ).toBe("none");
  });
});

describe("evaluateVehicleBehavior edges", () => {
  it("a clock before the session start counts as elapsed 0", () => {
    const snap = evaluateVehicleBehavior(
      { policy: { type: "delayed", delayMs: MIN } },
      profile,
      startVehicleSession(T0),
      { soc: 0, deliveredWh: 0 },
      T0 - 5 * MIN,
    );
    expect(snap.elapsedMs).toBe(0);
    expect(snap.phase).toBe("waiting");
  });

  it("delayed starts charging exactly at the delay", () => {
    const spec: VehicleBehaviorSpec = {
      policy: { type: "delayed", delayMs: MIN },
    };
    expect(run(spec, MIN - 1).phase).toBe("waiting");
    expect(run(spec, MIN).phase).toBe("charging");
    expect(run(spec, MIN - 1).demand).toMatchObject({
      requestedPowerW: 0,
      readyToCharge: false,
      reason: "delayed-start",
    });
  });

  it("a pause is [afterMs, afterMs + durationMs)", () => {
    const spec: VehicleBehaviorSpec = {
      policy: {
        type: "manual-suspend",
        pauses: [
          { afterMs: MIN, durationMs: MIN },
          { afterMs: 5 * MIN, durationMs: MIN },
        ],
      },
    };
    expect(run(spec, MIN - 1).phase).toBe("charging");
    expect(run(spec, MIN).phase).toBe("suspended");
    expect(run(spec, 2 * MIN - 1).phase).toBe("suspended");
    expect(run(spec, 2 * MIN).phase).toBe("charging");
    expect(run(spec, 5 * MIN).phase).toBe("suspended");
    expect(run(spec, 5 * MIN).demand.reason).toBe("ev-suspended");
  });

  it("with no pauses the vehicle keeps charging", () => {
    expect(
      run({ policy: { type: "manual-suspend", pauses: [] } }, 99 * MIN).phase,
    ).toBe("charging");
  });

  it("demand steps: the latest applicable step wins whatever the list order", () => {
    const spec: VehicleBehaviorSpec = {
      policy: {
        type: "demand-steps",
        steps: [
          { afterMs: 10 * MIN, maxPowerW: null },
          { afterMs: 5 * MIN, maxPowerW: 3000 },
          { afterMs: MIN, maxPowerW: 7000 },
        ],
      },
    };
    expect(run(spec, 0).demand.requestedPowerW).toBe(11_000);
    expect(run(spec, MIN).demand.requestedPowerW).toBe(7000);
    expect(run(spec, 6 * MIN).demand.requestedPowerW).toBe(3000);
    expect(run(spec, 6 * MIN).demand.reason).toBe("demand-reduced");
    expect(run(spec, 10 * MIN).demand.requestedPowerW).toBe(11_000);
    expect(run(spec, 10 * MIN).demand.reason).toBe("full-demand");
  });

  it("a profile without a ceiling asks for Infinity and a step still limits it", () => {
    const none = { soc: 20, deliveredWh: 0 };
    expect(
      run({ policy: { type: "immediate" } }, 0, none, {}).demand
        .requestedPowerW,
    ).toBe(Infinity);
    expect(
      run(
        {
          policy: {
            type: "demand-steps",
            steps: [{ afterMs: 0, maxPowerW: 2000 }],
          },
        },
        0,
        none,
        {},
      ).demand.requestedPowerW,
    ).toBe(2000);
  });

  it("scheduled window: a negative UTC offset moves the local day back and wraps", () => {
    const spec: VehicleBehaviorSpec = {
      policy: {
        type: "scheduled-window",
        // 23:00-01:00 local
        windows: [{ startMinute: 23 * 60, endMinute: 60 }],
        utcOffsetMinutes: -300,
      },
    };
    // 04:00 UTC is 23:00 local at UTC-5: inside. 06:00 UTC is 01:00: outside.
    const at = (h: number, m = 0) =>
      evaluateVehicleBehavior(
        spec,
        profile,
        startVehicleSession(0),
        { soc: 1, deliveredWh: 0 },
        Date.UTC(2026, 0, 2, h, m),
      ).phase;
    expect(at(4)).toBe("charging");
    expect(at(5, 59)).toBe("charging");
    expect(at(6)).toBe("waiting");
    expect(at(3, 59)).toBe("waiting");
  });

  it("a time before 1970 still resolves to a minute of day", () => {
    const spec: VehicleBehaviorSpec = {
      policy: {
        type: "scheduled-window",
        windows: [{ startMinute: 0, endMinute: 1440 }],
      },
    };
    const snap = evaluateVehicleBehavior(
      spec,
      profile,
      startVehicleSession(-10 * MIN),
      { soc: 1, deliveredWh: 0 },
      -5 * MIN,
    );
    expect(snap.phase).toBe("charging");
  });

  it("an empty window list never charges", () => {
    expect(
      run({ policy: { type: "scheduled-window", windows: [] } }, 0).phase,
    ).toBe("waiting");
  });

  it("target-soc without an intent behaves as immediate", () => {
    expect(run({ policy: { type: "target-soc" } }, 0).phase).toBe("charging");
  });

  it("departure ends a non-immediate policy as departed and asks to stop only with stopWhenDone", () => {
    const base = {
      policy: { type: "target-soc" } as const,
      intent: { targetSoc: 90, departureAt: T0 + MIN },
    };
    const quiet = run(base, 2 * MIN);
    expect(quiet.phase).toBe("departed");
    expect(quiet.demand).toMatchObject({
      readyToCharge: false,
      stopRequested: false,
      reason: "departed-unmet",
    });
    expect(
      run({ ...base, stopWhenDone: true }, 2 * MIN).demand.stopRequested,
    ).toBe(true);
  });

  it("immediate ignores the objective for its demand but reports it", () => {
    const snap = run(
      { policy: { type: "immediate" }, intent: { targetSoc: 50 } },
      0,
      { soc: 90, deliveredWh: 0 },
    );
    expect(snap.phase).toBe("charging");
    expect(snap.objective.status).toBe("met");
  });
});

describe("VehicleBehaviorEngine", () => {
  it("starts the session at the first clock reading and reads the clock on every call", () => {
    let now = T0;
    const engine = new VehicleBehaviorEngine(
      { policy: { type: "delayed", delayMs: MIN } },
      profile,
      () => now,
    );
    expect(engine.sessionState).toEqual({ startedAt: T0 });
    expect(engine.evaluate({ soc: 1, deliveredWh: 0 }).phase).toBe("waiting");
    now = T0 + MIN;
    expect(engine.evaluate({ soc: 1, deliveredWh: 0 }).phase).toBe("charging");
  });
  it("takes a stored session state instead of starting a new one", () => {
    const engine = new VehicleBehaviorEngine(
      { policy: { type: "delayed", delayMs: MIN } },
      profile,
      () => T0 + 10 * MIN,
      { startedAt: T0 },
    );
    expect(engine.evaluate({ soc: 1, deliveredWh: 0 }).elapsedMs).toBe(
      10 * MIN,
    );
  });
});

describe("vehicleBehaviorSpecProblem", () => {
  const ok = { policy: { type: "immediate" } };
  it("accepts a valid spec of each policy type", () => {
    for (const policy of [
      { type: "immediate" },
      { type: "target-soc" },
      { type: "delayed", delayMs: 0 },
      {
        type: "scheduled-window",
        windows: [{ startMinute: 0, endMinute: 1440 }],
      },
      { type: "manual-suspend", pauses: [] },
      { type: "demand-steps", steps: [{ afterMs: 0, maxPowerW: null }] },
    ]) {
      expect(vehicleBehaviorSpecProblem({ policy })).toBeNull();
    }
  });
  const window = (extra: object) => ({
    policy: {
      type: "scheduled-window",
      windows: [{ startMinute: 0, endMinute: 10 }],
      ...extra,
    },
  });
  it.each([
    [null, "vehicleBehavior must be an object"],
    [[], "vehicleBehavior must be an object"],
    ["x", "vehicleBehavior must be an object"],
    [{}, "vehicleBehavior.policy must be an object"],
    [{ policy: null }, "vehicleBehavior.policy must be an object"],
    [
      { policy: { type: "teleport" } },
      "unknown vehicleBehavior policy type teleport",
    ],
    [{ policy: { type: "delayed" } }, "delayed.delayMs must be >= 0"],
    [
      { policy: { type: "delayed", delayMs: -1 } },
      "delayed.delayMs must be >= 0",
    ],
    [
      { policy: { type: "delayed", delayMs: NaN } },
      "delayed.delayMs must be >= 0",
    ],
    [
      { policy: { type: "scheduled-window", windows: [] } },
      "scheduled-window.windows must be a non-empty array",
    ],
    [
      {
        policy: {
          type: "scheduled-window",
          windows: [{ startMinute: 0, endMinute: 1441 }],
        },
      },
      "window minutes must be integers in 0-1440",
    ],
    [
      {
        policy: {
          type: "scheduled-window",
          windows: [{ startMinute: 1.5, endMinute: 10 }],
        },
      },
      "window minutes must be integers in 0-1440",
    ],
    [
      window({ utcOffsetMinutes: "x" }),
      "scheduled-window.utcOffsetMinutes must be a number",
    ],
    [
      { policy: { type: "manual-suspend" } },
      "manual-suspend.pauses must be an array",
    ],
    [
      {
        policy: {
          type: "manual-suspend",
          pauses: [{ afterMs: 0, durationMs: -1 }],
        },
      },
      "pause afterMs and durationMs must be >= 0",
    ],
    [
      { policy: { type: "demand-steps" } },
      "demand-steps.steps must be an array",
    ],
    [
      {
        policy: {
          type: "demand-steps",
          steps: [{ afterMs: -1, maxPowerW: 1 }],
        },
      },
      "step afterMs must be >= 0",
    ],
    [
      {
        policy: {
          type: "demand-steps",
          steps: [{ afterMs: 0, maxPowerW: -1 }],
        },
      },
      "step maxPowerW must be >= 0 or null",
    ],
    [{ ...ok, intent: 5 }, "vehicleBehavior.intent must be an object"],
    [{ ...ok, intent: { targetSoc: 101 } }, "intent.targetSoc must be 0-100"],
    [{ ...ok, intent: { targetSoc: -1 } }, "intent.targetSoc must be 0-100"],
    [
      { ...ok, intent: { requestedEnergyWh: -1 } },
      "intent.requestedEnergyWh must be >= 0",
    ],
    [
      { ...ok, intent: { departureAt: -1 } },
      "intent.departureAt must be epoch milliseconds",
    ],
    [
      { ...ok, stopWhenDone: "yes" },
      "vehicleBehavior.stopWhenDone must be a boolean",
    ],
  ])("%j -> %s", (spec, problem) => {
    expect(vehicleBehaviorSpecProblem(spec)).toBe(problem);
  });
  it("accepts the boundaries of targetSoc and a UTC offset of -1440", () => {
    expect(
      vehicleBehaviorSpecProblem({ ...ok, intent: { targetSoc: 0 } }),
    ).toBeNull();
    expect(
      vehicleBehaviorSpecProblem({ ...ok, intent: { targetSoc: 100 } }),
    ).toBeNull();
    expect(
      vehicleBehaviorSpecProblem(window({ utcOffsetMinutes: -1440 })),
    ).toBeNull();
  });
});

describe("presets and config", () => {
  it("every preset is a valid spec", () => {
    for (const [id, spec] of Object.entries(VEHICLE_BEHAVIOR_PRESETS)) {
      expect(vehicleBehaviorSpecProblem(spec), id).toBeNull();
    }
  });
  it("recognises only own preset ids", () => {
    expect(isVehicleBehaviorPresetId("overnight")).toBe(true);
    expect(isVehicleBehaviorPresetId("toString")).toBe(false);
    expect(isVehicleBehaviorPresetId("__proto__")).toBe(false);
    expect(isVehicleBehaviorPresetId(undefined)).toBe(false);
    expect(isVehicleBehaviorPresetId(3)).toBe(false);
  });
  it("resolves nothing for null, undefined or a config without a policy", () => {
    expect(resolveVehicleBehaviorConfig(null)).toBeNull();
    expect(resolveVehicleBehaviorConfig(undefined)).toBeNull();
    expect(resolveVehicleBehaviorConfig({})).toBeNull();
    expect(
      resolveVehicleBehaviorConfig({ intent: { targetSoc: 80 } }),
    ).toBeNull();
  });
  it("a policy of its own beats the preset's, and intent fields merge", () => {
    const spec = resolveVehicleBehaviorConfig({
      preset: "overnight",
      policy: { type: "immediate" },
      intent: { targetSoc: 70 },
    });
    expect(spec?.policy).toEqual({ type: "immediate" });
    expect(spec?.intent).toEqual({ targetSoc: 70 });
  });
  it("stopWhenDone false is kept; unset stays absent", () => {
    expect(
      resolveVehicleBehaviorConfig({ preset: "immediate", stopWhenDone: false })
        ?.stopWhenDone,
    ).toBe(false);
    expect(
      resolveVehicleBehaviorConfig({ preset: "immediate" }),
    ).not.toHaveProperty("stopWhenDone");
  });
  it("names the problem of a config", () => {
    expect(vehicleBehaviorConfigProblem(null)).toBe(
      "vehicleBehavior must be an object",
    );
    expect(vehicleBehaviorConfigProblem([])).toBe(
      "vehicleBehavior must be an object",
    );
    expect(vehicleBehaviorConfigProblem({})).toBe(
      "vehicleBehavior needs a preset or a policy",
    );
    expect(vehicleBehaviorConfigProblem({ preset: "nope" })).toBe(
      "unknown vehicleBehavior preset nope",
    );
    expect(vehicleBehaviorConfigProblem({ preset: "overnight" })).toBeNull();
    expect(
      vehicleBehaviorConfigProblem({
        preset: "overnight",
        intent: { targetSoc: 500 },
      }),
    ).toBe("intent.targetSoc must be 0-100");
    expect(
      vehicleBehaviorConfigProblem({ preset: "immediate", stopWhenDone: 1 }),
    ).toBe("vehicleBehavior.stopWhenDone must be a boolean");
  });
});
