// #628: ReserveNow with a `connectorType` (2.0.1 H01.FR.06, H01.FR.09,
// H01.FR.24, H03.FR.02) on a station whose topology says which types it has.
// EVSE 1 has CCS (connector 1) and CHAdeMO (2), EVSE 2 Type 2 (3), EVSE 3 CCS (4).
import { afterEach, describe, expect, test } from "bun:test";
import { OCPPStatus } from "../../cp/domain/types/OcppTypes";
import { runBehavior, type BehaviorRun } from "./runBehavior";

const of = (...types: (string | undefined)[]) => ({
  connectors: types.map((connectorType) =>
    connectorType === undefined ? {} : { connectorType },
  ),
});
const TYPED = [of("cCCS2", "cG105"), of("sType2"), of("cCCS2")];

let run: BehaviorRun;
afterEach(() => run.dispose());

const [free, reserved] = ["Available", "Reserved"];
const statuses = (): string[] =>
  [...run.cp.connectors.values()].map((connector) => connector.status);
const held = () =>
  run.cp.reservationManager.getAllReservations().map((r) => r.reservationId);

for (const version of ["2.0.1", "2.1"] as const) {
  describe(`${version}: ReserveNow with a connectorType`, () => {
    const start = async (
      evses: ReturnType<typeof of>[] | undefined = TYPED,
      nonEvseSpecific = true,
    ) => {
      run = await runBehavior({
        version,
        connectors: evses.flatMap((e) => e.connectors).length,
        transportOptions: { topology: { evses } },
        beforeConnect: (cp) =>
          cp.configuration.setRuntimeValue(
            "ReserveConnectorZeroSupported",
            nonEvseSpecific,
          ),
      });
    };
    const reserve = async (
      id: number,
      connectorType?: string,
      { evseId, tag = "TAG" }: { evseId?: number; tag?: string } = {},
    ) => {
      const { payload } = await run.call("ReserveNow", {
        id,
        expiryDateTime: new Date(run.clock.now() + 60_000).toISOString(),
        idToken: { idToken: tag, type: "ISO14443" },
        ...(connectorType !== undefined && { connectorType }),
        ...(evseId !== undefined && { evseId }),
      });
      await run.settle();
      return (payload as { status: string }).status;
    };
    const starts = async (tag: string, connectorId: number) => {
      await run.cp.startTransaction(tag, connectorId);
      await run.settle();
      return run.cp.getConnector(connectorId)!.hasRunningTransaction;
    };

    test("takes one EVSE with the type each, and shows it when none is over", async () => {
      await start();
      expect(await reserve(1, "cCCS2")).toBe("Accepted");
      expect(statuses()).toEqual([free, free, free, free]);
      expect(await reserve(2, "cCCS2")).toBe("Accepted");
      // All connectors of the EVSEs with the type, and only those (H01.FR.24).
      expect(statuses()).toEqual([reserved, reserved, free, reserved]);
      expect(await reserve(3, "cCCS2")).toBe("Occupied");
      expect(await reserve(4, "cG105")).toBe("Occupied");
      expect(await reserve(5)).toBe("Accepted");
      expect(statuses()).toEqual([reserved, reserved, reserved, reserved]);
      await run.call("CancelReservation", { reservationId: 2 });
      await run.settle();
      // Three EVSEs, and one reservation for CCS and one for any.
      expect(statuses()).toEqual([free, free, free, free]);
    });

    test("a type the station or the named EVSE does not have is Rejected", async () => {
      await start();
      expect(await reserve(1, "cTesla")).toBe("Rejected");
      expect(await reserve(1, "cCCS2", { evseId: 2 })).toBe("Rejected");
      expect(held()).toEqual([]);
      expect(await reserve(1, "cG105", { evseId: 1 })).toBe("Accepted");
      expect(statuses()).toEqual([reserved, reserved, free, free]);
    });

    test("it needs ReservationCtrlr.NonEvseSpecific, like one without a type", async () => {
      await start(TYPED, false);
      expect(await reserve(1, "cCCS2")).toBe("Rejected");
      expect(await reserve(1, "cCCS2", { evseId: 1 })).toBe("Accepted");
    });

    test("only the EVSEs with the type count for Faulted", async () => {
      await start();
      run.cp.updateConnectorStatus(1, OCPPStatus.Faulted);
      expect(await reserve(1, "cCCS2")).toBe("Accepted");
      await run.call("CancelReservation", { reservationId: 1 });
      run.cp.updateConnectorStatus(4, OCPPStatus.Faulted);
      expect(await reserve(1, "cCCS2")).toBe("Faulted");
      expect(await reserve(1, "sType2")).toBe("Accepted");
    });

    test("another idToken is kept off the last EVSE with the type only", async () => {
      await start();
      await reserve(1, "sType2");
      expect(await starts("OTHER", 3)).toBe(false);
      expect(await starts("OTHER", 2)).toBe(true);
      expect(await starts("OTHER", 4)).toBe(true);
      expect(held()).toEqual([1]);
    });

    test("its idToken uses it up on an EVSE with the type only", async () => {
      await start();
      await reserve(1, "cCCS2");
      expect(await starts("TAG", 3)).toBe(true);
      expect(held()).toEqual([1]);
      expect(await starts("TAG", 4)).toBe(true);
      expect(held()).toEqual([]);
      expect(run.cp.getConnector(4)!.transaction!.reservationId).toBe(1);
    });

    test("a reservation for any EVSE does not take the only one with a type", async () => {
      await start([of("cCCS2"), of("sType2")]);
      await reserve(1, "cCCS2");
      await reserve(2, undefined, { tag: "ANY" });
      expect(await starts("ANY", 1)).toBe(false);
      expect(await starts("ANY", 2)).toBe(true);
      expect(held()).toEqual([1]);
    });

    test("a topology without types does not look at it, as before", async () => {
      await start([of(undefined), of(undefined)]);
      expect(await reserve(1, "cTesla")).toBe("Accepted");
      expect(await reserve(2, "cTesla", { evseId: 1 })).toBe("Accepted");
      expect(
        run.cp.reservationManager
          .getAllReservations()
          .some((r) => r.connectorType !== undefined),
      ).toBe(false);
    });
  });
}
