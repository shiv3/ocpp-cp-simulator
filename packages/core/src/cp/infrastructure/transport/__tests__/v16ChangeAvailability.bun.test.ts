import { describe, expect, it } from "bun:test";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { OCPPStatus } from "../../../domain/types/OcppTypes";
import { answerTo, type MockCsms, startMockCsms } from "./mockCsms";
import {
  answerEverythingElse,
  bootedChargePoint,
  callOf,
  callsOf,
} from "./stationHarness";

/**
 * OCPP 1.6 ChangeAvailability (§5.2, §4.9): the availability the Central
 * System set is what the StatusNotifications report, also once a
 * transaction the change was Scheduled behind has ended.
 */

let sentinels = 0;

/** Wait until every frame the station wrote so far has arrived. */
async function drainWire(cp: ChargePoint, csms: MockCsms): Promise<void> {
  const vendorId = `sentinel-avail-${++sentinels}`;
  void cp
    .sendOcppCall({ action: "DataTransfer", payload: { vendorId } })
    .catch(() => undefined);
  await csms.waitForFrame(
    (f) =>
      callOf("DataTransfer")(f) &&
      (f[3] as { vendorId?: string }).vendorId === vendorId,
  );
}

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** `connectorId:status` of every StatusNotification sent after `from`. */
function statusesSince(csms: MockCsms, from: number): string[] {
  return callsOf(csms, "StatusNotification")
    .slice(from)
    .map((f) => {
      const p = f[3] as { connectorId: number; status: string };
      return `${p.connectorId}:${p.status}`;
    });
}

/** A booted 1.6 station with a running transaction on connector 1. */
async function stationWithTransaction(id: string, connectors = 1) {
  const csms = startMockCsms();
  const cp = await bootedChargePoint(csms, id, "OCPP-1.6J", { connectors });
  cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
  const stopAnswering = answerEverythingElse(csms, ["StartTransaction"]);
  void cp.startTransaction("TAG-AVAIL", 1);
  const start = await csms.waitForCall("StartTransaction");
  csms.replyCallResult(start.messageId, {
    transactionId: 4242,
    idTagInfo: { status: "Accepted" },
  });
  await until(
    () => cp.getConnector(1)?.transaction?.id === 4242,
    "the accepted transaction id",
  );
  await drainWire(cp, csms);
  return {
    csms,
    cp,
    async stop() {
      stopAnswering();
      cp.disconnect();
      await csms.stop();
    },
  };
}

async function changeAvailability(
  csms: MockCsms,
  messageId: string,
  connectorId: number,
  type: "Operative" | "Inoperative",
): Promise<unknown> {
  csms.send([2, messageId, "ChangeAvailability", { connectorId, type }]);
  const answer = await csms.waitForFrame(answerTo(messageId));
  return answer[2];
}

describe("OCPP 1.6 Scheduled ChangeAvailability", () => {
  it("StopTransaction.conf leaves the connector Unavailable once the scheduled Inoperative applied", async () => {
    const s = await stationWithTransaction("CP16-AVAIL-F1");
    try {
      expect(
        await changeAvailability(s.csms, "avail-f1", 1, "Inoperative"),
      ).toEqual({ status: "Scheduled" });

      s.cp.stopTransaction(1, "Local");
      await s.csms.waitForCall("StopTransaction");
      // answerEverythingElse answers the StopTransaction.req; wait for the
      // conf to be processed before reading the result.
      await drainWire(s.cp, s.csms);
      await drainWire(s.cp, s.csms);

      const connector = s.cp.getConnector(1);
      expect(connector?.availability).toBe("Inoperative");
      expect(connector?.status).toBe(OCPPStatus.Unavailable);
      const statuses = statusesSince(s.csms, 0).filter((x) =>
        x.startsWith("1:"),
      );
      expect(statuses.at(-1)).toBe("1:Unavailable");
    } finally {
      await s.stop();
    }
  });
  it("answers Accepted for the state the busy connector is already in, and drops a pending opposite change (§5.2)", async () => {
    const s = await stationWithTransaction("CP16-AVAIL-SAME");
    try {
      expect(
        await changeAvailability(s.csms, "avail-same-1", 1, "Operative"),
      ).toEqual({ status: "Accepted" });
      expect(
        await changeAvailability(s.csms, "avail-same-2", 1, "Inoperative"),
      ).toEqual({ status: "Scheduled" });
      // Back to the state it is in: Accepted, the Inoperative is dropped.
      expect(
        await changeAvailability(s.csms, "avail-same-3", 1, "Operative"),
      ).toEqual({ status: "Accepted" });

      s.cp.stopTransaction(1, "Local");
      await s.csms.waitForCall("StopTransaction");
      await drainWire(s.cp, s.csms);
      await drainWire(s.cp, s.csms);

      expect(s.cp.getConnector(1)?.availability).toBe("Operative");
      expect(s.cp.getConnector(1)?.status).toBe(OCPPStatus.Available);
    } finally {
      await s.stop();
    }
  });
  it("goes from Finishing straight to Unavailable when the stop applies a scheduled Inoperative (§4.9 F8)", async () => {
    const s = await stationWithTransaction("CP16-AVAIL-F8");
    try {
      expect(
        await changeAvailability(s.csms, "avail-f8", 1, "Inoperative"),
      ).toEqual({ status: "Scheduled" });
      const from = callsOf(s.csms, "StatusNotification").length;

      s.cp.stopTransaction(1, "Local");
      await s.csms.waitForCall("StopTransaction");
      await drainWire(s.cp, s.csms);
      await drainWire(s.cp, s.csms);

      expect(statusesSince(s.csms, from)).toEqual([
        "1:Finishing",
        "1:Unavailable",
      ]);
    } finally {
      await s.stop();
    }
  });
});
