import { describe, expect, it } from "bun:test";
import type { ChargePoint } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";
import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { CLIChargePointService } from "../service";
import { testCpInit } from "./testCpInit";

/** The ids and the seqNo of a transaction are stored in the turn that uses
 *  them: a daemon that dies right after a message goes on behind it. Nothing
 *  here connects; the messages wait in the offline queue. */
const INIT = testCpInit({ cpId: "wire-cp", ocppVersion: "OCPP-2.0.1" });

const chargePointOf = (service: CLIChargePointService) =>
  (service as unknown as { _chargePoint: ChargePoint })._chargePoint;

function stationAfterRestart(db: BunSqliteDatabase) {
  const service = new CLIChargePointService(INIT, db);
  service.restoreConnectorRuntimeFromDatabase();
  return chargePointOf(service).getConnector(1)!;
}

describe("a transaction across a daemon that dies between two messages", () => {
  it("does not end twice, nor use a seqNo twice", async () => {
    const db = BunSqliteDatabase.open(":memory:");
    const cp = chargePointOf(new CLIChargePointService(INIT, db));
    await cp.startTransaction("TAG", 1, undefined, undefined, {
      triggerReason: "RemoteStart",
    });
    const running = cp.getConnector(1)!.transaction!;
    const id = running.cpTransactionId;
    expect(id).toBe(running.sessionId!);
    expect(stationAfterRestart(db).transaction).toMatchObject({
      sessionId: id,
      cpTransactionId: id,
      cpNextSeqNo: running.cpNextSeqNo,
      stopTime: null,
    });

    // Emitted once the Ended event has been handed over, before the connector
    // is given back.
    let afterEnded: ReturnType<typeof stationAfterRestart> | undefined;
    const next = running.cpNextSeqNo!;
    cp.events.on("transactionStopped", () => {
      afterEnded = stationAfterRestart(db);
    });
    cp.stopTransaction(1);

    expect(afterEnded?.hasRunningTransaction).toBe(false);
    expect(afterEnded?.transaction).toMatchObject({
      cpTransactionId: id,
      cpNextSeqNo: next + 1,
    });
  });
});
