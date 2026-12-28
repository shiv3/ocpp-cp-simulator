import { afterEach, describe, expect, it } from "bun:test";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { startMockCsms, type MockCsms } from "./mockCsms";
import { stationFor } from "./stationHarness";

/**
 * Lots 6 and 8 of the migration to ocpp-ts: on 2.0.1 and 2.1 the SDK applies
 * the identity rule of OCPP 2.x (no ':', at most 48 characters). The opener
 * asks its verdict before any socket (open-ocpp-stack/ocpp-ts#485): a station
 * that breaks it opens no connection, sends nothing and does not retry, since
 * every attempt would be refused alike. 1.6 has no such rule.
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
      it(`${version} refuses ${id.length > 48 ? "a 49-character id" : "an id with ':'"} before any socket, with no reconnect`, async () => {
        const csms = startMockCsms();
        cleanups.push(() => csms.stop());
        const disconnected: Array<{ code: number; reason: string }> = [];
        const cp = stationFor(csms, id, version);
        cleanups.push(() => cp.disconnect());
        cp.events.on("disconnected", (ev) => disconnected.push(ev));
        cp.connect();
        await pause(100);
        // The caller hears of it at once, as of a failed attempt (the CLI's
        // connect() would otherwise wait out its 30 s timeout).
        expect(disconnected).toEqual([
          { code: 1006, reason: "Invalid station identity" },
        ]);
        await pause(2_400);
        expect(disconnected).toHaveLength(1);
        expect(csms.openCount()).toBe(0);
        expect(csms.received).toEqual([]);
        expect(cp.isOnline()).toBe(false);
      }, 10_000);
    }
  }

  // The refusal is reported a turn later; a disconnect in between ends the
  // attempt, and the station hears of no close it already asked for.
  it("OCPP-2.0.1 reports no refusal for an attempt disconnected first", async () => {
    const csms = startMockCsms();
    cleanups.push(() => csms.stop());
    const disconnected: Array<{ code: number; reason: string }> = [];
    const cp = stationFor(csms, "CP:COLON", "OCPP-2.0.1");
    cleanups.push(() => cp.disconnect());
    cp.events.on("disconnected", (ev) => disconnected.push(ev));
    cp.connect();
    cp.disconnect();
    await pause(100);
    expect(disconnected).not.toContainEqual({
      code: 1006,
      reason: "Invalid station identity",
    });
    expect(csms.openCount()).toBe(0);
  }, 10_000);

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
