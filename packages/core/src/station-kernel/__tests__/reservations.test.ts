import { describe, expect, it } from "vitest";
import {
  dropReservation,
  lapsedReservations,
  normalizeReservations,
  refuseReservation,
  reservationAdmits,
  reservationById,
  reservationOnConnector,
  reservationsServed,
  storeReservation,
  type ReservationValue,
} from "../reservations";

const NOW = Date.parse("2026-12-24T10:00:00Z");

function reservation(over: Partial<ReservationValue> = {}): ReservationValue {
  return {
    reservationId: 1,
    connectorId: 1,
    expiresAt: NOW + 60_000,
    idTag: "TAG",
    createdAt: NOW,
    ...over,
  };
}

const request = (over = {}) => ({
  reservationId: 9,
  connectorId: 1,
  expiresAt: NOW + 1,
  shareAnyConnector: false,
  ...over,
});

describe("reservations slice", () => {
  it("is plain JSON and absent while the list is empty", () => {
    const list = storeReservation(undefined, reservation({ parentIdTag: "P" }));
    expect(JSON.parse(JSON.stringify(list))).toEqual(list);
    expect(normalizeReservations([])).toBeUndefined();
    expect(normalizeReservations(list)).toBe(list);
  });

  it("stores in place of the same id and otherwise at the end, and drops by id", () => {
    let list = storeReservation(undefined, reservation({ reservationId: 1 }));
    list = storeReservation(list, reservation({ reservationId: 2 }));
    list = storeReservation(
      list,
      reservation({ reservationId: 1, idTag: "B" }),
    );
    expect(list.map((r) => [r.reservationId, r.idTag])).toEqual([
      [1, "B"],
      [2, "TAG"],
    ]);
    const before = JSON.stringify(list);
    expect(dropReservation(list, 1).map((r) => r.reservationId)).toEqual([2]);
    expect(dropReservation(list, 7)).toEqual(list);
    expect(JSON.stringify(list)).toBe(before);
    expect(reservationById(list, 2)?.reservationId).toBe(2);
    expect(reservationById(undefined, 2)).toBeUndefined();
  });

  it("finds the reservation made for exactly one connector", () => {
    const list = [
      reservation({ reservationId: 1, connectorId: 0 }),
      reservation({ reservationId: 2, connectorId: 2 }),
    ];
    expect(reservationOnConnector(list, 2)?.reservationId).toBe(2);
    expect(reservationOnConnector(list, 0)?.reservationId).toBe(1);
    expect(reservationOnConnector(list, 1)).toBeUndefined();
  });

  it("lists what has lapsed at a time, in order", () => {
    const list = [
      reservation({ reservationId: 1, expiresAt: NOW }),
      reservation({ reservationId: 2, expiresAt: NOW + 5 }),
      reservation({ reservationId: 3, expiresAt: NOW - 1 }),
    ];
    expect(lapsedReservations(list, NOW).map((r) => r.reservationId)).toEqual([
      1, 3,
    ]);
    expect(lapsedReservations(undefined, NOW)).toEqual([]);
  });

  it("refuses a repeated id, a taken connector and an expiry that has passed, and says which", () => {
    const list = [reservation({ reservationId: 1, connectorId: 1 })];
    expect(refuseReservation(list, request({ reservationId: 1 }), NOW)).toEqual(
      {
        status: "Rejected",
        reason: "duplicate-id",
      },
    );
    expect(refuseReservation(list, request({ connectorId: 1 }), NOW)).toEqual({
      status: "Occupied",
      reason: "connector-reserved",
    });
    expect(
      refuseReservation(list, request({ connectorId: 2, expiresAt: NOW }), NOW),
    ).toEqual({ status: "Rejected", reason: "expiry-in-the-past" });
    expect(refuseReservation(list, request({ connectorId: 2 }), NOW)).toBe(
      undefined,
    );
  });

  it("lets connector-0 reservations share when asked, and never blocks a connector by connector 0", () => {
    const list = [reservation({ reservationId: 1, connectorId: 0 })];
    expect(
      refuseReservation(list, request({ connectorId: 0 }), NOW),
    ).toMatchObject({ status: "Occupied" });
    expect(
      refuseReservation(
        list,
        request({ connectorId: 0, shareAnyConnector: true }),
        NOW,
      ),
    ).toBeUndefined();
    expect(refuseReservation(list, request({ connectorId: 1 }), NOW)).toBe(
      undefined,
    );
  });

  it("admits the tag, its parent and the parent tag itself", () => {
    const r = reservation({ idTag: "A", parentIdTag: "P" });
    expect(reservationAdmits(r, "A")).toBe(true);
    expect(reservationAdmits(r, "P")).toBe(true);
    expect(reservationAdmits(r, "B", "P")).toBe(true);
    expect(reservationAdmits(r, "B", "Q")).toBe(false);
    expect(reservationAdmits(reservation({ idTag: "A" }), "B", "P")).toBe(
      false,
    );
  });
});

describe("reservationsServed", () => {
  const evses = (...types: string[][]) => types.map((t) => new Set(t));

  it("counts the smaller number when no type is asked for", () => {
    expect(reservationsServed([], evses([], []))).toBe(0);
    expect(reservationsServed([undefined], evses([], []))).toBe(1);
    expect(
      reservationsServed([undefined, undefined, undefined], evses([], [])),
    ).toBe(2);
  });

  it("moves an earlier reservation to make room for a type", () => {
    const two = evses(["CCS", "CHAdeMO"], ["CCS"]);
    expect(reservationsServed([undefined, "CCS", "CHAdeMO"], two)).toBe(2);
    expect(reservationsServed(["CCS", "CHAdeMO"], two)).toBe(2);
    expect(reservationsServed(["CHAdeMO", "CHAdeMO"], two)).toBe(1);
  });
});
