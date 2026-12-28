import { afterEach, describe, expect, it, vi } from "vitest";
import { createChargePoint } from "../../../infrastructure/charge-point/createChargePoint";
import { DefaultBootNotification } from "../../types/OcppTypes";
import type { Transaction } from "../../connector/Transaction";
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

  describe("TxProfile, schedules and layers", () => {
    afterEach(() => vi.useRealTimers());

    const T0 = new Date("2030-01-01T10:00:00.000Z");
    const open = (cp: ChargePoint, connectorId: number, startTime = T0) => {
      cp.getConnector(connectorId)!.transaction = {
        connectorId,
        tagId: "TAG",
        id: 77,
        cpTransactionId: "tx-77",
        startTime,
        stopTime: null,
        meterStart: 0,
        meterStop: null,
        meterSent: false,
      } as Transaction;
    };
    const value = (
      id: number,
      connectorId: number,
      extra: Record<string, unknown> = {},
    ) => ({
      chargingProfileId: id,
      connectorId,
      stackLevel: 1,
      chargingProfilePurpose: "TxProfile",
      chargingProfileKind: "Absolute",
      chargingRateUnit: "W",
      chargingSchedulePeriods: [{ startPeriod: 0, limit: 3000 }],
      ...extra,
    });
    const ids = (cp: ChargePoint, connectorId: number) =>
      cp
        .getConnector(connectorId)!
        .chargingProfiles.map((p) => p.chargingProfileId);
    const fileOf = (cp: ChargePoint, slice: object) => {
      const file = JSON.parse(JSON.stringify(cp.snapshot()));
      file.station.chargingProfiles = slice;
      return file;
    };

    it("a TxProfile is put back only on a connector whose session is restored (1.6)", () => {
      const a = station();
      const file = fileOf(a, {
        station: [
          value(1, 0, { chargingProfilePurpose: "ChargePointMaxProfile" }),
        ],
        connectors: {
          "1": [
            value(2, 1),
            value(3, 1, { chargingProfilePurpose: "TxDefaultProfile" }),
          ],
          "2": [value(4, 2)],
        },
      });
      const plan = planRestore(file, a.ocppVersion, {
        keepChargingProfiles: true,
      });
      // a session on connector 1 only
      const b = station();
      open(b, 1);
      const report = continueConnectors(b, plan);
      expect(ids(b, 1).sort()).toEqual([2, 3]);
      expect(ids(b, 2)).toEqual([]);
      expect(b.stationProfiles.all().map((p) => p.chargingProfileId)).toEqual([
        1,
      ]);
      expect(report.droppedProfiles).toBe(1);
      // no session at all (keepOpenSession off): no TxProfile, the rest stays
      const c = station();
      const none = continueConnectors(c, plan);
      expect(ids(c, 1)).toEqual([3]);
      expect(ids(c, 2)).toEqual([]);
      expect(none.droppedProfiles).toBe(2);
      expect(none.notRestored).not.toContain("chargingProfiles");
    });

    it("on a 2.x EVSE with two connectors: once, in the EVSE layer, seen by both, only with its session", () => {
      const make = () => {
        const cp = createChargePoint(
          "cp-evse",
          DefaultBootNotification,
          2,
          "ws://localhost:8080",
          null,
          null,
          null,
          {},
          [],
          "OCPP-2.0.1",
          { topology: { evses: [{ connectors: [{}, {}] }] } },
        );
        stations.push(cp);
        return cp;
      };
      const a = make();
      const file = fileOf(a, {
        station: [
          value(1, 0, { chargingProfilePurpose: "ChargingStationMaxProfile" }),
        ],
        connectors: {
          "1": [
            value(2, 1),
            value(3, 1, {
              chargingProfilePurpose: "TxDefaultProfile",
              stackLevel: 2,
            }),
          ],
        },
      });
      const plan = planRestore(file, a.ocppVersion, {
        keepChargingProfiles: true,
      });
      // the session of the EVSE runs on its second connector
      const b = make();
      open(b, 2);
      const report = continueConnectors(b, plan);
      expect(ids(b, 1).sort()).toEqual([2, 3]);
      // the sibling sees what the EVSE holds (the TxProfile of the running
      // session wins over the default)
      const now = new Date(T0.getTime() + 1000);
      for (const id of [1, 2]) {
        expect(
          b.getConnector(id)!.getActiveChargingProfile(now)?.chargingProfileId,
        ).toBe(2);
      }
      expect(report.droppedProfiles).toBe(0);
      // without a session the TxProfile is out, the default stays, once
      const c = make();
      const none = continueConnectors(c, plan);
      expect(ids(c, 1)).toEqual([3]);
      expect(none.droppedProfiles).toBe(1);
    });

    it("a Relative profile counts from the start of the restored transaction", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(T0.getTime() + 100_000));
      const schedule = {
        chargingProfileKind: "Relative",
        chargingSchedulePeriods: [
          { startPeriod: 0, limit: 7000 },
          { startPeriod: 300, limit: 3000 },
        ],
      };
      const a = station();
      open(a, 1);
      a.applyChargingProfile(
        value(2, 1, schedule) as never,
        "SetChargingProfile",
      );
      const file = fileOf(a, {
        connectors: { "1": [value(2, 1, schedule)] },
      });
      const b = station();
      open(b, 1);
      continueConnectors(
        b,
        planRestore(file, b.ocppVersion, { keepChargingProfiles: true }),
      );
      // in force before any tick, and the change comes after the restore
      for (const [offset, watts] of [
        [100, 7000],
        [299, 7000],
        [300, 3000],
        [900, 3000],
      ] as const) {
        vi.setSystemTime(new Date(T0.getTime() + offset * 1000));
        expect(a.getConnector(1)!.currentScheduleLimitWatts()).toBe(watts);
        expect(b.getConnector(1)!.currentScheduleLimitWatts()).toBe(watts);
      }
    });

    it("a Recurring profile keeps its anchor and its cycle", () => {
      vi.useFakeTimers();
      const start = "2029-12-31T08:00:00.000Z";
      const schedule = {
        chargingProfileKind: "Recurring",
        recurrencyKind: "Daily",
        startSchedule: start,
        chargingSchedulePeriods: [
          { startPeriod: 0, limit: 11000 },
          { startPeriod: 7200, limit: 4000 },
        ],
      };
      const a = station();
      open(a, 1);
      a.applyChargingProfile(
        value(2, 1, {
          ...schedule,
          chargingProfilePurpose: "TxDefaultProfile",
        }) as never,
        "SetChargingProfile",
      );
      const file = fileOf(a, {
        connectors: {
          "1": [
            value(2, 1, {
              ...schedule,
              chargingProfilePurpose: "TxDefaultProfile",
            }),
          ],
        },
      });
      const b = station();
      open(b, 1);
      continueConnectors(
        b,
        planRestore(file, b.ocppVersion, { keepChargingProfiles: true }),
      );
      // the cycle starts at 08:00 each day: 4000 W from 10:00 to 08:00 next day
      for (const iso of [
        "2030-01-01T08:30:00.000Z",
        "2030-01-01T10:00:01.000Z",
        "2030-01-01T23:59:00.000Z",
        "2030-01-02T07:59:00.000Z",
        "2030-01-02T08:00:01.000Z",
        "2030-01-02T10:00:01.000Z",
      ]) {
        vi.setSystemTime(new Date(iso));
        const want = a.getConnector(1)!.currentScheduleLimitWatts();
        expect(b.getConnector(1)!.currentScheduleLimitWatts()).toBe(want);
        expect(Number.isFinite(want)).toBe(true);
      }
    });

    it("counts what is left out: a lapsed reservation and a profile that is over", () => {
      const a = station();
      a.reservationManager.createReservation(
        1,
        new Date(Date.now() + 60_000),
        "TAG",
        undefined,
        5,
      );
      const file = fileOf(a, {
        connectors: {
          "1": [
            value(1, 1, {
              chargingProfilePurpose: "TxDefaultProfile",
              validTo: "2000-01-01T00:00:00.000Z",
            }),
          ],
        },
      });
      file.station.reservations[0].expiresAt = Date.now() - 1;
      const b = station();
      const report = continueConnectors(
        b,
        planRestore(file, b.ocppVersion, {
          keepReservations: true,
          keepChargingProfiles: true,
        }),
      );
      expect(report.lapsedReservations).toBe(1);
      expect(report.droppedProfiles).toBe(1);
    });
  });
});
