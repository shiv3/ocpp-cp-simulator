import { afterEach, describe, expect, it } from "vitest";
import type { ChargePoint } from "../../../../../domain/charge-point/ChargePoint";
import { makeChargePoint } from "../../../../../domain/charge-point/__tests__/chargePointFixtures";
import type { Logger } from "../../../../../shared/Logger";
import { ChangeConfigurationHandler } from "../OtherCallHandlers";

const stations: ChargePoint[] = [];
afterEach(() => {
  for (const s of stations.splice(0)) s.dispose();
});

function station(): ChargePoint {
  const cp = makeChargePoint({ ocppVersion: "OCPP-1.6J" });
  stations.push(cp);
  return cp;
}

function change(cp: ChargePoint, key: string, value: string): string {
  const answer = new ChangeConfigurationHandler().handle({ key, value }, {
    chargePoint: cp,
    logger: { info() {} } as unknown as Logger,
  } as never) as { status: string };
  return answer.status;
}

// OCPP 1.6 §9.1: these keys are of type integer; §5.3 lets the Charge Point
// answer Rejected for a value it cannot take. A negative interval, count or
// timeout means nothing, and "" / "0x10" / "1e3" are not integers.
describe("ChangeConfiguration of an integer key (OCPP 1.6)", () => {
  const nonNegative = [
    "HeartbeatInterval",
    "ConnectionTimeOut",
    "MeterValueSampleInterval",
    "TransactionMessageAttempts",
    "TransactionMessageRetryInterval",
    "ResetRetries",
    "MinimumStatusDuration",
    "LightIntensity",
    "MaxEnergyOnInvalidId",
  ];

  it.each(["", " ", "0x10", "1e3", "1.0", "12abc", "Infinity"])(
    "rejects the non-integer %j and keeps the value",
    (raw) => {
      const cp = station();
      const before = cp.configuration.getInteger("HeartbeatInterval");
      expect(change(cp, "HeartbeatInterval", raw)).toBe("Rejected");
      expect(cp.configuration.getInteger("HeartbeatInterval")).toBe(before);
    },
  );

  it.each(nonNegative)("rejects a negative %s", (key) => {
    const cp = station();
    const before = cp.configuration.getInteger(key);
    expect(change(cp, key, "-5")).toBe("Rejected");
    expect(cp.configuration.getInteger(key)).toBe(before);
  });

  it.each(nonNegative.filter((k) => k !== "LightIntensity"))(
    "still accepts 0 and a positive %s",
    (key) => {
      const cp = station();
      expect(change(cp, key, "0")).toBe("Accepted");
      expect(change(cp, key, "120")).toBe("Accepted");
      expect(cp.configuration.getInteger(key)).toBe(120);
    },
  );

  it("accepts a value with surrounding spaces or a plus sign", () => {
    const cp = station();
    expect(change(cp, "HeartbeatInterval", " 60 ")).toBe("Accepted");
    expect(cp.configuration.getInteger("HeartbeatInterval")).toBe(60);
    expect(change(cp, "HeartbeatInterval", "+90")).toBe("Accepted");
    expect(cp.configuration.getInteger("HeartbeatInterval")).toBe(90);
  });

  it("LightIntensity is a percentage: 0..100", () => {
    const cp = station();
    expect(change(cp, "LightIntensity", "0")).toBe("Accepted");
    expect(change(cp, "LightIntensity", "100")).toBe("Accepted");
    expect(change(cp, "LightIntensity", "101")).toBe("Rejected");
    expect(cp.configuration.getInteger("LightIntensity")).toBe(100);
  });
});

// OCPP 1.6 §3.16.4: a measurand list with a measurand the Charge Point does
// not support is Rejected and nothing changes. §9.1 *MaxLength: the maximum
// number of items in the list.
describe("ChangeConfiguration of a measurand list (OCPP 1.6)", () => {
  const lists = [
    "MeterValuesSampledData",
    "MeterValuesAlignedData",
    "StopTxnSampledData",
    "StopTxnAlignedData",
  ];

  it.each(lists)("rejects an unknown measurand in %s", (key) => {
    const cp = station();
    const before = cp.configuration.getArray(key);
    expect(change(cp, key, "Energy.Active.Import.Register,Bogus")).toBe(
      "Rejected",
    );
    expect(cp.configuration.getArray(key)).toEqual(before);
  });

  it.each(lists)("accepts 1.6 measurands in %s", (key) => {
    const cp = station();
    expect(change(cp, key, "Energy.Active.Import.Register, Voltage,SoC")).toBe(
      "Accepted",
    );
    expect(cp.configuration.getArray(key)).toEqual([
      "Energy.Active.Import.Register",
      "Voltage",
      "SoC",
    ]);
    expect(change(cp, key, "")).toBe("Accepted");
    expect(cp.configuration.getArray(key)).toEqual([]);
  });

  it("rejects a phase-qualified entry the station does not support", () => {
    // The station reports every phase it measures for a configured
    // measurand (§3.14.3); it has no per-entry phase selection.
    const cp = station();
    expect(change(cp, "MeterValuesSampledData", "Voltage.L1")).toBe("Rejected");
  });

  it.each(lists)("rejects more entries than %sMaxLength", (key) => {
    const cp = station();
    const max = cp.configuration.getInteger(`${key}MaxLength`) ?? 0;
    expect(max).toBeGreaterThan(0);
    const all = [
      "Energy.Active.Import.Register",
      "Energy.Active.Export.Register",
      "Energy.Active.Import.Interval",
      "Energy.Active.Export.Interval",
      "Power.Active.Import",
      "Power.Active.Export",
      "Power.Offered",
      "Current.Import",
      "Current.Export",
      "Current.Offered",
      "Voltage",
    ];
    expect(change(cp, key, all.slice(0, max).join(","))).toBe("Accepted");
    expect(change(cp, key, all.slice(0, max + 1).join(","))).toBe("Rejected");
    expect(cp.configuration.getArray(key)).toHaveLength(max);
  });
});

// OCPP 1.6 §9.1.7: per connector one of NotApplicable, Unknown, RST, RTS,
// SRT, STR, TRS, TSR, optionally prefixed with the connector number.
describe("ChangeConfiguration of ConnectorPhaseRotation (OCPP 1.6)", () => {
  it("accepts the listed values, with or without a connector index", () => {
    const cp = station();
    expect(change(cp, "ConnectorPhaseRotation", "1.RST")).toBe("Accepted");
    expect(change(cp, "ConnectorPhaseRotation", "NotApplicable")).toBe(
      "Accepted",
    );
  });

  it("rejects anything else", () => {
    const cp = station();
    expect(change(cp, "ConnectorPhaseRotation", "xx")).toBe("Rejected");
    expect(change(cp, "ConnectorPhaseRotation", "1.ABC")).toBe("Rejected");
    expect(cp.configuration.getArray("ConnectorPhaseRotation")).toEqual([
      "NotApplicable",
    ]);
  });

  it("rejects more entries than ConnectorPhaseRotationMaxLength", () => {
    const cp = station();
    expect(cp.configuration.getInteger("ConnectorPhaseRotationMaxLength")).toBe(
      1,
    );
    expect(change(cp, "ConnectorPhaseRotation", "0.RST,1.RST")).toBe(
      "Rejected",
    );
  });
});
