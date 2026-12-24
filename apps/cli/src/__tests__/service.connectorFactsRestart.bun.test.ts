import { describe, expect, it } from "bun:test";
import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { migration0036ConnectorFacts } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/migrations/0036-connector-facts";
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

function connectorOf(service: CLIChargePointService): Connector {
  return (
    service as unknown as {
      _chargePoint: { connectors: Map<number, Connector> };
    }
  )._chargePoint.connectors.get(1)!;
}

function restart(db: BunSqliteDatabase): CLIChargePointService {
  const service = new CLIChargePointService(INIT, db);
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
  new CLIChargePointService(INIT, db);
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
          expect(storedRow(db).facts_json).not.toBeNull();
          expect(storedRow(db).status).toBe(status);
          // Now the facts decide, not the status beside them.
          db.run("UPDATE connector_runtime SET status = 'Bogus'", []);
          expect(connectorOf(restart(db)).status).toBe(status);
        });
      }
    }
  }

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
