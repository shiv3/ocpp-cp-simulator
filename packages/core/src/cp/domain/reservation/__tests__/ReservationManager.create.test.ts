import { describe, expect, it } from "vitest";

import { VirtualClock } from "../../../shared/clock";
import { Logger } from "../../../shared/Logger";
import { ReservationStatus } from "../../types/OcppTypes";
import { ReservationManager } from "../Reservation";

function setup() {
  const clock = new VirtualClock();
  const manager = new ReservationManager(new Logger(), undefined, clock);
  const at = (ms: number) => new Date(clock.now() + ms);
  return { clock, manager, at };
}

// OCPP 1.6 §5.13 ReserveNow: Accepted, Occupied, Rejected; a reservation with
// an existing reservationId replaces it. 2.0.1 H01.FR.02 (replace by id).
describe("ReservationManager.createReservation", () => {
  it("accepts a reservation with a future expiry and stores it", () => {
    const { manager, at, clock } = setup();
    const expiry = at(60_000);
    expect(manager.createReservation(1, expiry, "TAG", "PARENT", 10)).toBe(
      ReservationStatus.Accepted,
    );
    expect(manager.getReservation(10)).toMatchObject({
      reservationId: 10,
      connectorId: 1,
      idTag: "TAG",
      parentIdTag: "PARENT",
      expiryDate: expiry,
    });
    expect(manager.getReservation(10)?.createdAt.getTime()).toBe(clock.now());
    manager.dispose();
  });

  it("rejects an expiry date that is not in the future", () => {
    const { manager, at } = setup();
    expect(manager.createReservation(1, at(0), "TAG", undefined, 1)).toBe(
      ReservationStatus.Rejected,
    );
    expect(manager.createReservation(1, at(-1000), "TAG", undefined, 2)).toBe(
      ReservationStatus.Rejected,
    );
    expect(manager.getAllReservations()).toEqual([]);
    manager.dispose();
  });

  it("answers Occupied when the connector already holds a reservation", () => {
    const { manager, at } = setup();
    manager.createReservation(1, at(60_000), "A", undefined, 1);
    expect(manager.createReservation(1, at(60_000), "B", undefined, 2)).toBe(
      ReservationStatus.Occupied,
    );
    expect(manager.getAllReservations().map((r) => r.reservationId)).toEqual([
      1,
    ]);
    manager.dispose();
  });

  it("rejects a repeated reservationId unless the request replaces it", () => {
    const { manager, at } = setup();
    manager.createReservation(1, at(60_000), "A", undefined, 7);
    expect(manager.createReservation(2, at(60_000), "B", undefined, 7)).toBe(
      ReservationStatus.Rejected,
    );
    expect(manager.getReservation(7)?.idTag).toBe("A");
    manager.dispose();
  });

  it("replaces the reservation with the same id when asked, even on its own connector", () => {
    const { manager, at } = setup();
    manager.createReservation(1, at(60_000), "A", undefined, 7);
    expect(
      manager.createReservation(1, at(120_000), "B", undefined, 7, {
        replaceExisting: true,
      }),
    ).toBe(ReservationStatus.Accepted);
    expect(manager.getReservation(7)?.idTag).toBe("B");
    expect(manager.getAllReservations()).toHaveLength(1);
    manager.dispose();
  });

  it("keeps the old reservation when its replacement is refused", () => {
    const { manager, at } = setup();
    manager.createReservation(1, at(60_000), "A", undefined, 7);
    expect(
      manager.createReservation(1, at(-5), "B", undefined, 7, {
        replaceExisting: true,
      }),
    ).toBe(ReservationStatus.Rejected);
    expect(manager.getReservation(7)?.idTag).toBe("A");
    manager.dispose();
  });

  it("lets connector-0 reservations coexist only when the caller shares the any-connector slot", () => {
    const { manager, at } = setup();
    manager.createReservation(0, at(60_000), "A", undefined, 1);
    expect(manager.createReservation(0, at(60_000), "B", undefined, 2)).toBe(
      ReservationStatus.Occupied,
    );
    expect(
      manager.createReservation(0, at(60_000), "B", undefined, 2, {
        shareAnyConnector: true,
      }),
    ).toBe(ReservationStatus.Accepted);
    manager.dispose();
  });

  it("does not let a connector-0 reservation block a reservation of a specific connector", () => {
    const { manager, at } = setup();
    manager.createReservation(0, at(60_000), "A", undefined, 1);
    expect(manager.createReservation(2, at(60_000), "B", undefined, 2)).toBe(
      ReservationStatus.Accepted,
    );
    manager.dispose();
  });
});

