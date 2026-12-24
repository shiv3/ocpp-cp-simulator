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
});
