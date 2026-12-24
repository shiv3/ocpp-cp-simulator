import { describe, expect, it } from "vitest";
import { StationState } from "../../services/StationState";
import { MonitoringStore, type MonitorDraft } from "../MonitoringStore";

const draft = (over: Partial<MonitorDraft> = {}): MonitorDraft => ({
  type: "UpperThreshold",
  severity: 5,
  value: 10,
  component: { name: "C" },
  variable: { name: "V" },
  valueKey: "K",
  valueType: { numeric: true },
  ...over,
});

describe("MonitoringStore as a window onto the station document", () => {
  it("keeps monitors, level and base in the monitoring slice only", () => {
    const station = new StationState();
    const store = new MonitoringStore([], station);
    expect(station.document().monitoring).toBeUndefined();
    const out = store.install(draft());
    expect(out.status).toBe("Accepted");
    store.setMonitoringLevel(4);
    store.applyMonitoringBase("HardWiredOnly");
    const slice = station.document().monitoring;
    expect(slice?.level).toBe(4);
    expect(slice?.base).toBe("HardWiredOnly");
    expect(store.list()).toEqual([]);
    expect(JSON.parse(JSON.stringify(station.document()))).toEqual(
      station.document(),
    );
  });

  it("lists by id while the document keeps insertion order", () => {
    const station = new StationState();
    const store = new MonitoringStore([], station);
    store.restore([{ ...draftMonitor(20) }, { ...draftMonitor(3) }]);
    expect(station.document().monitoring?.monitors?.map((m) => m.id)).toEqual([
      20, 3,
    ]);
    expect(store.list().map((m) => m.id)).toEqual([3, 20]);
    expect(store.install(draft({ severity: 6 }))).toMatchObject({
      status: "Accepted",
      monitor: { id: 21 },
    });
  });

  it("two windows on one state see the same monitors; a new station has none", () => {
    const station = new StationState();
    new MonitoringStore([], station).install(draft());
    expect(new MonitoringStore([], station).list()).toHaveLength(1);
    expect(new MonitoringStore([], new StationState()).list()).toHaveLength(0);
  });
});

function draftMonitor(id: number) {
  return {
    id,
    type: "UpperThreshold" as const,
    severity: 5,
    value: 1,
    transaction: false,
    component: { name: "C" },
    variable: { name: "V" },
    valueKey: "K",
    origin: "CustomMonitor" as const,
  };
}
