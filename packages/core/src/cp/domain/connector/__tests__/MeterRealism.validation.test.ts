import { describe, expect, it } from "vitest";

import { mainMeterProblem, meterRealismProblem } from "../MeterRealism";

const rule = (
  set: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) => ({
  sampledValues: [{ measurand: "Voltage", set, ...extra }],
});

// docs/concepts/meter-realism.md: the options a station accepts, and what each
// refusal says. 1.6 §7.28 Location and §7.15 ReadingContext name the enums an
// override may set.
describe("meterRealismProblem", () => {
  it("accepts an empty object and every documented option", () => {
    expect(meterRealismProblem({})).toBeNull();
    expect(
      meterRealismProblem({
        seed: 7,
        fluctuation: { voltagePct: 2, currentPct: 1, powerPct: 50 },
        rampUp: { shape: "sigmoid", durationSeconds: 30 },
        phases: {
          voltageImbalancePct: 1,
          loadImbalancePct: 5,
          lineToLine: false,
        },
        export: { powerW: 3000 },
        sampledValues: [
          {
            measurand: "Energy.Active.Import.Register",
            phase: "L1",
            set: {
              unit: "kWh",
              location: "Body",
              context: "Sample.Periodic",
              value: "-1.5",
              multiplier: -3,
              decimals: 2,
              omit: false,
            },
          },
        ],
      }),
    ).toBeNull();
  });

  it.each([null, "x", 3, [], undefined])(
    "refuses %j as the whole option",
    (v) => {
      expect(meterRealismProblem(v)).toBe("meter must be an object");
    },
  );

  it("wants an integer seed", () => {
    expect(meterRealismProblem({ seed: 1.5 })).toMatch(
      /seed must be an integer/,
    );
    expect(meterRealismProblem({ seed: "1" })).toMatch(
      /seed must be an integer/,
    );
  });

  it("holds fluctuation percentages to 0..50", () => {
    for (const key of ["voltagePct", "currentPct", "powerPct"]) {
      expect(meterRealismProblem({ fluctuation: { [key]: 50 } })).toBeNull();
      expect(meterRealismProblem({ fluctuation: { [key]: 0 } })).toBeNull();
      expect(meterRealismProblem({ fluctuation: { [key]: 51 } })).toMatch(
        new RegExp(`fluctuation\\.${key} must be a number from 0 to 50`),
      );
      expect(meterRealismProblem({ fluctuation: { [key]: -1 } })).toMatch(
        /0 to 50/,
      );
      expect(
        meterRealismProblem({ fluctuation: { [key]: Number.NaN } }),
      ).toMatch(/0 to 50/);
      expect(meterRealismProblem({ fluctuation: { [key]: "2" } })).toMatch(
        /0 to 50/,
      );
    }
    expect(meterRealismProblem({ fluctuation: null })).toMatch(
      /fluctuation must be an object/,
    );
  });

  it("wants a ramp-up of a known shape and a positive duration", () => {
    expect(
      meterRealismProblem({ rampUp: { shape: "linear", durationSeconds: 1 } }),
    ).toBeNull();
    expect(
      meterRealismProblem({ rampUp: { shape: "ease", durationSeconds: 5 } }),
    ).toMatch(/shape must be linear or sigmoid/);
    for (const durationSeconds of [0, -3, Infinity, "5", undefined]) {
      expect(
        meterRealismProblem({ rampUp: { shape: "linear", durationSeconds } }),
      ).toMatch(/durationSeconds must be a positive number/);
    }
    expect(meterRealismProblem({ rampUp: null })).toMatch(
      /rampUp must be an object/,
    );
  });

  it("checks the phase options", () => {
    expect(
      meterRealismProblem({ phases: { voltageImbalancePct: 60 } }),
    ).toMatch(/voltageImbalancePct/);
    expect(meterRealismProblem({ phases: { loadImbalancePct: -2 } })).toMatch(
      /loadImbalancePct/,
    );
    expect(meterRealismProblem({ phases: { lineToLine: "no" } })).toMatch(
      /lineToLine must be a boolean/,
    );
    expect(meterRealismProblem({ phases: null })).toMatch(
      /phases must be an object/,
    );
  });

  it("wants a positive export power", () => {
    expect(meterRealismProblem({ export: { powerW: 1 } })).toBeNull();
    for (const powerW of [0, -5, Infinity, "3", undefined]) {
      expect(meterRealismProblem({ export: { powerW } })).toMatch(
        /export\.powerW must be a positive number/,
      );
    }
    expect(meterRealismProblem({ export: null })).toMatch(
      /export must be an object/,
    );
  });
});

