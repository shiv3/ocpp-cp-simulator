import { describe, expect, it } from "vitest";

import {
  MAX_MONITOR_SEVERITY,
  MIN_MONITOR_SEVERITY,
  MIN_PERIODIC_INTERVAL_SECONDS,
  SUPPORTED_MONITOR_TYPES,
  isAlertMonitorType,
  isPeriodicMonitorType,
  isTargetDeltaMonitorType,
  isValidMonitorSeverity,
  monitorBehaviour,
  parseSupportedMonitorType,
  sameMonitorTarget,
} from "../VariableMonitor";

describe("parseSupportedMonitorType", () => {
  it("accepts every supported name and nothing else", () => {
    for (const t of SUPPORTED_MONITOR_TYPES) {
      expect(parseSupportedMonitorType(t)).toBe(t);
    }
    expect(parseSupportedMonitorType("upperthreshold")).toBeNull();
    expect(parseSupportedMonitorType("")).toBeNull();
    expect(parseSupportedMonitorType("Hysteresis")).toBeNull();
  });
});

// 2.0.1 N07.FR.02/11/12/14 (threshold alert and clear), N07.FR.18/19 (Delta),
// N08 (Periodic).
describe("monitorBehaviour", () => {
  it("classifies each monitor type", () => {
    expect(monitorBehaviour("UpperThreshold")).toBe("alert");
    expect(monitorBehaviour("LowerThreshold")).toBe("alert");
    expect(monitorBehaviour("TargetDelta")).toBe("alert");
    expect(monitorBehaviour("TargetDeltaRelative")).toBe("alert");
    expect(monitorBehaviour("Delta")).toBe("delta");
    expect(monitorBehaviour("Periodic")).toBe("periodic");
    expect(monitorBehaviour("PeriodicClockAligned")).toBe("periodic");
  });

  it("derives the predicates from the behaviour", () => {
    expect(isAlertMonitorType("UpperThreshold")).toBe(true);
    expect(isAlertMonitorType("Delta")).toBe(false);
    expect(isAlertMonitorType("Periodic")).toBe(false);
    expect(isPeriodicMonitorType("Periodic")).toBe(true);
    expect(isPeriodicMonitorType("PeriodicClockAligned")).toBe(true);
    expect(isPeriodicMonitorType("LowerThreshold")).toBe(false);
    expect(isTargetDeltaMonitorType("TargetDelta")).toBe(true);
    expect(isTargetDeltaMonitorType("TargetDeltaRelative")).toBe(true);
    expect(isTargetDeltaMonitorType("UpperThreshold")).toBe(false);
  });

  it("covers every supported type with exactly one behaviour", () => {
    for (const t of SUPPORTED_MONITOR_TYPES) {
      expect(["alert", "delta", "periodic"]).toContain(monitorBehaviour(t));
    }
  });
});

// 2.0.1 Part 2 SetVariableMonitoringRequest: severity 0 (Danger) to 9 (Debug).
describe("isValidMonitorSeverity", () => {
  it("accepts the 0..9 range inclusive", () => {
    expect(MIN_MONITOR_SEVERITY).toBe(0);
    expect(MAX_MONITOR_SEVERITY).toBe(9);
    expect(isValidMonitorSeverity(0)).toBe(true);
    expect(isValidMonitorSeverity(9)).toBe(true);
    expect(isValidMonitorSeverity(5)).toBe(true);
  });

  it("refuses out-of-range and non-integer severities", () => {
    expect(isValidMonitorSeverity(-1)).toBe(false);
    expect(isValidMonitorSeverity(10)).toBe(false);
    expect(isValidMonitorSeverity(2.5)).toBe(false);
    expect(isValidMonitorSeverity(Number.NaN)).toBe(false);
  });
});

it("keeps a periodic interval from being zero", () => {
  expect(MIN_PERIODIC_INTERVAL_SECONDS).toBeGreaterThanOrEqual(1);
});

describe("sameMonitorTarget", () => {
  const base = {
    component: { name: "Connector", evse: { id: 1, connectorId: 1 } },
    variable: { name: "AvailabilityState" },
  };

  it("is true for an identical addressing", () => {
    expect(
      sameMonitorTarget(base, {
        component: { name: "Connector", evse: { id: 1, connectorId: 1 } },
        variable: { name: "AvailabilityState" },
      }),
    ).toBe(true);
  });

  it.each([
    [
      "component name",
      { ...base, component: { ...base.component, name: "EVSE" } },
    ],
    [
      "component instance",
      { ...base, component: { ...base.component, instance: "a" } },
    ],
    [
      "evse id",
      {
        ...base,
        component: { name: "Connector", evse: { id: 2, connectorId: 1 } },
      },
    ],
    [
      "connector id",
      {
        ...base,
        component: { name: "Connector", evse: { id: 1, connectorId: 2 } },
      },
    ],
    ["no evse", { ...base, component: { name: "Connector" } }],
    ["variable name", { ...base, variable: { name: "Power" } }],
    [
      "variable instance",
      { ...base, variable: { name: "AvailabilityState", instance: "x" } },
    ],
  ])("is false when the %s differs", (_label, other) => {
    expect(sameMonitorTarget(base, other)).toBe(false);
  });
});
