// A database written by v0.10.1, opened by this build. That build stored what
// was in force at each connector, so a station that was Inoperative as a whole
// has every connector Inoperative, and station Operative set them all
// Operative, one that had been named alone too.
import { afterEach, describe, expect, test } from "bun:test";
import { Database as SqliteFile } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StationRuntime } from "../../cp/infrastructure/charge-point/StationRuntime";
import { BunSqliteDatabase } from "../../cp/infrastructure/persistence/BunSqliteDatabase";
import { runBehavior, type BehaviorRun } from "./runBehavior";

const SCHEMA = readFileSync(
  join(
    import.meta.dir,
    "../../cp/infrastructure/persistence/__tests__/fixtures/schema-v0.10.1.sql",
  ),
  "utf8",
);
const CP = "CP-GOLDEN";
const VERSIONS = {
  "1.6": "OCPP-1.6J",
  "2.0.1": "OCPP-2.0.1",
  "2.1": "OCPP-2.1",
} as const;
type Version = keyof typeof VERSIONS;
type Status = "Operative" | "Inoperative";
const [on, off] = ["Available", "Unavailable"];

const TRANSACTION = JSON.stringify({
  id: "tx-1",
  connectorId: 1,
  tagId: "TAG",
  meterStart: 0,
  meterStop: null,
  startTime: "2026-01-01T00:00:00.000Z",
  stopTime: null,
  meterSent: false,
});

interface OldConnector {
  readonly availability: Status;
  readonly status?: string;
  readonly scheduled?: Status;
  readonly transaction?: string;
}

let run: BehaviorRun | undefined;
let db: BunSqliteDatabase | undefined;
let dir: string | undefined;
afterEach(async () => {
  await run?.dispose();
  db?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
  run = db = dir = undefined;
});

/** The file as v0.10.1 left it, for the station and its connectors. The daemon
 *  stores the charge point beside them; other hosts do not. */
function oldFile(
  station: Status,
  connectors: readonly OldConnector[],
  daemon?: Version,
): string {
  dir = mkdtempSync(join(tmpdir(), "availability-v0101-"));
  const path = join(dir, "state.db");
  const file = new SqliteFile(path);
  file.exec(SCHEMA);
  if (daemon) {
    file
      .prepare(
        "INSERT INTO charge_points (cp_id, ws_url, connectors, vendor, model, ocpp_version, created_at) VALUES (?, 'ws://x/', ?, 'v', 'm', ?, '2026-01-01T00:00:00.000Z')",
      )
      .run(CP, connectors.length, VERSIONS[daemon]);
  }
  const setting = file.prepare(
    "INSERT INTO connector_settings (cp_id, connector_id, availability) VALUES (?, ?, ?)",
  );
  setting.run(CP, 0, station);
  connectors.forEach((connector, index) => {
    const { availability } = connector;
    setting.run(CP, index + 1, availability);
    file
      .prepare(
        "INSERT INTO connector_runtime (cp_id, connector_id, status, availability, scheduled_availability, transaction_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, '2026-01-01T00:00:00.000Z')",
      )
      .run(
        CP,
        index + 1,
        connector.status ?? (availability === "Operative" ? on : off),
        availability,
        connector.scheduled ?? null,
        connector.transaction ?? null,
      );
  });
  file.close();
  return path;
}

const settings = () =>
  Object.fromEntries(
    db!
      .all<{
        id: number;
        value: string;
      }>(
        "SELECT connector_id AS id, availability AS value FROM connector_settings WHERE cp_id = ? ORDER BY connector_id",
        [CP],
      )
      .map(({ id, value }) => [id, value]),
  );

/** Start the station over the file; a running one is stopped as the daemon
 *  stops, its connector rows stored. */
async function start(version: Version, path: string, connectors = 2) {
  if (run) {
    for (const [connectorId, connector] of run.cp.connectors) {
      run.cp.stationStore.changed({
        slice: "connector",
        connectorId,
        runtime: { ...connector.snapshotRuntime(), scenarioPosition: null },
      });
    }
    await run.dispose();
    db!.close();
  }
  db = BunSqliteDatabase.open(path);
  run = await runBehavior({
    version,
    connectors,
    database: db,
    beforeConnect: (cp) => new StationRuntime(cp).readBackConnectors(),
  });
}

/** The last status on the wire per connector since the station started. */
const reported = (): Record<number, string> => {
  const last: Record<number, string> = {};
  for (const { dir: way, action, payload } of run!.csms.frames) {
    if (way !== "CP>" || action !== "StatusNotification") continue;
    const p = payload as Record<string, string | number>;
    const id = Number(p.evseId ?? p.connectorId);
    if (id > 0) last[id] = String(p.connectorStatus ?? p.status);
  }
  return last;
};

const change = async (type: Status, id?: number) => {
  const answer = await run!.call(
    "ChangeAvailability",
    run!.version === "1.6"
      ? { connectorId: id ?? 0, type }
      : { operationalStatus: type, ...(id && { evse: { id } }) },
  );
  await run!.settle();
  return (answer.payload as { status: string }).status;
};

const wholeStation: OldConnector[] = [
  { availability: "Inoperative" },
  { availability: "Inoperative" },
];

