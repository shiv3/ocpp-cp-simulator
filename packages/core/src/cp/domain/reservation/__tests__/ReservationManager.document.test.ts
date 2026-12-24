import { describe, expect, it } from "vitest";
import { VirtualClock } from "../../../shared/clock";
import { Logger } from "../../../shared/Logger";
import { StationState } from "../../services/StationState";
import { StationTimers } from "../../services/StationTimers";
import { ReservationManager } from "../Reservation";
import { makeChargePoint } from "../../charge-point/__tests__/chargePointFixtures";

const START = Date.parse("2026-12-24T10:00:00Z");

function build() {
  const clock = new VirtualClock({ start: START });
  const state = new StationState();
  const timers = new StationTimers(clock, state);
  const expired: number[] = [];
  const manager = new ReservationManager(
    new Logger(),
    (connectorId) => expired.push(connectorId),
    clock,
    timers,
    state,
  );
  return { clock, state, manager, expired };
}

describe("ReservationManager as a window onto the station document", () => {
  it("keeps the list in the slice, as epoch milliseconds, and nowhere else", () => {
    const { state, manager } = build();
    expect(state.document().reservations).toBeUndefined();
    manager.createReservation(1, new Date(START + 60_000), "TAG", "PARENT", 7);
    expect(state.document().reservations).toEqual([
      {
        reservationId: 7,
        connectorId: 1,
        expiresAt: START + 60_000,
        idTag: "TAG",
        parentIdTag: "PARENT",
        createdAt: START,
      },
    ]);
    expect(manager.getReservation(7)?.expiryDate).toEqual(
      new Date(START + 60_000),
    );
    expect(JSON.parse(JSON.stringify(state.document())) as unknown).toEqual(
      state.document(),
    );
    // The expiry deadline is in the same document.
    expect(Object.keys(state.document().timers?.deadlines ?? {})).toContain(
      "reservationExpiry:7",
    );

    // A manager on the same state sees the same reservation.
    expect(
      new ReservationManager(
        new Logger(),
        undefined,
        undefined,
        undefined,
        state,
      ).getReservation(7)?.idTag,
    ).toBe("TAG");

    expect(manager.cancelReservation(7)).toBe(true);
    expect(state.document().reservations).toBeUndefined();
  });

  it("keeps the connector type a reservation asks for", () => {
    const { state, manager } = build();
    const expiry = new Date(START + 60_000);
    manager.createReservation(0, expiry, "TAG", undefined, 1, {
      connectorType: "cCCS2",
    });
    expect(state.document().reservations).toMatchObject([
      { connectorId: 0, connectorType: "cCCS2" },
    ]);
    expect(manager.getReservation(1)?.connectorType).toBe("cCCS2");
    // No connector of this station is known to have the type.
    expect(manager.reservationFor(1, "TAG")).toBeUndefined();
  });

  it("drops a lapsed reservation from the slice and tells the owner", async () => {
    const { clock, state, manager, expired } = build();
    manager.createReservation(2, new Date(START + 1000), "TAG", undefined, 1);
    await clock.advanceBy(1500);
    expect(expired).toEqual([2]);
    expect(state.document().reservations).toBeUndefined();
  });

  it("puts a replaced reservation back at the end when its replacement is refused", () => {
    const { state, manager } = build();
    manager.createReservation(1, new Date(START + 9000), "A", undefined, 1);
    manager.createReservation(2, new Date(START + 9000), "B", undefined, 2);
    const status = manager.createReservation(
      1,
      new Date(START - 1),
      "C",
      undefined,
      1,
      { replaceExisting: true },
    );
    expect(status).toBe("Rejected");
    expect(state.document().reservations?.map((r) => r.reservationId)).toEqual([
      2, 1,
    ]);
  });
});

describe("the reservations of a station", () => {
  it("are in its document, and a new station of the same id has none, as before", () => {
    const first = makeChargePoint({ id: "cp-reserved" });
    try {
      first.reservationManager.createReservation(
        1,
        new Date(Date.now() + 60_000),
        "TAG",
        undefined,
        3,
      );
      expect(first.stationDocument.reservations?.[0]?.reservationId).toBe(3);
    } finally {
      first.dispose();
    }
    const second = makeChargePoint({ id: "cp-reserved" });
    try {
      expect(second.stationDocument.reservations).toBeUndefined();
    } finally {
      second.dispose();
    }
  });
});
