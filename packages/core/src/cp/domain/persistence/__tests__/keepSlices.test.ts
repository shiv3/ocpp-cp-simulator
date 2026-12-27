import { afterEach, describe, expect, it } from "vitest";
import type { ChargePoint } from "../../charge-point/ChargePoint";
import { makeChargePoint } from "../../charge-point/__tests__/chargePointFixtures";
import { continueConnectors } from "../continueConnectors";
import { planRestore } from "../restoreSnapshot";

const stations: ChargePoint[] = [];
afterEach(() => {
  for (const s of stations.splice(0)) s.dispose();
});

function station(): ChargePoint {
  const cp = makeChargePoint({ connectorCount: 2 });
  stations.push(cp);
  return cp;
}

const profile = (id: number, validTo?: string) => ({
  chargingProfileId: id,
  connectorId: 1,
  stackLevel: 1,
  chargingProfilePurpose: "TxDefaultProfile",
  chargingProfileKind: "Absolute",
  chargingRateUnit: "W",
  ...(validTo ? { validTo } : {}),
  chargingSchedulePeriods: [{ startPeriod: 0, limit: 3000 }],
});

describe("keepReservations and keepChargingProfiles", () => {
  it("are off by default: the slices are named as not restored", () => {
    const a = station();
    a.reservationManager.createReservation(
      1,
      new Date(Date.now() + 3_600_000),
      "TAG",
      undefined,
      5,
    );
    const file = JSON.parse(JSON.stringify(a.snapshot()));
    const plan = planRestore(file, a.ocppVersion);
    expect(plan.reservations).toBeUndefined();
    expect(plan.report.notRestored).toContain("reservations");
    const b = station();
    expect(continueConnectors(b, plan).notRestored).toContain("reservations");
    expect(b.reservationManager.getAllReservations()).toEqual([]);
  });

  it("put a reservation back with its deadline, and leave out one that has lapsed", () => {
    const a = station();
    const soon = new Date(Date.now() + 3_600_000);
    a.reservationManager.createReservation(1, soon, "TAG", undefined, 5);
    a.reservationManager.createReservation(
      2,
      new Date(Date.now() + 60_000),
      "TAG2",
      undefined,
      6,
    );
    const file = JSON.parse(JSON.stringify(a.snapshot()));
    // the second one lapses before the station that restores it runs
    file.station.reservations[1].expiresAt = Date.now() - 1;
    const plan = planRestore(file, a.ocppVersion, { keepReservations: true });
    const b = station();
    const report = continueConnectors(b, plan);
    expect(report.notRestored).not.toContain("reservations");
    const kept = b.reservationManager.getAllReservations();
    expect(kept.map((r) => r.reservationId)).toEqual([5]);
    expect(kept[0].expiryDate).toEqual(soon);
    expect(b.timers.isArmed("reservationExpiry:5")).toBe(true);
    expect(b.timers.isArmed("reservationExpiry:6")).toBe(false);
  });

  it("put charging profiles back, but not one that is over", () => {
    const a = station();
    const file = JSON.parse(JSON.stringify(a.snapshot()));
    file.station.chargingProfiles = {
      connectors: {
        "1": [profile(1), profile(2, "2000-01-01T00:00:00.000Z")],
      },
    };
    const plan = planRestore(file, a.ocppVersion, {
      keepChargingProfiles: true,
    });
    const b = station();
    const report = continueConnectors(b, plan);
    expect(report.notRestored).not.toContain("chargingProfiles");
    expect(
      b.getConnector(1)!.chargingProfiles.map((p) => p.chargingProfileId),
    ).toEqual([1]);
  });

  it("refuse a file whose reservations or profiles are not what they say", () => {
    const a = station();
    const file = JSON.parse(JSON.stringify(a.snapshot()));
    file.station.reservations = [{ reservationId: "x" }];
    expect(() =>
      planRestore(file, a.ocppVersion, { keepReservations: true }),
    ).toThrow();
    delete file.station.reservations;
    file.station.chargingProfiles = { station: [{ chargingProfileId: 1 }] };
    expect(() =>
      planRestore(file, a.ocppVersion, { keepChargingProfiles: true }),
    ).toThrow();
  });
});
