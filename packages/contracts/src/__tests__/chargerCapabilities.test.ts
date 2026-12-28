import { describe, expect, it } from "vitest";
import {
  chargerCapabilitiesSchema,
  mainMeterSchema,
  meterRealismSchema,
  powerSharingSchema,
} from "../chargerCapabilities";

const ok = (
  schema: { safeParse: (v: unknown) => { success: boolean } },
  v: unknown,
) => schema.safeParse(v).success;

const connector = (extra: Record<string, unknown> = {}) => ({
  connectorId: 1,
  maxDeliveryPowerW: 22_000,
  ...extra,
});

describe("chargerCapabilitiesSchema", () => {
  it("takes a block that only seeds configuration: connectors default to none", () => {
    const parsed = chargerCapabilitiesSchema.parse({
      configuration: {
        keys: [{ key: "AuthorizeBeforeLocalStart", value: false }],
      },
    });
    expect(parsed.connectors).toEqual([]);
  });

  it("accepts a bare list of connectors, and an empty list", () => {
    expect(ok(chargerCapabilitiesSchema, { connectors: [connector()] })).toBe(
      true,
    );
    expect(ok(chargerCapabilitiesSchema, { connectors: [] })).toBe(true);
  });

  it("does not need the connectors key (it defaults to none)", () => {
    expect(chargerCapabilitiesSchema.parse({}).connectors).toEqual([]);
  });

  it("refuses unknown keys at every level", () => {
    expect(ok(chargerCapabilitiesSchema, { connectors: [], extra: 1 })).toBe(
      false,
    );
    expect(
      ok(chargerCapabilitiesSchema, { connectors: [connector({ extra: 1 })] }),
    ).toBe(false);
  });

  it("refuses a connector id twice", () => {
    const r = chargerCapabilitiesSchema.safeParse({
      connectors: [connector(), connector()],
    });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues[0].message).toBe("a connectorId appears twice");
    }
  });

  it("connector ids are whole numbers from 1", () => {
    for (const connectorId of [0, -1, 1.5, "1"]) {
      expect(
        ok(chargerCapabilitiesSchema, {
          connectors: [connector({ connectorId })],
        }),
      ).toBe(false);
    }
  });

  it("delivery power is positive and finite", () => {
    for (const maxDeliveryPowerW of [0, -1, Infinity, NaN, "22000"]) {
      expect(
        ok(chargerCapabilitiesSchema, {
          connectors: [connector({ maxDeliveryPowerW })],
        }),
      ).toBe(false);
    }
  });

  it("DC efficiency is above 0 and at most 1", () => {
    for (const dcEfficiency of [0, -0.1, 1.01]) {
      expect(
        ok(chargerCapabilitiesSchema, {
          connectors: [connector({ dcEfficiency })],
        }),
      ).toBe(false);
    }
    for (const dcEfficiency of [0.01, 0.95, 1]) {
      expect(
        ok(chargerCapabilitiesSchema, {
          connectors: [connector({ dcEfficiency })],
        }),
      ).toBe(true);
    }
  });

  it("allows at most 1000 connectors", () => {
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => connector({ connectorId: i + 1 }));
    expect(ok(chargerCapabilitiesSchema, { connectors: many(1000) })).toBe(
      true,
    );
    expect(ok(chargerCapabilitiesSchema, { connectors: many(1001) })).toBe(
      false,
    );
  });

  it("takes a main meter and power sharing next to the connectors", () => {
    expect(
      ok(chargerCapabilitiesSchema, {
        connectors: [connector()],
        mainMeter: { baseLoadW: 100, phases: 3 },
        powerSharing: { totalPowerW: 30_000, strategy: "active" },
      }),
    ).toBe(true);
  });
});

