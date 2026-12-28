import { afterEach, describe, expect, it } from "bun:test";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { startMockCsms, type MockCsms } from "./mockCsms";
import { stationFor } from "./stationHarness";

/**
 * Lot 6 of the migration to ocpp-ts: on 2.0.1 and 2.1 the ocpp-ts session
 * applies the identity rule of OCPP 2.x (no ':', at most 48 characters). A
 * station that breaks it is refused at its first connection and does not
 * reconnect: every attempt would be refused alike. 1.6 has no such rule.
 */
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

function station(csms: MockCsms, id: string, version: string): ChargePoint {
  const cp = stationFor(csms, id, version);
  cleanups.push(() => cp.disconnect());
  cp.connect();
  return cp;
}

describe("the station id on an ocpp-ts session", () => {
  for (const version of ["OCPP-2.0.1", "OCPP-2.1"]) {
    for (const id of ["CP:COLON", `CP-${"x".repeat(46)}`]) {
      it(`${version} refuses ${id.length > 48 ? "a 49-character id" : "an id with ':'"} once, with no reconnect`, async () => {
        const csms = startMockCsms();
        cleanups.push(() => csms.stop());
        station(csms, id, version);
        await pause(2_500);
        // One connection; the station's BootNotification, written at the
        // open, may precede the refusal, and nothing follows it.
        expect(csms.openCount()).toBe(1);
        expect(csms.received.length).toBeLessThanOrEqual(1);
      }, 10_000);
    }
  }

  it("OCPP-1.6J keeps such an id", async () => {
    const csms = startMockCsms();
    cleanups.push(() => csms.stop());
    station(csms, "CP:COLON", "OCPP-1.6J");
    await csms.waitForCall("BootNotification");
  }, 10_000);

  it("a 48-character id is valid on 2.0.1", async () => {
    const csms = startMockCsms();
    cleanups.push(() => csms.stop());
    station(csms, `CP-${"x".repeat(45)}`, "OCPP-2.0.1");
    await csms.waitForCall("BootNotification");
  }, 10_000);
});