describe("ReservationManager lookups", () => {
  it("cancels and uses a known reservation once, and says so for an unknown one", () => {
    const { manager, at } = setup();
    manager.createReservation(1, at(60_000), "A", undefined, 1);
    manager.createReservation(2, at(60_000), "B", undefined, 2);
    expect(manager.cancelReservation(1)).toBe(true);
    expect(manager.cancelReservation(1)).toBe(false);
    expect(manager.useReservation(2)).toBe(true);
    expect(manager.useReservation(2)).toBe(false);
    expect(manager.getAllReservations()).toEqual([]);
    manager.dispose();
  });

  it("reservationOn is exact: a connector-0 reservation is not on connector 1", () => {
    const { manager, at } = setup();
    manager.createReservation(0, at(60_000), "A", undefined, 1);
    expect(manager.reservationOn(0)?.reservationId).toBe(1);
    expect(manager.reservationOn(1)).toBeUndefined();
    expect(manager.hasReservationOn(0)).toBe(true);
    expect(manager.hasReservationOn(1)).toBe(false);
    manager.dispose();
  });

  // 1.6 §5.13: a reservation of connector 0 can be used on any connector, by
  // the reserved tag (or its parent) only.
  it("reservationFor falls back to a connector-0 reservation the tag is admitted by", () => {
    const { manager, at } = setup();
    manager.createReservation(0, at(60_000), "OWNER", "GROUP", 1);
    expect(manager.reservationFor(2, "OWNER")?.reservationId).toBe(1);
    expect(manager.reservationFor(2, "GROUP")?.reservationId).toBe(1);
    expect(manager.reservationFor(2, "MEMBER", "GROUP")?.reservationId).toBe(1);
    expect(manager.reservationFor(2, "STRANGER")).toBeUndefined();
    // Asking for connector 0 itself never falls back.
    expect(manager.reservationFor(0, "STRANGER")).toBeUndefined();
    manager.dispose();
  });

  it("reservationFor prefers the connector's own reservation and does not fall back past it", () => {
    const { manager, at } = setup();
    manager.createReservation(0, at(60_000), "ANY", undefined, 1);
    manager.createReservation(2, at(60_000), "OWNER", undefined, 2);
    expect(manager.reservationFor(2, "OWNER")?.reservationId).toBe(2);
    // The connector is reserved for someone else: ANY's connector-0 reservation
    // does not give ANY a way onto it.
    expect(manager.reservationFor(2, "ANY")).toBeUndefined();
    manager.dispose();
  });

  it("getReservationForConnector observes the exact one, else any connector-0 one, whatever the tag", () => {
    const { manager, at } = setup();
    manager.createReservation(0, at(60_000), "ANY", undefined, 1);
    expect(manager.getReservationForConnector(3)?.reservationId).toBe(1);
    expect(manager.isConnectorReserved(3)).toBe(true);
    manager.createReservation(3, at(60_000), "OWNER", undefined, 2);
    expect(manager.getReservationForConnector(3)?.reservationId).toBe(2);
    expect(manager.getReservationForConnector(0)?.reservationId).toBe(1);
    manager.dispose();
  });

  it("is not reserved when nothing is", () => {
    const { manager } = setup();
    expect(manager.isConnectorReserved(1)).toBe(false);
    expect(manager.getReservationForConnector(0)).toBeUndefined();
    manager.dispose();
  });

  it("drops a reservation lazily when it is looked up after its expiry", async () => {
    const { manager, at, clock } = setup();
    manager.createReservation(1, at(1_000), "A", undefined, 1);
    await clock.advanceBy(1_000);
    expect(manager.getAllReservations()).toEqual([]);
    expect(manager.isConnectorReserved(1)).toBe(false);
    manager.dispose();
  });
});
