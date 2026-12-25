// The tariff-* templates (OCPP 2.0.1 block I) judge the CSMS by reading the
// cost the station kept on the connector. templateExpectations.bun.test.ts
// shows that a CSMS following the declared answers passes; this file shows
// that a CSMS that reports no cost fails the run, and that the running cost
// may also come by CostUpdatedRequest (I02.FR.01 allows either).
import { describe, expect, test } from "bun:test";
import type { CsmsResponder } from "./FakeCsms";
import { Rig } from "./rig";
import { runTemplate } from "./scenarioCases";

const accepted: Record<string, CsmsResponder> = {
  Authorize: () => ({ idTokenInfo: { status: "Accepted" } }),
  TransactionEvent: () => ({ idTokenInfo: { status: "Accepted" } }),
};

async function run(
  templateId: string,
  responders: Record<string, CsmsResponder>,
): Promise<string | null> {
  const rig = await Rig.create({ version: "2.0.1", responders });
  try {
    await runTemplate(rig, templateId);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    await rig.dispose();
  }
}

describe("tariff templates", () => {
  test.concurrent(
    "I02.FR.01: tariff-running-cost-201 fails when the CSMS reports no running cost",
    async () => {
      const error = await run("tariff-running-cost-201", accepted);
      expect(error).toContain("connector.tariffCost.runningCost.amount");
    },
    60_000,
  );

  test.concurrent(
    "I02.FR.01: tariff-running-cost-201 passes with a CostUpdatedRequest instead of totalCost",
    async () => {
      const error = await run("tariff-running-cost-201", {
        ...accepted,
        TransactionEvent: (payload, { csms }) => {
          if (payload.eventType === "Updated") {
            const info = payload.transactionInfo as { transactionId: string };
            setTimeout(
              () =>
                csms.callNoWait("CostUpdated", {
                  totalCost: 0.75,
                  transactionId: info.transactionId,
                }),
              50,
            );
          }
          return { idTokenInfo: { status: "Accepted" } };
        },
      });
      expect(error).toBeNull();
    },
    60_000,
  );

  test.concurrent(
    "I03.FR.02: tariff-final-cost-201 fails when the Ended answer has no totalCost",
    async () => {
      const error = await run("tariff-final-cost-201", accepted);
      expect(error).toContain("connector.tariffCost.finalCost.amount");
    },
    60_000,
  );

  test.concurrent(
    "I03.FR.04: tariff-final-cost-201 passes with totalCost 0 (a free transaction)",
    async () => {
      const error = await run("tariff-final-cost-201", {
        ...accepted,
        TransactionEvent: (payload) =>
          payload.eventType === "Ended"
            ? { idTokenInfo: { status: "Accepted" }, totalCost: 0 }
            : { idTokenInfo: { status: "Accepted" } },
      });
      expect(error).toBeNull();
    },
    60_000,
  );
});
