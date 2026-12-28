import { describe, expect, it } from "bun:test";
import type { TransactionEventRequest as TransactionEventRequestV201 } from "@open-ocpp-stack/ocpp-ts/model/v201";
import type { ChargePointEvents } from "../../../domain/charge-point/ChargePointEvents";
import { snapshotConnectorOf } from "../../../application/engine/behaviorContext";
import { answerTo, startMockCsms, type OcppFrame } from "./mockCsms";
import { bootedChargePoint } from "./stationHarness";

/**
 * OCPP 2.0.1 block I, station side, through the real message handler: the
 * tariff text of the AuthorizeResponse (I01.FR.03), the running cost of a
 * CostUpdated (I02.FR.02/03), the final cost answering the Ended event
 * (I03.FR.03), and a CostUpdated for an unknown transaction. The station
 * computes nothing; the connector snapshot shows what the CSMS sent.
 */

const eventOf =
  (eventType: TransactionEventRequestV201["eventType"]) =>
  (frame: OcppFrame): boolean =>
    frame[0] === 2 &&
    frame[2] === "TransactionEvent" &&
    (frame[3] as TransactionEventRequestV201).eventType === eventType;

describe("OCPP 2.0.1 tariff and cost (block I)", () => {
  it("shows the Authorize tariff, the CostUpdated running cost and the final cost", async () => {
    const csms = startMockCsms();
    const cp = await bootedChargePoint(csms, "CP201-COST", "OCPP-2.0.1");
    const changes: Array<ChargePointEvents["tariffCostChange"]> = [];
    cp.events.on("tariffCostChange", (e) => changes.push(e));
    try {
      const start = cp.startTransaction("TAG-COST", 1);
      const authorize = await csms.waitForCall("Authorize");
      // I01.FR.01/03
      csms.replyCallResult(authorize.messageId, {
        idTokenInfo: {
          status: "Accepted",
          personalMessage: { format: "ASCII", content: "0.25/kWh" },
        },
      });
      await start;
      const started = await csms.waitForFrame(eventOf("Started"));
      const transactionId = (started[3] as TransactionEventRequestV201)
        .transactionInfo.transactionId;
      csms.replyCallResult(started[1] as string, {});

      expect(snapshotConnectorOf(cp, 1)?.tariffCost?.tariff).toMatchObject({
        content: "0.25/kWh",
        format: "ASCII",
        source: "Authorize",
      });

      // I02.FR.02: answered with the empty CostUpdatedResponse.
      csms.send([
        2,
        "cost-1",
        "CostUpdated",
        { totalCost: 1.5, transactionId },
      ]);
      const answer = await csms.waitForFrame(answerTo("cost-1"));
      expect(answer).toEqual([3, "cost-1", {}]);
      // I02.FR.03
      expect(snapshotConnectorOf(cp, 1)?.tariffCost?.runningCost).toMatchObject(
        { amount: 1.5, source: "CostUpdated" },
      );
      expect(cp.getConnector(1)?.transaction?.tariffCost?.runningCost).toEqual(
        snapshotConnectorOf(cp, 1)?.tariffCost?.runningCost ?? null,
      );

      // A transaction the station does not know: same answer, reported.
      csms.send([
        2,
        "cost-2",
        "CostUpdated",
        { totalCost: 9, transactionId: "no-such-transaction" },
      ]);
      expect(await csms.waitForFrame(answerTo("cost-2"))).toEqual([
        3,
        "cost-2",
        {},
      ]);
      expect(changes.at(-1)).toMatchObject({
        change: "unknownTransaction",
        transactionId: "no-such-transaction",
        totalCost: 9,
        view: null,
      });

      cp.stopTransaction(cp.getConnector(1)!, "Local");
      const ended = await csms.waitForFrame(eventOf("Ended"));
      // I03.FR.02/03: the final cost comes in the answer to Ended.
      csms.replyCallResult(ended[1] as string, { totalCost: 3.2 });
      const deadline = Date.now() + 2_000;
      while (
        !changes.some((c) => c.change === "finalCost") &&
        Date.now() < deadline
      ) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(cp.getConnector(1)?.transaction).toBeNull();
      const view = snapshotConnectorOf(cp, 1)?.tariffCost;
      expect(view?.transactionId).toBe(transactionId);
      expect(view?.finalCost).toMatchObject({
        amount: 3.2,
        stoppedOffline: false,
      });
      expect(view?.tariff?.content).toBe("0.25/kWh");
      // The Authorize answer, then the connector taking it at the start.
      expect(changes.map((c) => [c.change, c.connectorId])).toEqual([
        ["tariff", null],
        ["tariff", 1],
        ["runningCost", 1],
        ["unknownTransaction", null],
        ["finalCost", 1],
      ]);
      expect(changes.map((c) => c.change)).toEqual([
        "tariff",
        "tariff",
        "runningCost",
        "unknownTransaction",
        "finalCost",
      ]);
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });
});