for (const version of ["2.0.1", "2.1"] as const) {
  for (const host of ["daemon", "other host"] as const) {
    const stored = host === "daemon" ? version : undefined;

    describe(`${version}, ${host}: a station v0.10.1 left Inoperative`, () => {
      test("is Unavailable over two restarts, then station Operative brings every EVSE back", async () => {
        const path = oldFile("Inoperative", wholeStation, stored);
        for (let boot = 0; boot < 3; boot++) {
          await start(version, path);
          expect(reported()).toEqual({ 1: off, 2: off });
          expect(settings()).toEqual({
            0: "Inoperative",
            1: "Operative",
            2: "Operative",
          });
        }
        expect(await change("Operative")).toBe("Accepted");
        expect(reported()).toEqual({ 1: on, 2: on });
        await start(version, path);
        expect(reported()).toEqual({ 1: on, 2: on });
      });

      test("keeps an EVSE that this build set Inoperative, over every later restart", async () => {
        const path = oldFile("Inoperative", wholeStation, stored);
        await start(version, path);
        expect(await change("Inoperative", 1)).toBe("Accepted");
        for (let boot = 0; boot < 2; boot++) {
          await start(version, path);
          expect(reported()).toEqual({ 1: off, 2: off });
          expect(settings()).toEqual({
            0: "Inoperative",
            1: "Inoperative",
            2: "Operative",
          });
        }
        await change("Operative");
        expect(reported()).toEqual({ 1: off, 2: on });
      });

      test("an EVSE that served there keeps its transaction and its pending change", async () => {
        for (const scheduled of ["Inoperative", undefined] as const) {
          const path = oldFile(
            "Inoperative",
            [
              {
                availability: "Operative",
                status: "Charging",
                transaction: TRANSACTION,
                ...(scheduled && { scheduled }),
              },
              { availability: "Inoperative" },
            ],
            stored,
          );
          for (let boot = 0; boot < 2; boot++) {
            await start(version, path);
            const connector = run!.cp.getConnector(1)!;
            expect(connector.hasRunningTransaction).toBe(true);
            expect(connector.scheduledAvailability).toBe("Inoperative");
            expect(reported()).toEqual({ 1: "Occupied", 2: off });
          }
          run!.cp.stopTransaction(1);
          await run!.settle();
          expect(reported()).toEqual({ 1: off, 2: off });
          await change("Operative");
          expect(reported()).toEqual({ 1: on, 2: on });
          await run!.dispose();
          db!.close();
          rmSync(dir!, { recursive: true, force: true });
          run = undefined;
        }
      });

      test("an Operative station keeps the EVSE that was named alone", async () => {
        const path = oldFile(
          "Operative",
          [{ availability: "Inoperative" }, { availability: "Operative" }],
          stored,
        );
        await start(version, path);
        await start(version, path);
        expect(settings()).toEqual({
          0: "Operative",
          1: "Inoperative",
          2: "Operative",
        });
        await change("Operative");
        expect(reported()).toEqual({ 1: off, 2: on });
      });
    });
  }
}

describe("1.6: a station v0.10.1 left Inoperative", () => {
  for (const stored of ["1.6", undefined] as const) {
    test(`keeps its rows and comes back as before (${stored ? "daemon" : "other host"})`, async () => {
      const path = oldFile("Inoperative", wholeStation, stored);
      for (let boot = 0; boot < 2; boot++) {
        await start("1.6", path);
        expect(reported()).toEqual({ 1: off, 2: off });
        expect(settings()).toEqual({
          0: "Inoperative",
          1: "Inoperative",
          2: "Inoperative",
        });
      }
      await change("Operative");
      expect(reported()).toEqual({ 1: on, 2: on });
    });
  }
});

describe("the mark of the migration", () => {
  const marks = () =>
    db!.all(
      "SELECT cp_id, connector_id FROM connector_settings WHERE availability_in_force IS NOT NULL",
    );

  test("only the station row of an Inoperative station that is not stored as 1.x", () => {
    db = BunSqliteDatabase.open(oldFile("Inoperative", wholeStation, "1.6"));
    expect(marks()).toEqual([]);
    db.close();
    rmSync(dir!, { recursive: true, force: true });
    db = BunSqliteDatabase.open(oldFile("Operative", wholeStation, "2.0.1"));
    expect(marks()).toEqual([]);
    db.close();
    rmSync(dir!, { recursive: true, force: true });
    db = BunSqliteDatabase.open(oldFile("Inoperative", wholeStation, "2.0.1"));
    expect(marks()).toEqual([{ cp_id: CP, connector_id: 0 }]);
  });

  test("none in a database that is at v38 already", () => {
    const path = oldFile("Inoperative", wholeStation);
    const file = new SqliteFile(path);
    file.exec(
      "ALTER TABLE connector_settings ADD COLUMN evse_availability TEXT",
    );
    file.exec("UPDATE schema_meta SET value = '37' WHERE key = 'version'");
    file.close();
    BunSqliteDatabase.open(path).close();
    const at38 = new SqliteFile(path);
    at38.exec(
      "ALTER TABLE connector_settings DROP COLUMN availability_in_force",
    );
    at38.exec("UPDATE schema_meta SET value = '38' WHERE key = 'version'");
    at38.close();
    db = BunSqliteDatabase.open(path);
    expect(marks()).toEqual([]);
  });
});
