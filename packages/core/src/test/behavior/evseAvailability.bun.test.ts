// #628 ChangeAvailability on a station whose EVSEs have several connectors: the
// station, each EVSE and each connector have a state of their own (OCPP 2.0.1
// G03 / G04 Note 1), and a connector is Available only when all three are
// Operative. EVSE 1 has connectors 1 and 2, EVSE 2 has connector 3.
import { afterEach, describe, expect, test } from "bun:test";
import { OCPPStatus } from "../../cp/domain/types/OcppTypes";
import { BunSqliteDatabase } from "../../cp/infrastructure/persistence/BunSqliteDatabase";
import { runBehavior, type BehaviorRun } from "./runBehavior";

const transportOptions = {
  topology: { evses: [{ connectors: [{}, {}] }, { connectors: [{}] }] },
};
const none = {};

let run: BehaviorRun;
let db: BunSqliteDatabase | undefined;
afterEach(async () => {
  await run.dispose();
  db?.close();
  db = undefined;
});

type Status = "Operative" | "Inoperative";
const change = async (
  operationalStatus: Status,
  evse?: { id: number; connectorId?: number },
) => {
  const answer = await run.call("ChangeAvailability", {
    operationalStatus,
    ...(evse && { evse }),
  });
  await run.settle();
  return (answer.payload as { status: string }).status;
};
const change16 = async (connectorId: number, type: Status) => {
  const answer = await run.call("ChangeAvailability", { connectorId, type });
  await run.settle();
  return (answer.payload as { status: string }).status;
};
const statuses = (): string[] =>
  [...run.cp.connectors.values()].map((connector) => connector.status);
const [on, off] = ["Available", "Unavailable"];

