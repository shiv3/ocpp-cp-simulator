import { describe, expect, it } from "bun:test";
import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { migration0034ConnectorCable } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/migrations/0034-connector-cable";
import { CLIChargePointService } from "../service";
import { testCpInit } from "./testCpInit";

/** A cable that is plugged in stays plugged in across a daemon restart: a
 *  second service over the same database. Nothing here connects. */
const INIT = testCpInit({ cpId: "cable-cp" });

const connectorOf = (service: CLIChargePointService) =>
  (
    service as unknown as {
      _chargePoint: {
        connectors: Map<number, { evConnection: string; status: string }>;
      };
    }
  )._chargePoint.connectors.get(1)!;

const storedCable = (db: BunSqliteDatabase) =>
  db.get<{ cable_plugged: number | null }>(
    "SELECT cable_plugged FROM connector_runtime WHERE cp_id = ? AND connector_id = 1",
    [INIT.cpId],
  )?.cable_plugged;

function restart(db: BunSqliteDatabase): CLIChargePointService {
  const service = new CLIChargePointService(INIT, db);
  service.restoreConnectorRuntimeFromDatabase();
  return service;
}

describe("the cable across a daemon restart", () => {
  it("is stored when it goes in and out, and comes back without a status change", () => {
    const db = BunSqliteDatabase.open(":memory:");
    const first = new CLIChargePointService(INIT, db);
    const status = connectorOf(first).status;
    first.evPlugIn(1);
    expect(storedCable(db)).toBe(1);

    const second = restart(db);
    expect(connectorOf(second).evConnection).toBe("connected-ready");
    expect(connectorOf(second).status).toBe(status);

    second.evDisconnected(1);
    expect(storedCable(db)).toBe(0);
    expect(connectorOf(restart(db)).evConnection).toBe("disconnected");
  });

  it("is inferred from a row written before the column existed", () => {
    const db = BunSqliteDatabase.open(":memory:");
    new CLIChargePointService(INIT, db).evPlugIn(1);
    db.exec("ALTER TABLE connector_runtime DROP COLUMN cable_plugged");
    migration0034ConnectorCable.up(db);
    expect(storedCable(db)).toBeNull();
    expect(connectorOf(restart(db)).evConnection).toBe("disconnected");

    db.run(
      "UPDATE connector_runtime SET status = 'Preparing', facts_json = NULL",
      [],
    );
    expect(connectorOf(restart(db)).evConnection).toBe("connected-ready");
  });
});
