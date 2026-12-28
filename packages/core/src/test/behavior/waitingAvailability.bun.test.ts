// #1769: a change of availability that waits for the end of a session is still
// there after a restart over the database file, and after an import that keeps
// the open session: whatever is asked of the station next, it does what the
// station that was never interrupted does.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { continueConnectors } from "../../cp/domain/persistence/continueConnectors";
import { snapshotFileOf } from "../../cp/domain/persistence/snapshotFile";
import { StationRuntime } from "../../cp/infrastructure/charge-point/StationRuntime";
import { BunSqliteDatabase } from "../../cp/infrastructure/persistence/BunSqliteDatabase";
import {
  prepareImport,
  writeImport,
} from "../../cp/infrastructure/persistence/importSnapshot";
import { runBehavior, type BehaviorRun } from "./runBehavior";

type Version = "1.6" | "2.0.1" | "2.1";
type Status = "Operative" | "Inoperative";
interface Target {
  readonly evse?: number;
  readonly connector?: number;
}
const [on, off] = ["Available", "Unavailable"];
/** One EVSE with connectors 1 and 2, and one with connector 3. */
const transportOptions = {
  topology: { evses: [{ connectors: [{}, {}] }, { connectors: [{}] }] },
};
const EVSE = { evse: 1 };
const CONNECTOR = { evse: 1, connector: 1 };

let run: BehaviorRun | undefined;
let db: BunSqliteDatabase | undefined;
const dirs: string[] = [];
afterEach(async () => {
  await run?.dispose();
  db?.close();
  run = db = undefined;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});

const newFile = () => {
  const dir = mkdtempSync(join(tmpdir(), "waiting-availability-"));
  dirs.push(dir);
  return join(dir, "state.db");
};

async function start(version: Version, path: string) {
  db = BunSqliteDatabase.open(path);
  run = await runBehavior({
    version,
    connectors: 3,
    // 1.6 has connectors only.
    ...(version !== "1.6" && { transportOptions }),
    database: db,
    beforeConnect: (cp) => new StationRuntime(cp).readBackConnectors(),
  });
}

async function stop() {
  await run!.dispose();
  db!.close();
  run = db = undefined;
}

const HOSTS = {
  "never interrupted": async () => {},
  /** Stopped as the daemon stops, its connector rows stored. */
  "restarted over its file": async (version: Version, path: string) => {
    for (const [connectorId, connector] of run!.cp.connectors) {
      run!.cp.stationStore.changed({
        slice: "connector",
        connectorId,
        runtime: { ...connector.snapshotRuntime(), scenarioPosition: null },
      });
    }
    await stop();
    await start(version, path);
  },
  imported: async (version: Version) => {
    const { cp } = run!;
    const file = JSON.parse(JSON.stringify(snapshotFileOf(cp, "1.2.3")));
    const target = {
      cpId: cp.id,
      ocppVersion: cp.ocppVersion,
      connectorIds: [...cp.connectors.keys()],
      topology: cp.topology,
    };
    await stop();
    const path = newFile();
    db = BunSqliteDatabase.open(path);
    const prepared = prepareImport(db, target, file, { keepOpenSession: true });
    writeImport(db, prepared);
    db.close();
    await start(version, path);
    continueConnectors(run!.cp, prepared.plan);
  },
};

const change = async (type: Status, { evse, connector }: Target = {}) => {
  const answer = await run!.call(
    "ChangeAvailability",
    run!.version === "1.6"
      ? { connectorId: connector ?? 0, type }
      : {
          operationalStatus: type,
          ...(evse && {
            evse: { id: evse, ...(connector && { connectorId: connector }) },
          }),
        },
  );
  await run!.settle();
  return (answer.payload as { status: string }).status;
};
const statuses = () =>
  [...run!.cp.connectors.values()].map(({ status }) => status as string);
const waiting = () => run!.cp.getConnector(1)!.scheduledAvailability;

/** A station with a session at connector 1. */
async function session(version: Version) {
  const path = newFile();
  await start(version, path);
  run!.cp.evPlugIn(1);
  await run!.cp.startTransaction("TAG", 1);
  await run!.settle();
  return path;
}
async function endSession() {
  run!.cp.stopTransaction(1);
  await run!.settle();
}

for (const [host, interrupt] of Object.entries(HOSTS)) {
  describe(host, () => {
    for (const version of ["2.0.1", "2.1"] as const) {
      test(`${version}: the connector's own change outlives its EVSE set Operative`, async () => {
        const path = await session(version);
        expect(await change("Inoperative", CONNECTOR)).toBe("Scheduled");
        await interrupt(version, path);
        expect(waiting()).toBe("Inoperative");
        expect(await change("Operative", EVSE)).toBe("Scheduled");
        expect(waiting()).toBe("Inoperative");
        await endSession();
        expect(statuses()).toEqual([off, on, on]);
        await change("Operative", CONNECTOR);
        expect(statuses()).toEqual([on, on, on]);
      });

      test(`${version}: the connector's own change can be taken back`, async () => {
        const path = await session(version);
        await change("Inoperative", CONNECTOR);
        await interrupt(version, path);
        expect(await change("Operative", CONNECTOR)).toBe("Accepted");
        expect(waiting()).toBeNull();
        await endSession();
        expect(statuses()).toEqual([on, on, on]);
      });

      test(`${version}: a change of the whole station waits, and is the station's`, async () => {
        const path = await session(version);
        expect(await change("Inoperative")).toBe("Scheduled");
        await interrupt(version, path);
        expect(waiting()).toBe("Inoperative");
        // Its EVSE and the connector are Operative already: the station's
        // change goes on waiting.
        await change("Operative", EVSE);
        await change("Operative", CONNECTOR);
        expect(waiting()).toBe("Inoperative");
        await endSession();
        expect(statuses()).toEqual([off, off, off]);
        await change("Operative");
        expect(statuses()).toEqual([on, on, on]);
      });
    }

    test("1.6: a change of connector 0 waits, and is taken back by connector 0", async () => {
      for (const back of [false, true]) {
        const path = await session("1.6");
        expect(await change("Inoperative")).toBe("Scheduled");
        await interrupt("1.6", path);
        expect(waiting()).toBe("Inoperative");
        if (back) await change("Operative");
        expect(waiting()).toBe(back ? null : "Inoperative");
        await endSession();
        expect(statuses()).toEqual(back ? [on, on, on] : [off, off, off]);
        await change("Operative");
        expect(statuses()).toEqual([on, on, on]);
        await stop();
      }
    });

    test("1.6: connector 1 set Operative after connector 0 stays in service", async () => {
      const path = await session("1.6");
      await change("Inoperative");
      await interrupt("1.6", path);
      expect(await change("Operative", { connector: 1 })).toBe("Accepted");
      expect(waiting()).toBeNull();
      await endSession();
      expect(statuses()).toEqual([on, off, off]);
    });
  });
}

test("an import keeps the connector's own change behind one of its EVSE", async () => {
  await session("2.0.1");
  await change("Inoperative", CONNECTOR);
  await change("Inoperative", EVSE);
  await HOSTS.imported("2.0.1");
  expect(run!.cp.snapshot().station.availability).toEqual({
    evses: [1],
    scheduled: { 1: "Inoperative" },
  });
  await change("Operative", EVSE);
  expect(waiting()).toBe("Inoperative");
  await endSession();
  expect(statuses()).toEqual([off, on, on]);
});