for (const version of ["2.0.1", "2.1"] as const) {
  describe(`${version}: station, EVSE and connector availability`, () => {
    test("an EVSE takes its connectors with it and gives each its own state back", async () => {
      run = await runBehavior({ version, connectors: 3, transportOptions });
      expect(await change("Inoperative", { id: 1, connectorId: 1 })).toBe(
        "Accepted",
      );
      expect(statuses()).toEqual([off, on, on]);
      const before = run.callsOf("StatusNotification").length;
      expect(await change("Inoperative", { id: 1 })).toBe("Accepted");
      expect(statuses()).toEqual([off, off, on]);
      expect(
        run
          .callsOf("StatusNotification")
          .slice(before)
          .map(({ payload }) => payload),
      ).toMatchObject([
        { evseId: 1, connectorId: 1, connectorStatus: off },
        { evseId: 1, connectorId: 2, connectorStatus: off },
      ]);
      expect(await change("Operative", { id: 1 })).toBe("Accepted");
      expect(statuses()).toEqual([off, on, on]);
      expect(await change("Operative", { id: 1, connectorId: 1 })).toBe(
        "Accepted",
      );
      expect(statuses()).toEqual([on, on, on]);
    });

    test("a level below an Inoperative one changes unseen", async () => {
      run = await runBehavior({ version, connectors: 3, transportOptions });
      await change("Inoperative");
      expect(await change("Operative", { id: 1 })).toBe("Accepted");
      expect(await change("Inoperative", { id: 2 })).toBe("Accepted");
      expect(statuses()).toEqual([off, off, off]);
      await change("Operative");
      expect(statuses()).toEqual([on, on, off]);
    });

    test("an EVSE with a transaction waits for its end, the idle connector does not", async () => {
      run = await runBehavior({ version, connectors: 3, transportOptions });
      run.cp.evPlugIn(2);
      await run.cp.startTransaction("TAG", 2);
      await run.settle();
      expect(await change("Inoperative", { id: 1 })).toBe("Scheduled");
      expect(statuses()[0]).toBe(off);
      expect(run.cp.getConnector(2)!.hasRunningTransaction).toBe(true);
      run.cp.stopTransaction(2);
      await run.settle();
      expect(statuses()).toEqual([off, off, on]);
      expect(await change("Operative", { id: 1 })).toBe("Accepted");
      expect(run.cp.getConnector(2)!.availability).toBe("Operative");
      expect(statuses()[0]).toBe(on);
    });

    test("a connector's scheduled change is its own, not its EVSE's", async () => {
      run = await runBehavior({ version, connectors: 3, transportOptions });
      run.cp.evPlugIn(2);
      await run.cp.startTransaction("TAG", 2);
      await run.settle();
      expect(await change("Inoperative", { id: 1, connectorId: 2 })).toBe(
        "Scheduled",
      );
      run.cp.stopTransaction(2);
      await run.settle();
      expect(statuses()).toEqual([on, off, on]);
      await change("Operative", { id: 1 });
      expect(statuses()).toEqual([on, off, on]);
    });

    test("a fault and its error code outlast a change of the EVSE and the station", async () => {
      run = await runBehavior({ version, connectors: 3, transportOptions });
      const connector = run.cp.getConnector(2)!;
      connector.currentErrorCode = "GroundFailure";
      run.cp.updateConnectorStatus(2, OCPPStatus.Faulted);
      for (const evse of [{ id: 1 }, undefined]) {
        await change("Inoperative", evse);
        expect(statuses().slice(0, 2)).toEqual([off, "Faulted"]);
        await change("Operative", evse);
        expect(statuses().slice(0, 2)).toEqual([on, "Faulted"]);
      }
      expect(String(connector.currentErrorCode)).toBe("GroundFailure");
      run.cp.updateConnectorStatus(2, OCPPStatus.Available);
      expect(String(connector.status)).toBe(on);
      expect(String(connector.currentErrorCode)).toBe("NoError");
    });

    test("the three levels survive a restart (G03.FR.08, G04.FR.09)", async () => {
      db = BunSqliteDatabase.open(":memory:");
      const options = {
        version,
        connectors: 3,
        transportOptions,
        database: db,
      };
      run = await runBehavior(options);
      await change("Inoperative", { id: 1, connectorId: 1 });
      await change("Inoperative", { id: 1 });
      await change("Inoperative");
      await run.dispose();
      run = await runBehavior(options);
      expect(statuses()).toEqual([off, off, off]);
      await change("Operative");
      expect(statuses()).toEqual([off, off, on]);
      await change("Operative", { id: 1 });
      expect(statuses()).toEqual([off, on, on]);
    });

    // 判断待ちの挙動 (behaviour waiting for a decision): on a station without a
    // topology an EVSE set Operative comes back although the station is
    // Inoperative. With the three levels it would stay Unavailable.
    test("without a topology, an EVSE set Operative comes back alone from an Inoperative station", async () => {
      run = await runBehavior({
        version,
        connectors: 2,
        transportOptions: none,
      });
      await change("Inoperative");
      const before = run.callsOf("StatusNotification").length;
      expect(await change("Operative", { id: 1 })).toBe("Accepted");
      expect(statuses()).toEqual([on, off]);
      expect(String(run.cp.status)).toBe(off);
      expect(
        run
          .callsOf("StatusNotification")
          .slice(before)
          .map(({ payload }) => payload),
      ).toMatchObject([{ evseId: 1, connectorId: 1, connectorStatus: on }]);
      await change("Operative");
      expect(statuses()).toEqual([on, on]);
    });
  });
}

describe("1.6: connector 0 is the station and all connectors (§5.2)", () => {
  test("with a topology a connector stays Unavailable while the station is", async () => {
    run = await runBehavior({
      version: "1.6",
      connectors: 3,
      transportOptions,
    });
    await change16(0, "Inoperative");
    expect(await change16(1, "Operative")).toBe("Accepted");
    expect(statuses()).toEqual([off, off, off]);
    await change16(0, "Operative");
    expect(statuses()).toEqual([on, on, on]);
  });

  // 判断待ちの挙動 (behaviour waiting for a decision), as on 2.x above.
  test("without a topology, a connector set Operative comes back alone, also after a restart", async () => {
    db = BunSqliteDatabase.open(":memory:");
    const options = { version: "1.6", connectors: 2, database: db } as const;
    run = await runBehavior(options);
    await change16(0, "Inoperative");
    expect(await change16(1, "Operative")).toBe("Accepted");
    expect(statuses()).toEqual([on, off]);
    expect(String(run.cp.status)).toBe(off);
    await run.dispose();
    run = await runBehavior(options);
    expect(statuses()).toEqual([on, off]);
    // §5.2: connector 0 is every connector, also one that was set by itself.
    await change16(0, "Operative");
    expect(statuses()).toEqual([on, on]);
  });
});
