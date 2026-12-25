import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { OCPPStatus } from "../../../domain/types/OcppTypes";
import { startMockCsms, type MockCsms } from "./mockCsms";
import {
  answerEverythingElse,
  bootedChargePoint,
  callOf,
} from "./stationHarness";

/**
 * Reset of one reserved EVSE (2.x): the EVSE goes Unavailable for the reset and
 * returns to Reserved (B11.FR.05). The passing Unavailable of the reset does
 * not end the reservation; a fault or a ChangeAvailability to Inoperative does
 * (H01.FR.16, and H01.FR.17 for an EVSE that stays Unavailable).
 */

let csms: MockCsms;
let stopAnswering: () => void;
let cp: ChargePoint;

const stations = {
  "1:1": { connectors: 2, topology: undefined, evse: 1, connector: 1 },
  "1:N": {
    connectors: 3,
    topology: { evses: [{ connectors: [{}, {}] }, { connectors: [{}] }] },
    evse: 1,
    connector: 1,
  },
} as const;

let askCount = 0;
async function ask(action: string, payload: object): Promise<unknown> {
  // OCPP-J caps a message id at 36 characters (J16 §4.1.4, P4 §4.1.4).
  const id = `ask-${++askCount}`;
  csms.send([2, id, action, payload]);
  return (await csms.waitForFrame((f) => f[0] === 3 && f[1] === id))[2];
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

const removed = () =>
  csms.received.filter(callOf("ReservationStatusUpdate")).length;

beforeEach(() => {
  csms = startMockCsms();
  stopAnswering = answerEverythingElse(csms, []);
});

afterEach(async () => {
  stopAnswering();
  cp.disconnect();
  await csms.stop();
});

for (const version of ["OCPP-2.0.1", "OCPP-2.1"]) {
  for (const [shape, station] of Object.entries(stations)) {
    describe(`${version}, ${shape} station`, () => {
      async function reserved(): Promise<void> {
        cp = await bootedChargePoint(csms, `CP-RESET-RSV-${shape}`, version, {
          connectors: station.connectors,
          ...(station.topology ? { topology: station.topology } : {}),
        });
        expect(
          await ask("ReserveNow", {
            id: 7,
            evseId: 1,
            expiryDateTime: "2031-01-01T00:00:00Z",
            idToken: { idToken: "TAG", type: "ISO14443" },
          }),
        ).toEqual({ status: "Accepted" });
        await settle();
        expect(cp.getConnector(1)!.status).toBe(OCPPStatus.Reserved);
      }

      it("a reset of the EVSE keeps the reservation and the EVSE returns to Reserved", async () => {
        await reserved();
        const before = removed();
        expect(await ask("Reset", { type: "Immediate", evseId: 1 })).toEqual({
          status: "Accepted",
        });
        await settle();
        expect(cp.getConnector(1)!.status).toBe(OCPPStatus.Reserved);
        if (shape === "1:N") {
          expect(cp.getConnector(2)!.status).toBe(OCPPStatus.Reserved);
        }
        expect(cp.reservationManager.getAllReservations()).toHaveLength(1);
        expect(removed()).toBe(before);
      });

      it("a reservation that expires after the reset still ends, reported Expired", async () => {
        cp = await bootedChargePoint(csms, `CP-RESET-EXP-${shape}`, version, {
          connectors: station.connectors,
          ...(station.topology ? { topology: station.topology } : {}),
        });
        await ask("ReserveNow", {
          id: 8,
          evseId: 1,
          expiryDateTime: new Date(Date.now() + 1500).toISOString(),
          idToken: { idToken: "TAG", type: "ISO14443" },
        });
        await ask("Reset", { type: "Immediate", evseId: 1 });
        await settle();
        expect(cp.getConnector(1)!.status).toBe(OCPPStatus.Reserved);
        await new Promise((resolve) => setTimeout(resolve, 1700));
        expect(cp.getConnector(1)!.status).toBe(OCPPStatus.Available);
        expect(cp.reservationManager.getAllReservations()).toHaveLength(0);
        const updates = csms.received
          .filter(callOf("ReservationStatusUpdate"))
          .map(
            (f) =>
              (f[3] as { reservationUpdateStatus: string })
                .reservationUpdateStatus,
          );
        expect(updates).toEqual(["Expired"]);
      });

      it("a fault ends the reservation", async () => {
        await reserved();
        // An EVSE stays reserved while one of its connectors is usable.
        cp.updateConnectorStatus(1, OCPPStatus.Faulted);
        if (shape === "1:N") cp.updateConnectorStatus(2, OCPPStatus.Faulted);
        await settle();
        expect(cp.reservationManager.getAllReservations()).toHaveLength(0);
      });

      it("a ChangeAvailability to Inoperative ends the reservation", async () => {
        await reserved();
        await ask("ChangeAvailability", {
          operationalStatus: "Inoperative",
          evse: { id: 1 },
        });
        await settle();
        expect(cp.getConnector(1)!.status).toBe(OCPPStatus.Unavailable);
        expect(cp.reservationManager.getAllReservations()).toHaveLength(0);
      });
    });
  }
}
