import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeChargePoint } from "./chargePointFixtures";

// A reservation holds its connector, or one of them, for its own tag (OCPP 1.6
// §5.13, 2.0.1 H03.FR.01 and H01.FR.07). The caller of the start learns so.

describe("a local start refused by a reservation says why", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  for (const ocppVersion of ["OCPP-1.6J", "OCPP-2.0.1"] as const) {
    for (const [reserved, refusal] of [
      [1, "reservedForOther"],
      [0, "noConnectorLeft"],
    ] as const) {
      it(`${ocppVersion}: ${refusal}`, async () => {
        const cp = makeChargePoint({ ocppVersion, connectorCount: 1 });
        cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
        cp.reservationManager.createReservation(
          reserved,
          new Date(Date.now() + 3_600_000),
          "OWNER",
          undefined,
          7,
        );
        expect(await cp.startTransaction("STRANGER", 1)).toEqual({
          started: false,
          refusal,
        });
        expect(cp.reservationManager.getAllReservations()).toHaveLength(1);
        expect(await cp.startTransaction("OWNER", 1)).toMatchObject({
          started: true,
        });
      });
    }
  }
});
