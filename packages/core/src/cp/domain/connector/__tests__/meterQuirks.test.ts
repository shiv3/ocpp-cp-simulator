import { describe, expect, it } from "vitest";

import {
  emptiesSample,
  isEmptiedContext,
  meterQuirksOf,
  meterQuirksProblem,
  withDecimalSeparator,
  type MeterQuirks,
} from "../meterQuirks";
import { measurandEnumFor, unknownMeasurands } from "../measurandEnum";

describe("meterQuirksProblem (#1133, #1134)", () => {
  it("allows the defaults on every version", () => {
    for (const v of [
      "OCPP-1.2",
      "OCPP-1.5",
      "OCPP-1.6J",
      "OCPP-1.6S",
      "OCPP-2.0.1",
      "OCPP-2.1",
    ]) {
      expect(meterQuirksProblem(v, {})).toBeNull();
    }
  });

  it("allows a decimal comma on OCPP 1.6 only, where SampledValue.value is a string", () => {
    expect(
      meterQuirksProblem("OCPP-1.6J", { meterValueDecimalSeparator: "," }),
    ).toBeNull();
    expect(
      meterQuirksProblem("OCPP-1.6S", { meterValueDecimalSeparator: "," }),
    ).toBeNull();
    expect(
      meterQuirksProblem("OCPP-2.0.1", { meterValueDecimalSeparator: "," }),
    ).toMatch(/1\.6 only/);
    expect(
      meterQuirksProblem("OCPP-2.1", { meterValueDecimalSeparator: "," }),
    ).toMatch(/1\.6 only/);
    expect(
      meterQuirksProblem("OCPP-2.0.1", { meterValueDecimalSeparator: "." }),
    ).toBeNull();
  });

  it("refuses emptied MeterValues where the dialect has no sampledValue list", () => {
    expect(meterQuirksProblem("OCPP-1.5", { emptyMeterValues: true })).toMatch(
      /not supported/,
    );
    expect(meterQuirksProblem("OCPP-1.2", { emptyMeterValues: true })).toMatch(
      /not supported/,
    );
    expect(
      meterQuirksProblem("OCPP-1.6J", { emptyMeterValues: true }),
    ).toBeNull();
    expect(
      meterQuirksProblem("OCPP-2.0.1", { emptyMeterValues: true }),
    ).toBeNull();
    expect(
      meterQuirksProblem("OCPP-1.5", { emptyMeterValues: false }),
    ).toBeNull();
  });
});

describe("meterQuirksOf", () => {
  it("defaults to the clean wire", () => {
    expect(meterQuirksOf("OCPP-1.6J", {})).toEqual({
      decimalSeparator: ".",
      emptyMeterValues: false,
    });
  });

  it("carries the options through and throws on a refused combination", () => {
    expect(
      meterQuirksOf("OCPP-1.6J", {
        meterValueDecimalSeparator: ",",
        emptyMeterValues: true,
      }),
    ).toEqual({ decimalSeparator: ",", emptyMeterValues: true });
    expect(() =>
      meterQuirksOf("OCPP-2.0.1", { meterValueDecimalSeparator: "," }),
    ).toThrow(/1\.6 only/);
  });
});

describe("withDecimalSeparator", () => {
  const samples = [
    { value: "112.5" },
    { value: "-3.25" },
    { value: "42" },
    { value: "" },
    { value: "1.5.2" },
    { value: "112.5", format: "SignedData" as const },
  ];

  it("returns the very same samples unless the separator is a comma", () => {
    expect(withDecimalSeparator(samples, ".")).toBe(samples);
    expect(withDecimalSeparator(samples, undefined)).toBe(samples);
  });

  it("spells plain decimals with a comma and leaves everything else alone", () => {
    expect(withDecimalSeparator(samples, ",").map((s) => s.value)).toEqual([
      "112,5",
      "-3,25",
      "42",
      "",
      "1.5.2",
      "112.5",
    ]);
  });

  it("does not mutate its input", () => {
    withDecimalSeparator(samples, ",");
    expect(samples[0].value).toBe("112.5");
  });
});

describe("emptiesSample", () => {
  const station = (
    emptyMeterValues: boolean,
  ): { meterQuirks: MeterQuirks } => ({
    meterQuirks: { decimalSeparator: ".", emptyMeterValues },
  });
  const running = { hasRunningTransaction: true };

  it("empties periodic and clock-aligned samples of a running transaction", () => {
    expect(emptiesSample(station(true), running, "Sample.Periodic")).toBe(true);
    expect(emptiesSample(station(true), running, "Sample.Clock")).toBe(true);
  });

  it("never empties trigger, begin, end or interruption samples", () => {
    for (const context of [
      "Trigger",
      "Transaction.Begin",
      "Transaction.End",
      "Interruption.Begin",
      "Interruption.End",
      "Other",
    ] as const) {
      expect(emptiesSample(station(true), running, context)).toBe(false);
      expect(isEmptiedContext(context)).toBe(false);
    }
  });

  it("needs the option and a running transaction", () => {
    expect(emptiesSample(station(false), running, "Sample.Periodic")).toBe(
      false,
    );
    expect(emptiesSample({}, running, "Sample.Periodic")).toBe(false);
    expect(
      emptiesSample(
        station(true),
        { hasRunningTransaction: false },
        "Sample.Periodic",
      ),
    ).toBe(false);
    expect(emptiesSample(station(true), undefined, "Sample.Periodic")).toBe(
      false,
    );
  });
});

// 2.0.1 / 2.1 Part 3 MeasurandEnumType; 1.6-only measurands are not members.
describe("measurandEnumFor / unknownMeasurands (#714)", () => {
  it("knows the common 2.x measurands", () => {
    for (const version of ["OCPP-2.0.1", "OCPP-2.1"]) {
      const allowed = measurandEnumFor(version);
      expect(allowed.has("Energy.Active.Import.Register")).toBe(true);
      expect(allowed.has("Power.Active.Import")).toBe(true);
      expect(allowed.has("SoC")).toBe(true);
    }
  });

  it("does not know the 1.6 measurands Temperature and RPM", () => {
    expect(
      unknownMeasurands(["Temperature", "RPM", "SoC"], "OCPP-2.0.1"),
    ).toEqual(["Temperature", "RPM"]);
  });

  it("reports nothing for a list of known measurands, and keeps the order of the unknown ones", () => {
    expect(unknownMeasurands(["SoC", "Voltage"], "OCPP-2.1")).toEqual([]);
    expect(unknownMeasurands(["B", "SoC", "A"], "OCPP-2.0.1")).toEqual([
      "B",
      "A",
    ]);
    expect(unknownMeasurands([], "OCPP-2.0.1")).toEqual([]);
  });
});
