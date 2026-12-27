// #628: a reservation on a station whose EVSE 1 has connectors 1 and 2 and whose
// EVSE 2 has connector 3. On 2.x it is the EVSE that is reserved, and "all of its
// connectors are reported as reserved" (2.0.1 H01.FR.20, H01.FR.23).
import { afterEach, describe, expect, test } from "bun:test";
import { OCPPStatus } from "../../cp/domain/types/OcppTypes";
import { runBehavior, type BehaviorRun } from "./runBehavior";

const transportOptions = {
  topology: { evses: [{ connectors: [{}, {}] }, { connectors: [{}] }] },
};

let run: BehaviorRun;
afterEach(() => run.dispose());

const [free, reserved, off] = ["Available", "Reserved", "Unavailable"];
const statuses = (): string[] =>
  [...run.cp.connectors.values()].map((connector) => connector.status);
const answer = async (action: string, payload: object) => {
  const { payload: response } = await run.call(action, payload);
  await run.settle();
  return (response as { status: string }).status;
};
const soon = () => new Date(run.clock.now() + 60_000).toISOString();

for (const version of ["2.0.1", "2.1"] as const) {
  describe(`${version}: a reservation is of the EVSE`, () => {
    const start = async () => {
      run = await runBehavior({
        version,
        connectors: 3,
        transportOptions,
        beforeConnect: (cp) =>
          cp.configuration.setRuntimeValue(
            "ReserveConnectorZeroSupported",
            true,
          ),
      });
    };
    const reserve = (id: number, evseId?: number, tag = "TAG") =>
      answer("ReserveNow", {
        id,
        expiryDateTime: soon(),
        idToken: { idToken: tag, type: "ISO14443" },
        ...(evseId !== undefined && { evseId }),
      });
    const sent = () =>
      run
        .callsOf("StatusNotification")
        .map(({ payload }) => payload as Record<string, unknown>)
        .map((p) => [p.evseId, p.connectorId, p.connectorStatus]);
    const ended = () =>
      run
        .callsOf("ReservationStatusUpdate")
        .map(({ payload }) => payload as object);

    test("every connector shows it, and is Available after a cancel", async () => {
      await start();
      expect(await reserve(1, 1)).toBe("Accepted");
      expect(statuses()).toEqual([reserved, reserved, free]);
      expect(sent()).toEqual([
        [1, 1, "Reserved"],
        [1, 2, "Reserved"],
      ]);
      expect(await reserve(2, 1)).toBe("Occupied");
      expect(await answer("CancelReservation", { reservationId: 1 })).toBe(
        "Accepted",
      );
      expect(statuses()).toEqual([free, free, free]);
    });

    test("replaced by one for another EVSE, it moves", async () => {
      await start();
      await reserve(1, 1);
      expect(await reserve(1, 2)).toBe("Accepted");
      expect(statuses()).toEqual([free, free, reserved]);
    });

    test("when it lapses the connectors are reported before its end", async () => {
      await start();
      await reserve(1, 1);
      await run.advance(61_000);
      expect(statuses()).toEqual([free, free, free]);
      const actions = run
        .frames()
        .filter((f) => f.kind === "call" && f.dir === "CP>")
        .map((f) => f.action)
        .filter((a) => /StatusNotification|ReservationStatus/.test(a!));
      expect(actions.slice(-3)).toEqual([
        "StatusNotification",
        "StatusNotification",
        "ReservationStatusUpdate",
      ]);
    });

    test("it keeps another idToken off every connector", async () => {
      await start();
      await reserve(1, 1);
      expect((await run.cp.startTransaction("OTHER", 2)) as object).toEqual({
        started: false,
        refusal: "reservedForOther",
      });
      expect(run.cp.getConnector(2)!.hasRunningTransaction).toBe(false);
    });

    // The cable changes no status of a reserved connector; a scenario or the
    // control plane may set Preparing with it.
    for (const preparing of [false, true]) {
      test(`a session of its idToken uses it up, on any connector${preparing ? " (Preparing before)" : ""}`, async () => {
        await start();
        await reserve(1, 1);
        run.cp.evPlugIn(2);
        if (preparing) run.cp.updateConnectorStatus(2, OCPPStatus.Preparing);
        await run.cp.startTransaction("TAG", 2);
        await run.settle();
        expect(run.cp.getConnector(2)!.transaction!.reservationId).toBe(1);
        expect(statuses()[0]).toBe(free);
        expect(run.cp.reservationManager.getAllReservations()).toEqual([]);
      });
    }

    test("it ends when no connector is left, not when one is", async () => {
      await start();
      await reserve(1, 1);
      run.cp.updateConnectorStatus(1, OCPPStatus.Faulted);
      await run.settle();
      expect(statuses()).toEqual(["Faulted", reserved, free]);
      expect(ended()).toEqual([]);
      // Back from the fault it belongs to the reservation again.
      run.cp.updateConnectorStatus(1, OCPPStatus.Available);
      expect(statuses()).toEqual([reserved, reserved, free]);
      run.cp.updateConnectorStatus(1, OCPPStatus.Faulted);
      run.cp.updateConnectorStatus(2, OCPPStatus.Faulted);
      await run.settle();
      expect(ended()).toEqual([
        { reservationId: 1, reservationUpdateStatus: "Removed" },
      ]);
    });

    test("the same with connectors that become Unavailable (H01.FR.17)", async () => {
      await start();
      await reserve(1, 1);
      const inoperative = (evse: object) =>
        answer("ChangeAvailability", {
          operationalStatus: "Inoperative",
          evse,
        });
      await inoperative({ id: 1, connectorId: 1 });
      expect(statuses()).toEqual([off, reserved, free]);
      expect(ended()).toEqual([]);
      await inoperative({ id: 1 });
      expect(statuses()).toEqual([off, off, free]);
      expect(ended()).toEqual([
        { reservationId: 1, reservationUpdateStatus: "Removed" },
      ]);
    });

    test("the answer is that of the EVSE", async () => {
      await start();
      run.cp.updateConnectorStatus(1, OCPPStatus.Faulted);
      expect(await reserve(1, 1)).toBe("Accepted");
      expect(statuses()).toEqual(["Faulted", reserved, free]);
      await answer("CancelReservation", { reservationId: 1 });
      run.cp.evPlugIn(2);
      expect(await reserve(1, 1)).toBe("Occupied");
      run.cp.evDisconnected(2);
      run.cp.updateConnectorStatus(2, OCPPStatus.Faulted);
      expect(await reserve(1, 1)).toBe("Faulted");
      await answer("ChangeAvailability", {
        operationalStatus: "Inoperative",
        evse: { id: 2 },
      });
      expect(await reserve(1, 2)).toBe("Unavailable");
      expect(statuses()[2]).toBe(off);
    });

    test("a reservation of no EVSE needs one EVSE each", async () => {
      await start();
      expect(await reserve(1)).toBe("Accepted");
      expect(statuses()).toEqual([free, free, free]);
      // As many reservations as EVSEs: all of their connectors (H01.FR.20).
      expect(await reserve(2)).toBe("Accepted");
      expect(statuses()).toEqual([reserved, reserved, reserved]);
      expect(await reserve(3)).toBe("Occupied");
      await answer("CancelReservation", { reservationId: 2 });
      expect(statuses()).toEqual([free, free, free]);
    });
  });
}

describe("1.6: a reservation is of the connector", () => {
  const reserve = (reservationId: number, connectorId: number) =>
    answer("ReserveNow", {
      reservationId,
      connectorId,
      expiryDate: soon(),
      idTag: "TAG",
    });

  test("the other connector of the EVSE stays free", async () => {
    run = await runBehavior({
      version: "1.6",
      connectors: 3,
      transportOptions,
    });
    expect(await reserve(1, 1)).toBe("Accepted");
    expect(statuses()).toEqual([reserved, free, free]);
    expect(await reserve(2, 2)).toBe("Accepted");
    expect(statuses()).toEqual([reserved, reserved, free]);
  });

  test("connector 0 needs an EVSE each", async () => {
    run = await runBehavior({
      version: "1.6",
      connectors: 3,
      transportOptions,
      beforeConnect: (cp) =>
        cp.configuration.setRuntimeValue("ReserveConnectorZeroSupported", true),
    });
    expect(await reserve(1, 0)).toBe("Accepted");
    expect(await reserve(2, 0)).toBe("Accepted");
    expect(await reserve(3, 0)).toBe("Occupied");
  });
});
