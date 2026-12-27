import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { migration0036ConnectorFacts } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/migrations/0036-connector-facts";
import { SCHEMA_VERSION } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/schema";
import type { ChargePoint } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";
import type { Connector } from "@ocpp-cp-simulator/core/cp/domain/connector/Connector";
import { OCPPStatus } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import { CLIChargePointService } from "../service";
import { testCpInit } from "./testCpInit";

/** What a connector shows is computed from the facts in its row; a row of an
 *  older database has only the status. Nothing here connects. */
const INIT = testCpInit({ cpId: "facts-cp" });

const TRANSACTION = JSON.stringify({
  id: 41,
  connectorId: 1,
  tagId: "TAG",
  meterStart: 100,
  meterStop: null,
  startTime: "2026-07-01T00:00:00.000Z",
  stopTime: null,
  meterSent: false,
});

/** Every station built here: one with an open session goes on sampling until it
 *  is taken down, into the tests that run after these. */
const built: CLIChargePointService[] = [];
function build(db: BunSqliteDatabase): CLIChargePointService {
  const service = new CLIChargePointService(INIT, db);
  built.push(service);
  return service;
}
function takeDown(): void {
  for (const service of built.splice(0)) service.cleanup(true);
}
afterEach(takeDown);

/** A moved register is stored at the next checkpoint. */
function storeOf(service: CLIChargePointService) {
  return (service as unknown as { _chargePoint: ChargePoint })._chargePoint
    .stationStore;
}

function connectorOf(service: CLIChargePointService): Connector {
  return (
    service as unknown as {
      _chargePoint: { connectors: Map<number, Connector> };
    }
  )._chargePoint.connectors.get(1)!;
}

function restart(db: BunSqliteDatabase): CLIChargePointService {
  const service = build(db);
  service.restoreConnectorRuntimeFromDatabase();
  return service;
}

const storedRow = (db: BunSqliteDatabase) =>
  db.get<{ status: string; facts_json: string | null }>(
    "SELECT status, facts_json FROM connector_runtime WHERE cp_id = ? AND connector_id = 1",
    [INIT.cpId],
  )!;

/** A database as schema v35 left it, opened by this build. */
function olderDatabase(row: {
  status: string;
  availability: string;
  transaction: string | null;
}): BunSqliteDatabase {
  const db = BunSqliteDatabase.open(":memory:");
  build(db);
  db.run("DELETE FROM connector_runtime", []);
  db.exec("ALTER TABLE connector_runtime DROP COLUMN facts_json");
  db.run(
    "INSERT INTO connector_runtime (cp_id, connector_id, status, availability, " +
      "transaction_json, cable_plugged, meter_value_wh, updated_at) " +
      "VALUES (?, 1, ?, ?, ?, 0, 1500, '2026-07-01T00:10:00.000Z')",
    [INIT.cpId, row.status, row.availability, row.transaction],
  );
  migration0036ConnectorFacts.up(db);
  migration0036ConnectorFacts.up(db);
  return db;
}

describe("the connector's facts across a daemon restart", () => {
  for (const status of Object.values(OCPPStatus)) {
    for (const availability of ["Operative", "Inoperative"]) {
      for (const transaction of [null, TRANSACTION]) {
        it(`an older row restores ${status}, ${availability}, ${transaction ? "in" : "no"} transaction, and the next save stores the facts`, () => {
          const db = olderDatabase({ status, availability, transaction });
          expect(storedRow(db).facts_json).toBeNull();

          const service = restart(db);
          const connector = connectorOf(service);
          expect(connector.status).toBe(status);
          expect(String(connector.availability)).toBe(availability);
          expect(connector.transaction?.id).toBe(transaction ? 41 : undefined);

          connector.meterValue = 1600;
          storeOf(service).checkpoint();
          expect(storedRow(db).facts_json).not.toBeNull();
          expect(storedRow(db).status).toBe(status);
          // Now the facts decide, not the status beside them.
          db.run("UPDATE connector_runtime SET status = 'Bogus'", []);
          expect(connectorOf(restart(db)).status).toBe(status);
        });
      }
    }
  }

  it("a row whose transaction has stopped, or cannot be read, restores without a session", () => {
    for (const stored of [
      JSON.stringify({
        ...JSON.parse(TRANSACTION),
        stopTime: "2026-07-01T01:00:00.000Z",
      }),
      null,
      "{",
    ]) {
      const db = olderDatabase({
        status: "Charging",
        availability: "Operative",
        transaction: TRANSACTION,
      });
      const service = restart(db);
      connectorOf(service).meterValue = 1600;
      storeOf(service).checkpoint();
      expect(JSON.parse(storedRow(db).facts_json!).inSession).toBe(true);
      db.run("UPDATE connector_runtime SET transaction_json = ?", [stored]);

      const connector = connectorOf(restart(db));
      expect(connector.hasRunningTransaction).toBe(false);
      expect(connector.record.facts.inSession).toBe(false);
      expect(String(connector.status)).toBe("Charging");
    }
  });

  it("a v35 file opens with its connectors and its local list as they were", () => {
    const dir = mkdtempSync(join(tmpdir(), "facts-v35-"));
    try {
      const path = join(dir, "state.sqlite");
      const older = BunSqliteDatabase.open(path);
      older.exec("ALTER TABLE connector_runtime DROP COLUMN facts_json");
      older.run(
        "UPDATE schema_meta SET value = '35' WHERE key = 'version'",
        [],
      );
      older.run("INSERT INTO local_auth_list VALUES (?, 4, ?)", [
        INIT.cpId,
        '{"~tag":{"status":"Accepted"}}',
      ]);
      older.run(
        "INSERT INTO connector_runtime (cp_id, connector_id, status, availability, " +
          "transaction_json, cable_plugged, meter_value_wh, updated_at) " +
          "VALUES (?, 1, 'SuspendedEV', 'Operative', ?, 1, 1500, '2026-07-01T00:10:00.000Z')",
        [INIT.cpId, TRANSACTION],
      );
      const rowsOf = (db: BunSqliteDatabase) => [
        db.all("SELECT * FROM local_auth_list"),
        db.all(
          "SELECT status, availability, transaction_json, cable_plugged, meter_value_wh FROM connector_runtime",
        ),
      ];
      const before = rowsOf(older);
      older.close();

      const db = BunSqliteDatabase.open(path);
      expect(rowsOf(db)).toEqual(before);
      expect(storedRow(db).facts_json).toBeNull();
      expect(
        db.get("SELECT value FROM schema_meta WHERE key = 'version'"),
      ).toEqual({ value: String(SCHEMA_VERSION) });
      expect(String(connectorOf(restart(db)).status)).toBe("SuspendedEV");
      takeDown();
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a row whose facts cannot be read restores from its status", () => {
    for (const facts of ["{", "null", '{"energyTransfer":"sideways"}']) {
      const db = olderDatabase({
        status: "Finishing",
        availability: "Operative",
        transaction: null,
      });
      db.run("UPDATE connector_runtime SET facts_json = ?", [facts]);
      expect(String(connectorOf(restart(db)).status)).toBe("Finishing");
    }
  });
});
