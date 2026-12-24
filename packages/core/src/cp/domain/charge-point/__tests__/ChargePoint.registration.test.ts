import { afterEach, describe, expect, it } from "vitest";
import type { BootState } from "../BootLifecycle";
import type { ChargePoint } from "../ChargePoint";
import { makeChargePoint } from "./chargePointFixtures";

/** The boot facts, as the boot lifecycle reaches them. */
function bootState(cp: ChargePoint): BootState {
  return (cp as unknown as { _parts: { bootState: BootState } })._parts
    .bootState;
}

const stations: ChargePoint[] = [];
afterEach(() => {
  for (const s of stations.splice(0)) s.dispose();
});

describe("the registration state of a station", () => {
  it("is the registration slice of its document, absent until something differs", () => {
    const cp = makeChargePoint({ connectorCount: 1 });
    stations.push(cp);
    expect(cp.stationDocument.registration).toBeUndefined();
    bootState(cp).bootAccepted = true;
    bootState(cp).bootReason = "Triggered";
    expect(cp.stationDocument.registration).toEqual({
      accepted: true,
      reason: "Triggered",
    });
    expect(JSON.parse(JSON.stringify(cp.stationDocument))).toEqual(
      cp.stationDocument,
    );
  });

  it("is not kept by a new station of the same id (it boots again)", () => {
    const first = makeChargePoint({ connectorCount: 1 });
    stations.push(first);
    bootState(first).bootAccepted = true;
    const second = makeChargePoint({ connectorCount: 1 });
    stations.push(second);
    expect(second.stationDocument.registration).toBeUndefined();
  });
});
