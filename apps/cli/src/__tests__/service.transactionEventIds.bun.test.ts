import { describe, expect, it } from "bun:test";
import type { ChargePoint } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";
import { CLIChargePointService, type CLIEvent } from "../service";
import { testCpInit } from "./testCpInit";

/** On OCPP 2.x the station names the transaction. The events say that name, so
 *  a client can match them with the TransactionEvents. Nothing here connects. */
async function session(ocppVersion: "OCPP-1.6J" | "OCPP-2.0.1" | "OCPP-2.1") {
  const svc = new CLIChargePointService(
    testCpInit({ cpId: "CP-ids", ocppVersion }),
  );
  const cp = (svc as unknown as { _chargePoint: ChargePoint })._chargePoint;
  const events: CLIEvent[] = [];
  svc.onEvent((evt) => {
    if (
      evt.event === "transaction_started" ||
      evt.event === "transaction_stopped"
    )
      events.push(evt);
  });
  const ids: (string | undefined)[] = [];
  for (let i = 0; i < 2; i++) {
    await cp.startTransaction("TAG", 1, undefined, undefined, {
      triggerReason: "RemoteStart",
    });
    ids.push(cp.getConnector(1)!.transaction?.cpTransactionId);
    cp.stopTransaction(1);
  }
  svc.cleanup();
  return { events, ids };
}

describe("transaction_started and transaction_stopped name the transaction", () => {
  for (const version of ["OCPP-2.0.1", "OCPP-2.1"] as const) {
    it(`${version}: cpTransactionId is the id of the TransactionEvents`, async () => {
      const { events, ids } = await session(version);
      expect(ids[0]).toBeString();
      expect(ids[1]).not.toBe(ids[0]!);
      expect(
        events.map((e) => [
          e.event,
          (e.data as { cpTransactionId?: string }).cpTransactionId,
        ]),
      ).toEqual([
        ["transaction_started", ids[0]],
        ["transaction_stopped", ids[0]],
        ["transaction_started", ids[1]],
        ["transaction_stopped", ids[1]],
      ]);
    });
  }

  it("OCPP 1.6: the events are as before", async () => {
    const { events } = await session("OCPP-1.6J");
    expect(events.length).toBeGreaterThan(0);
    for (const e of events) expect(e.data).not.toContainKey("cpTransactionId");
  });
});
