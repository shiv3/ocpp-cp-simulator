import { afterEach, describe, expect, it } from "vitest";
import type { ChargePoint } from "../ChargePoint";
import { makeChargePoint } from "./chargePointFixtures";

const stations: ChargePoint[] = [];
afterEach(() => {
  for (const s of stations.splice(0)) s.dispose();
});

describe("the power state of a station", () => {
  it("is the power slice of its document while it is off, and gone once on again with nothing pending", () => {
    const cp = makeChargePoint({ connectorCount: 1 });
    stations.push(cp);
    expect(cp.stationDocument.power).toBeUndefined();
    const record = cp.powerLoss({ restoreAfterMs: 60_000 });
    expect(cp.stationDocument.power?.loss?.at).toBe(record.at.getTime());
    expect(cp.stationDocument.power?.restoreOptions).toEqual({});
    expect(JSON.parse(JSON.stringify(cp.stationDocument))).toEqual(
      cp.stationDocument,
    );
    cp.restorePower();
    expect(cp.stationDocument.power).toBeUndefined();
  });

  it("is not kept by a new station of the same id", () => {
    const first = makeChargePoint({ connectorCount: 1 });
    stations.push(first);
    first.powerLoss();
    const second = makeChargePoint({ connectorCount: 1 });
    stations.push(second);
    expect(second.stationDocument.power).toBeUndefined();
  });
});
