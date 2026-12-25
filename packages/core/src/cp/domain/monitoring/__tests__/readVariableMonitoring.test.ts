import { describe, expect, it } from "vitest";
import { MonitoringStore } from "../MonitoringStore";
import { DEFAULT_MONITOR_CATALOG } from "../monitorCatalog";
import { readVariableMonitoring } from "../readVariableMonitoring";

const draft = {
  type: "UpperThreshold",
  severity: 5,
  value: 50,
  component: { name: "OCPPCommCtrlr" },
  variable: { name: "HeartbeatInterval" },
  valueKey: "HeartbeatInterval",
  valueType: { numeric: true, min: 0, max: 100 },
} as const;

describe("readVariableMonitoring (#1156)", () => {
  it("lists the station's own monitors, level and base, by id", () => {
    const store = new MonitoringStore(DEFAULT_MONITOR_CATALOG);
    store.initialize([], undefined);
    store.install(draft);
    store.setMonitoringLevel(4);

    const snapshot = readVariableMonitoring(store, true);

    expect(snapshot.supported).toBe(true);
    expect(snapshot.level).toBe(4);
    expect(snapshot.base).toBe("All");
    const ids = snapshot.monitors.map((m) => m.id);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    expect(snapshot.monitors.some((m) => m.origin === "CustomMonitor")).toBe(
      true,
    );
    expect(snapshot.monitors.length).toBe(DEFAULT_MONITOR_CATALOG.length + 1);
  });

  it("reflects a cleared monitor and a new base", () => {
    const store = new MonitoringStore(DEFAULT_MONITOR_CATALOG);
    store.initialize([], undefined);
    store.applyMonitoringBase("HardWiredOnly");
    const snapshot = readVariableMonitoring(store, true);
    expect(snapshot.base).toBe("HardWiredOnly");
    expect(
      snapshot.monitors.every((m) => m.origin === "HardWiredMonitor"),
    ).toBe(true);
  });

  it("is empty and unsupported on a 1.6 station", () => {
    const store = new MonitoringStore(DEFAULT_MONITOR_CATALOG);
    store.initialize([], undefined);
    expect(readVariableMonitoring(store, false)).toEqual({
      supported: false,
      level: 9,
      base: "All",
      monitors: [],
    });
  });
});
