// #628: the snapshot file of a station whose EVSE 1 has connectors 1 and 2 and
// whose EVSE 2 has connector 3. It names the grouping, and the availability of
// the station, of each EVSE and of each connector comes back as it was.
import { afterEach, describe, expect, test } from "bun:test";
import { snapshotFileOf } from "../../cp/domain/persistence/snapshotFile";
import { StationTopology } from "../../cp/domain/topology/StationTopology";
import { BunSqliteDatabase } from "../../cp/infrastructure/persistence/BunSqliteDatabase";
import { importSnapshotFile } from "../../cp/infrastructure/persistence/importSnapshot";
import { runBehavior, type BehaviorRun } from "./runBehavior";

const grouped = (...sizes: number[]) => ({
  evses: sizes.map((size) => ({
    connectors: Array.from({ length: size }, () => ({})),
  })),
});
const transportOptions = { topology: grouped(2, 1) };
const [on, off] = ["Available", "Unavailable"];

let run: BehaviorRun;
let db: BunSqliteDatabase | undefined;
afterEach(async () => {
  await run.dispose();
  db?.close();
  db = undefined;
});

const statuses = (): string[] =>
  [...run.cp.connectors.values()].map((connector) => connector.status);
const file = () =>
  JSON.parse(JSON.stringify(snapshotFileOf(run.cp, "1.2.3"))) as ReturnType<
    typeof snapshotFileOf
  >;
/** The station that comes up from an import of the running one's file. */
const moved = async (version: "1.6" | "2.0.1" | "2.1") => {
  const snapshot = file();
  const { id: cpId, ocppVersion, topology } = run.cp;
  const target = { cpId, ocppVersion, connectorIds: [1, 2, 3], topology };
  await run.dispose();
  db = BunSqliteDatabase.open(":memory:");
  const report = importSnapshotFile(db, target, snapshot);
  run = await runBehavior({
    version,
    connectors: 3,
    transportOptions,
    database: db,
  });
  return report;
};

for (const version of ["2.0.1", "2.1"] as const) {
  describe(`${version}: a snapshot file of a station with a topology`, () => {
    const change = async (
      operationalStatus: "Operative" | "Inoperative",
      evse?: { id: number; connectorId?: number },
    ) => {
      const { payload } = await run.call("ChangeAvailability", {
        operationalStatus,
        ...(evse && { evse }),
      });
      await run.settle();
      return (payload as { status: string }).status;
    };
    const start = async () => {
      run = await runBehavior({ version, connectors: 3, transportOptions });
    };

    test("brings the station, EVSE and connector availability back", async () => {
      await start();
      await change("Inoperative", { id: 1, connectorId: 2 });
      await change("Inoperative", { id: 1 });
      await change("Inoperative");
      const levels = { station: true, evses: [1], connectors: [2] } as const;
      expect(run.cp.snapshot().station.availability).toEqual(levels);
      await moved(version);
      expect(run.cp.snapshot().station.availability).toMatchObject(levels);
      expect(statuses()).toEqual([off, off, off]);
      // Each level gives way to the one below it.
      await change("Operative");
      expect(statuses()).toEqual([off, off, on]);
      await change("Operative", { id: 1 });
      expect(statuses()).toEqual([on, off, on]);
      await change("Operative", { id: 1, connectorId: 2 });
      expect(statuses()).toEqual([on, on, on]);
    });

    test("a change that waited for a session it leaves out is in force", async () => {
      await start();
      run.cp.evPlugIn(1);
      await run.cp.startTransaction("TAG", 1);
      await run.settle();
      expect(await change("Inoperative", { id: 1, connectorId: 1 })).toBe(
        "Scheduled",
      );
      const report = await moved(version);
      expect(report.appliedAvailability).toEqual([1]);
      expect(run.cp.snapshot().station.availability).toEqual({
        connectors: [1],
      });
      await change("Operative", { id: 1 });
      expect(run.cp.getConnector(1)!.availability).toBe("Inoperative");
      expect(run.cp.getConnector(2)!.status as string).toBe(on);
    });
  });
}

test("1.6: a connector set Operative on an Inoperative station stays so", async () => {
  run = await runBehavior({ version: "1.6", connectors: 3, transportOptions });
  await run.call("ChangeAvailability", { connectorId: 0, type: "Inoperative" });
  await run.call("ChangeAvailability", { connectorId: 1, type: "Operative" });
  await run.settle();
  expect(statuses()).toEqual([on, off, off]);
  await moved("1.6");
  expect(statuses()).toEqual([on, off, off]);
  expect(run.cp.snapshot().station.availability).toMatchObject({
    station: true,
    connectors: [2, 3],
  });
});

describe("the topology of a snapshot file", () => {
  const importInto = (snapshot: object, topology?: StationTopology) => {
    db ??= BunSqliteDatabase.open(":memory:");
    const target = {
      cpId: "CP-DST",
      ocppVersion: run.cp.ocppVersion,
      connectorIds: [1, 2, 3],
      topology,
    };
    try {
      importSnapshotFile(db, target, snapshot);
    } catch (error) {
      return (error as { reason?: string }).reason ?? String(error);
    }
    return "imported";
  };
  const of = (...sizes: number[]) =>
    StationTopology.of(grouped(...sizes).evses);

  test("names the connectors of each EVSE, and another grouping is refused", async () => {
    run = await runBehavior({
      version: "2.0.1",
      connectors: 3,
      transportOptions,
    });
    const snapshot = file();
    expect(snapshot.topology).toEqual({ evses: [[1, 2], [3]] });
    for (const other of [undefined, of(1, 1, 1), of(1, 2), of(3)]) {
      expect(importInto(snapshot, other)).toBe("otherTopology");
    }
    expect(
      importInto(
        { ...snapshot, topology: { evses: [[1, "2"], [3]] } },
        of(2, 1),
      ),
    ).toBe("malformed");
    expect(importInto(snapshot, of(2, 1))).toBe("imported");
  });

  test("is the list of connectors when each is an EVSE of its own", async () => {
    run = await runBehavior({
      version: "2.0.1",
      connectors: 3,
      transportOptions: { topology: grouped(1, 1, 1) },
    });
    const snapshot = file();
    expect(snapshot.topology).toEqual({ connectors: [1, 2, 3] });
    expect(importInto(snapshot, of(2, 1))).toBe("otherTopology");
    // A station with that topology and one without are the same.
    expect(importInto(snapshot)).toBe("imported");
  });
});