describe("meterRealismSchema", () => {
  it("accepts the empty object", () => {
    expect(ok(meterRealismSchema, {})).toBe(true);
  });

  it("fluctuation percentages are 0..50", () => {
    expect(ok(meterRealismSchema, { fluctuation: { voltagePct: 0 } })).toBe(
      true,
    );
    expect(ok(meterRealismSchema, { fluctuation: { voltagePct: 50 } })).toBe(
      true,
    );
    expect(ok(meterRealismSchema, { fluctuation: { voltagePct: 50.1 } })).toBe(
      false,
    );
    expect(ok(meterRealismSchema, { fluctuation: { currentPct: -1 } })).toBe(
      false,
    );
    expect(
      ok(meterRealismSchema, { fluctuation: { powerPct: Infinity } }),
    ).toBe(false);
  });

  it("the ramp shape is linear or sigmoid and its duration positive", () => {
    expect(
      ok(meterRealismSchema, {
        rampUp: { shape: "linear", durationSeconds: 5 },
      }),
    ).toBe(true);
    expect(
      ok(meterRealismSchema, {
        rampUp: { shape: "sigmoid", durationSeconds: 5 },
      }),
    ).toBe(true);
    expect(
      ok(meterRealismSchema, { rampUp: { shape: "step", durationSeconds: 5 } }),
    ).toBe(false);
    expect(
      ok(meterRealismSchema, {
        rampUp: { shape: "linear", durationSeconds: 0 },
      }),
    ).toBe(false);
    expect(ok(meterRealismSchema, { rampUp: { shape: "linear" } })).toBe(false);
  });

  it("export power is positive", () => {
    expect(ok(meterRealismSchema, { export: { powerW: 1 } })).toBe(true);
    expect(ok(meterRealismSchema, { export: { powerW: 0 } })).toBe(false);
  });

  it("the seed is a whole number", () => {
    expect(ok(meterRealismSchema, { seed: 42 })).toBe(true);
    expect(ok(meterRealismSchema, { seed: 4.2 })).toBe(false);
  });

  it("refuses unknown keys", () => {
    expect(ok(meterRealismSchema, { noise: 1 })).toBe(false);
    expect(ok(meterRealismSchema, { phases: { other: 1 } })).toBe(false);
  });

  describe("sampled value overrides", () => {
    const override = (set: Record<string, unknown>, measurand = "Voltage") => ({
      sampledValues: [{ measurand, set }],
    });

    it("accepts a typical override", () => {
      expect(
        ok(
          meterRealismSchema,
          override({
            unit: "V",
            decimals: 1,
            location: "Outlet",
            context: "Sample.Periodic",
            phase: "L1-N",
            value: "230.5",
          }),
        ),
      ).toBe(true);
    });

    it("accepts omit on its own", () => {
      expect(ok(meterRealismSchema, override({ omit: true }))).toBe(true);
    });

    it("the measurand is a dotted name starting with a letter", () => {
      expect(
        ok(meterRealismSchema, override({}, "Energy.Active.Import.Register")),
      ).toBe(true);
      expect(ok(meterRealismSchema, override({}, "1Voltage"))).toBe(false);
      expect(ok(meterRealismSchema, override({}, ""))).toBe(false);
      expect(ok(meterRealismSchema, override({}, "Volt age"))).toBe(false);
    });

    it("only the values every JSON version defines are allowed", () => {
      expect(ok(meterRealismSchema, override({ location: "Roof" }))).toBe(
        false,
      );
      expect(ok(meterRealismSchema, override({ context: "Sample" }))).toBe(
        false,
      );
      expect(ok(meterRealismSchema, override({ phase: "L4" }))).toBe(false);
    });

    it("the value is a plain decimal string", () => {
      for (const value of ["1", "-1", "0.5", "-12.34"]) {
        expect(ok(meterRealismSchema, override({ value }))).toBe(true);
      }
      for (const value of ["1e3", ".5", "5.", "abc", "", 5]) {
        expect(ok(meterRealismSchema, override({ value }))).toBe(false);
      }
    });

    it("decimals are 0..10 and the unit 1..20 characters", () => {
      expect(ok(meterRealismSchema, override({ decimals: 10 }))).toBe(true);
      expect(ok(meterRealismSchema, override({ decimals: 11 }))).toBe(false);
      expect(ok(meterRealismSchema, override({ decimals: -1 }))).toBe(false);
      expect(ok(meterRealismSchema, override({ unit: "" }))).toBe(false);
      expect(ok(meterRealismSchema, override({ unit: "x".repeat(21) }))).toBe(
        false,
      );
    });

    it("refuses unknown keys in set", () => {
      expect(ok(meterRealismSchema, override({ nope: 1 }))).toBe(false);
    });

    it("allows at most 100 overrides", () => {
      const list = (n: number) =>
        Array.from({ length: n }, () => ({ measurand: "Voltage", set: {} }));
      expect(ok(meterRealismSchema, { sampledValues: list(100) })).toBe(true);
      expect(ok(meterRealismSchema, { sampledValues: list(101) })).toBe(false);
    });
  });
});

