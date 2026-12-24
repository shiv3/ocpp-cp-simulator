import { afterEach, describe, expect, it } from "vitest";
import type { ChargePoint } from "../ChargePoint";
import { makeChargePoint } from "./chargePointFixtures";

const stations: ChargePoint[] = [];
afterEach(() => {
  for (const s of stations.splice(0)) s.dispose();
});

const KEY = "correct-horse-battery-staple";

describe("the snapshot of a station", () => {
  it("is the envelope around the station document, and plain JSON", () => {
    const cp = makeChargePoint({ connectorCount: 1 });
    stations.push(cp);
    const s = cp.snapshot();
    expect(s.schema).toBe(1);
    expect(s.protocol.version).toBe(cp.ocppVersion);
    expect(s.station).toEqual(cp.stationDocument);
    expect(s.withheld).toEqual([]);
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
  });

  it("keeps the AuthorizationKey out by default, names it, and takes it only when asked", () => {
    const cp = makeChargePoint({ connectorCount: 1 });
    stations.push(cp);
    expect(cp.configuration.applyChange("AuthorizationKey", KEY)).toBe(
      "Accepted",
    );
    expect(cp.stationDocument.variables?.byKey["~AuthorizationKey"]).toEqual({
      actual: KEY,
    });
    const plain = cp.snapshot();
    expect(JSON.stringify(plain)).not.toContain(KEY);
    expect(plain.withheld).toEqual(["variables.AuthorizationKey"]);
    const full = cp.snapshot(true);
    expect(full.station.variables?.byKey["~AuthorizationKey"]).toEqual({
      actual: KEY,
    });
    expect(full.withheld).toEqual([]);
  });

  it("leaves a value the station derived at run time out", () => {
    const cp = makeChargePoint({ connectorCount: 1 });
    stations.push(cp);
    expect(cp.configuration.applyChange("HeartbeatInterval", "120")).toBe(
      "Accepted",
    );
    expect(cp.configuration.setRuntimeValue("HeartbeatInterval", 300)).toBe(
      true,
    );
    expect(cp.configuration.getInteger("HeartbeatInterval")).toBe(300);
    expect(cp.stationDocument.variables?.byKey["~HeartbeatInterval"]).toEqual({
      actual: 120,
      derived: 300,
    });
    expect(
      cp.snapshot().station.variables?.byKey["~HeartbeatInterval"],
    ).toEqual({ actual: 120 });
  });

  it("carries each connector as its runtime row stores it, plus the error fields", () => {
    const cp = makeChargePoint({ connectorCount: 2 });
    stations.push(cp);
    const connector = cp.connectors.get(1)!;
    connector.meterValue = 1234;
    connector.errorInfo = "overheated";
    const part = cp.snapshot().connectors;
    expect(part?.v).toBe(1);
    const data = part?.data as Record<
      string,
      {
        runtime: { status: string; meterValueWh: number; facts: unknown };
        error: { errorInfo: string | null };
      }
    >;
    expect(Object.keys(data)).toEqual(["1", "2"]);
    expect(data["1"].runtime.meterValueWh).toBe(1234);
    expect(data["1"].runtime.facts).toEqual(
      JSON.parse(JSON.stringify(connector.snapshotRuntime().facts)),
    );
    expect(data["1"].error.errorInfo).toBe("overheated");
    expect(data["2"].error.errorInfo).toBeNull();
    expect(JSON.parse(JSON.stringify(part))).toEqual(part);
  });

  it("carries the engine state as it is persisted, and nothing of the live engine", () => {
    const cp = makeChargePoint({ connectorCount: 1 });
    stations.push(cp);
    const part = cp.snapshot().engine;
    expect(part).toEqual({ v: 1, data: cp.engine.persistable() });
    expect((part?.data as { schema: number }).schema).toBe(1);
    expect(JSON.parse(JSON.stringify(part))).toEqual(part);
  });

  it("has an empty outbox for a station that is not waiting to deliver anything", () => {
    const cp = makeChargePoint({ connectorCount: 1 });
    stations.push(cp);
    expect(cp.snapshot().outbox).toEqual({ v: 1, data: [] });
  });

  it("has no protocol state: the session ids are the connector's, the rest is in flight", () => {
    const cp = makeChargePoint({ connectorCount: 1 });
    stations.push(cp);
    expect(cp.snapshot().protocol.state).toBeNull();
  });
});
