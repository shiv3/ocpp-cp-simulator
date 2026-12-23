import { describe, expect, it } from "bun:test";
import { bootedV201ChargePoint, startMockCsms } from "./mockCsms";
import { answerEverythingElse } from "./stationHarness";
import type { Transaction } from "../../../domain/connector/Transaction";

/**
 * CODE-E08: persistence follows the connector's `transactionChange` events.
 * The Started TransactionEvent stamps `cpTransactionId` / `cpNextSeqNo` on the
 * transaction after `beginTransaction` emitted, so the last snapshot a
 * listener saw had neither: a hard kill before the next event restored a
 * transaction without its id, and the next Updated minted a fresh one at
 * seqNo 0. The Started send now announces the change, as Updated does.
 */
describe("OCPP 2.0.1 Started TransactionEvent and the persisted transaction (CODE-E08)", () => {
  it("the last transactionChange after a start carries the id and the next seqNo", async () => {
    const csms = startMockCsms();
    const cp = await bootedV201ChargePoint(csms, "CP201-E08");
    const stopAnswering = answerEverythingElse(csms, []);
    try {
      cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
      const connector = cp.getConnector(1)!;
      const seen: Array<Partial<Transaction> | null> = [];
      connector.events.on("transactionChange", ({ transaction }) => {
        seen.push(
          transaction
            ? (JSON.parse(JSON.stringify(transaction)) as Partial<Transaction>)
            : null,
        );
      });
      const outcome = await cp.startTransaction("TAG-E08", 1);
      expect(outcome.started).toBe(true);
      const live = connector.transaction!;
      expect(live.cpTransactionId).toBeString();
      const last = seen.at(-1)!;
      expect(last.cpTransactionId).toBe(live.cpTransactionId);
      expect(last.cpNextSeqNo).toBe(1);
    } finally {
      stopAnswering();
      cp.disconnect();
      await csms.stop();
    }
  });
});
