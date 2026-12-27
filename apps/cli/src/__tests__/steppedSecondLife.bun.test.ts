import { afterEach, describe, expect, it } from "bun:test";
import type { ChargePoint } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";
import { CLIChargePointService } from "../service";
import { setProcessSteppedTime, setProcessTimeScale } from "../timeScale";
import { testCpInit } from "./testCpInit";

/** The id of the first transaction of a charge point built under `cpId`. */
async function firstTransactionId(cpId: string): Promise<string> {
  const svc = new CLIChargePointService(
    testCpInit({ cpId, ocppVersion: "OCPP-2.0.1" }),
  );
  const cp = (svc as unknown as { _chargePoint: ChargePoint })._chargePoint;
  await cp.startTransaction("TAG", 1, undefined, undefined, {
    triggerReason: "RemoteStart",
  });
  const id = cp.getConnector(1)!.transaction!.cpTransactionId!;
  svc.cleanup();
  return id;
}

const run = async () => {
  setProcessSteppedTime(Date.UTC(2030, 0, 1));
  return [
    await firstTransactionId("CP-1"),
    await firstTransactionId("CP-2"),
    await firstTransactionId("CP-1"),
    await firstTransactionId("CP-1"),
  ];
};

describe("a charge point built again under its id on a stepped clock (#1738)", () => {
  afterEach(() => setProcessTimeScale(1));

  it("draws transaction ids of its own, and a run stays repeatable", async () => {
    const ids = await run();
    expect(new Set(ids).size).toBe(4);
    expect(await run()).toEqual(ids);
  });
});