describe("mainMeterSchema", () => {
  it("accepts the empty object", () => {
    expect(ok(mainMeterSchema, {})).toBe(true);
  });
  it("base load may be 0, but not negative", () => {
    expect(ok(mainMeterSchema, { baseLoadW: 0 })).toBe(true);
    expect(ok(mainMeterSchema, { baseLoadW: -1 })).toBe(false);
  });
  it("voltage is positive", () => {
    expect(ok(mainMeterSchema, { voltageV: 230 })).toBe(true);
    expect(ok(mainMeterSchema, { voltageV: 0 })).toBe(false);
  });
  it("phases are 1 or 3", () => {
    expect(ok(mainMeterSchema, { phases: 1 })).toBe(true);
    expect(ok(mainMeterSchema, { phases: 3 })).toBe(true);
    expect(ok(mainMeterSchema, { phases: 2 })).toBe(false);
  });
  it("refuses unknown keys", () => {
    expect(ok(mainMeterSchema, { baseLoad: 1 })).toBe(false);
  });
});

describe("powerSharingSchema", () => {
  it("needs a total power or a current limit", () => {
    const r = powerSharingSchema.safeParse({});
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues[0].message).toBe(
        "powerSharing needs totalPowerW or currentLimit",
      );
    }
    expect(ok(powerSharingSchema, { strategy: "equal" })).toBe(false);
  });
  it("a total power alone is enough", () => {
    expect(ok(powerSharingSchema, { totalPowerW: 10_000 })).toBe(true);
  });
  it("a current limit alone is enough", () => {
    expect(
      ok(powerSharingSchema, { currentLimit: { key: "MaxAmps", valueA: 32 } }),
    ).toBe(true);
  });
  it("the strategy is equal or active", () => {
    expect(ok(powerSharingSchema, { totalPowerW: 1, strategy: "active" })).toBe(
      true,
    );
    expect(ok(powerSharingSchema, { totalPowerW: 1, strategy: "random" })).toBe(
      false,
    );
  });
  it("the total is positive", () => {
    expect(ok(powerSharingSchema, { totalPowerW: 0 })).toBe(false);
  });
  it("the current limit needs a key of 1..50 characters and a positive current", () => {
    expect(
      ok(powerSharingSchema, { currentLimit: { key: "", valueA: 32 } }),
    ).toBe(false);
    expect(
      ok(powerSharingSchema, {
        currentLimit: { key: "k".repeat(51), valueA: 32 },
      }),
    ).toBe(false);
    expect(
      ok(powerSharingSchema, { currentLimit: { key: "k", valueA: 0 } }),
    ).toBe(false);
    expect(
      ok(powerSharingSchema, {
        currentLimit: { key: "k", valueA: 16, voltageV: 230, phases: 3 },
      }),
    ).toBe(true);
  });
  it("refuses unknown keys", () => {
    expect(ok(powerSharingSchema, { totalPowerW: 1, extra: 1 })).toBe(false);
  });
});