describe("sampledValues overrides", () => {
  it("wants an array of objects naming an OCPP measurand and a set object", () => {
    expect(meterRealismProblem({ sampledValues: {} })).toMatch(
      /sampledValues must be an array/,
    );
    expect(meterRealismProblem({ sampledValues: [null] })).toMatch(
      /entries must be objects/,
    );
    expect(
      meterRealismProblem({
        sampledValues: [{ measurand: "Energy Active", set: {} }],
      }),
    ).toMatch(/measurand must be an OCPP measurand name/);
    expect(
      meterRealismProblem({ sampledValues: [{ measurand: 5, set: {} }] }),
    ).toMatch(/measurand/);
    expect(
      meterRealismProblem({ sampledValues: [{ measurand: "Voltage" }] }),
    ).toMatch(/need a set object/);
    expect(
      meterRealismProblem({
        sampledValues: [{ measurand: "Voltage", set: null }],
      }),
    ).toMatch(/need a set object/);
    expect(meterRealismProblem(rule({}, { phase: 3 }))).toMatch(
      /phase must be a string/,
    );
  });

  it("refuses a location, context or phase outside the 1.6 enums", () => {
    expect(meterRealismProblem(rule({ location: "Upstream" }))).toMatch(
      /set\.location must be one of Body, Cable, EV, Inlet, Outlet/,
    );
    expect(meterRealismProblem(rule({ location: "Body" }))).toBeNull();
    expect(meterRealismProblem(rule({ context: "Sample.Random" }))).toMatch(
      /set\.context must be one of/,
    );
    expect(meterRealismProblem(rule({ context: "Trigger" }))).toBeNull();
    expect(meterRealismProblem(rule({ phase: "L4" }))).toMatch(
      /set\.phase must be one of/,
    );
    expect(meterRealismProblem(rule({ phase: "L1-L2" }))).toBeNull();
    expect(meterRealismProblem(rule({ location: 1 }))).toMatch(
      /set\.location must be a string/,
    );
  });

  it("wants a unit of 1 to 20 characters (2.x UnitOfMeasureType.unit)", () => {
    expect(meterRealismProblem(rule({ unit: "x".repeat(20) }))).toBeNull();
    expect(meterRealismProblem(rule({ unit: "x".repeat(21) }))).toMatch(
      /1 to 20 characters/,
    );
    expect(meterRealismProblem(rule({ unit: "" }))).toMatch(
      /1 to 20 characters/,
    );
  });

  it("wants a fixed value that is a plain decimal, which 2.x can carry as a number", () => {
    for (const value of ["12", "-1.5", "0.25"]) {
      expect(meterRealismProblem(rule({ value }))).toBeNull();
    }
    for (const value of ["1e3", "abc", "1,5", ".5", "", "0x10", "1."]) {
      expect(meterRealismProblem(rule({ value }))).toMatch(
        /set\.value must be a decimal number/,
      );
    }
    expect(meterRealismProblem(rule({ value: 5 }))).toMatch(
      /set\.value must be a string/,
    );
  });

  it("wants an integer multiplier, decimals of 0..10 and a boolean omit", () => {
    expect(meterRealismProblem(rule({ multiplier: 2.5 }))).toMatch(
      /multiplier must be an integer/,
    );
    expect(meterRealismProblem(rule({ multiplier: "1" }))).toMatch(
      /multiplier must be an integer/,
    );
    expect(meterRealismProblem(rule({ decimals: 10 }))).toBeNull();
    expect(meterRealismProblem(rule({ decimals: 11 }))).toMatch(
      /decimals must be an integer from 0 to 10/,
    );
    expect(meterRealismProblem(rule({ decimals: -1 }))).toMatch(/decimals/);
    expect(meterRealismProblem(rule({ decimals: 1.5 }))).toMatch(/decimals/);
    expect(meterRealismProblem(rule({ omit: "yes" }))).toMatch(
      /omit must be a boolean/,
    );
  });
});

describe("mainMeterProblem (#617)", () => {
  it("accepts an empty object and the documented options", () => {
    expect(mainMeterProblem({})).toBeNull();
    expect(
      mainMeterProblem({
        baseLoadW: 0,
        voltageV: 230,
        phases: 1,
        seed: 3,
        voltagePct: 5,
      }),
    ).toBeNull();
  });

  it.each([null, "x", [], 1])("refuses %j as the whole option", (v) => {
    expect(mainMeterProblem(v)).toBe("mainMeter must be an object");
  });

  it("wants a non-negative base load and a positive voltage", () => {
    expect(mainMeterProblem({ baseLoadW: -1 })).toMatch(
      /baseLoadW must be a non-negative/,
    );
    expect(mainMeterProblem({ baseLoadW: Infinity })).toMatch(/baseLoadW/);
    expect(mainMeterProblem({ voltageV: 0 })).toMatch(
      /voltageV must be a positive number/,
    );
    expect(mainMeterProblem({ voltageV: "230" })).toMatch(/voltageV/);
  });

  it("allows one or three phases only, and an integer seed", () => {
    expect(mainMeterProblem({ phases: 3 })).toBeNull();
    expect(mainMeterProblem({ phases: 2 })).toMatch(/phases must be 1 or 3/);
    expect(mainMeterProblem({ seed: 0.5 })).toMatch(/seed must be an integer/);
  });

  it("holds the voltage fluctuation to 0..50 and checks its sampledValues like a connector's", () => {
    expect(mainMeterProblem({ voltagePct: 51 })).toMatch(
      /mainMeter\.voltagePct must be a number from 0 to 50/,
    );
    expect(
      mainMeterProblem({
        sampledValues: [{ measurand: "bad measurand", set: {} }],
      }),
    ).toMatch(/mainMeter\.sampledValues measurand/);
  });
});
