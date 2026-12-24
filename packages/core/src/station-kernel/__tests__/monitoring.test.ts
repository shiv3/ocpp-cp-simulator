import { describe, expect, it } from "vitest";
import {
  allocateMonitorId,
  dropMonitor,
  monitorById,
  monitoringBase,
  monitoringLevel,
  monitorsOf,
  putMonitor,
  restoreMonitors,
  setMonitoringBase,
  setMonitoringLevel,
  type MonitorValue,
} from "../monitoring";
import { MAX_MONITOR_SEVERITY } from "../../cp/domain/monitoring/VariableMonitor";
import { DEFAULT_MONITORING_LEVEL } from "../monitoring";

const mon = (id: number, over: Partial<MonitorValue> = {}): MonitorValue => ({
  id,
  type: "UpperThreshold",
  severity: 5,
  value: 1,
  transaction: false,
  component: { name: "C" },
  variable: { name: "V" },
  valueKey: "K",
  origin: "CustomMonitor",
  ...over,
});

describe("monitoring slice", () => {
  it("is absent while nothing differs, and defaults match the domain", () => {
    expect(DEFAULT_MONITORING_LEVEL).toBe(MAX_MONITOR_SEVERITY);
    expect(monitoringLevel(undefined)).toBe(9);
    expect(monitoringBase(undefined)).toBe("All");
    expect(setMonitoringLevel(undefined, 9)).toBeUndefined();
    expect(setMonitoringBase(undefined, "All")).toBeUndefined();
    expect(dropMonitor(putMonitor(undefined, mon(1)), 1)).toBeUndefined();
  });

  it("keeps the monitors in the order they were put in, ids not ascending", () => {
    let s = putMonitor(undefined, mon(20));
    s = putMonitor(s, mon(3));
    s = putMonitor(s, mon(100));
    s = putMonitor(s, mon(3, { value: 2 }));
    expect(monitorsOf(s).map((m) => m.id)).toEqual([20, 3, 100]);
    expect(monitorById(s, 3)?.value).toBe(2);
    expect(monitorsOf(JSON.parse(JSON.stringify(s))).map((m) => m.id)).toEqual([
      20, 3, 100,
    ]);
  });

  it("allocates ids that skip catalog ids and installed ones", () => {
    const catalog = new Set([1, 2]);
    const a = allocateMonitorId(undefined, catalog);
    expect(a.id).toBe(3);
    const s = putMonitor(a.next, mon(4));
    const b = allocateMonitorId(s, catalog);
    expect(b.id).toBe(5);
    expect(allocateMonitorId(b.next, catalog).id).toBe(6);
  });

  it("restores monitors and resumes the ids after the highest custom one", () => {
    const s = restoreMonitors(
      undefined,
      [mon(7), mon(2, { origin: "HardWiredMonitor" })],
      new Set([2]),
    );
    expect(monitorsOf(s).map((m) => m.id)).toEqual([7, 2]);
    expect(allocateMonitorId(s, new Set([2])).id).toBe(8);
  });

  it("holds the level and the base, and does not change its input", () => {
    const s = setMonitoringBase(
      setMonitoringLevel(undefined, 3),
      "HardWiredOnly",
    );
    expect(s).toEqual({ level: 3, base: "HardWiredOnly" });
    const copy = JSON.stringify(s);
    putMonitor(s, mon(1));
    expect(JSON.stringify(s)).toBe(copy);
  });
});
