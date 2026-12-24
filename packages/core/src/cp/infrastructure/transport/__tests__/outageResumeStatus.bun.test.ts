import { describe, expect, it } from "bun:test";
import { startMockCsms } from "./mockCsms";
import {
  answerEverythingElse,
  bootedChargePoint,
  callOf,
} from "./stationHarness";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { OCPPStatus } from "../../../domain/types/OcppTypes";

/**
 * 2.x resume without a boot (#702): a connector that the connection loss made
 * Unavailable gets back the status it had at the drop only if nothing changed
 * meanwhile. A transaction that ended while offline must not bring it back as
 * Charging (OCPP 2.0.1 B04.FR.02: report the status the connector has now).
 */

const TIMEOUT = 10_000;

const closedOnce = (cp: ChargePoint) =>
  new Promise((resolve) => cp.events.once("disconnected", resolve));

async function waitOnline(cp: ChargePoint): Promise<void> {
  const deadline = Date.now() + TIMEOUT;
  while (!cp.isOnline()) {
    if (Date.now() > deadline) throw new Error("not reconnected in time");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("resume after a lost link", () => {
  it("2.0.1: a transaction ended offline does not come back as Charging", async () => {
    const csms = startMockCsms();
    const cp = await bootedChargePoint(csms, "CP-RESUME-1", "OCPP-2.0.1");
    cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
    const stopAnswering = answerEverythingElse(csms, []);
    try {
      await cp.startTransaction("TAG-1", 1);
      await csms.waitForFrame(
        (frame) =>
          callOf("TransactionEvent")(frame) &&
          (frame[3] as { eventType?: string }).eventType === "Started",
      );
      cp.updateConnectorStatus(1, OCPPStatus.Charging);

      const closed = closedOnce(cp);
      csms.closeCurrentConnection(1011);
      await closed;

      cp.stopTransaction(1);
      // A reconnect attempt that fails closes its socket: the same teardown
      // again, within the same outage.
      cp["_parts"].outage.teardownAfterClose();
      const mark = csms.received.length;
      await waitOnline(cp);
      await new Promise((resolve) => setTimeout(resolve, 300));
      const after = cp.getConnector(1);
      const reported = csms.received
        .slice(mark)
        .filter(callOf("StatusNotification"))
        .map(
          (frame) => (frame[3] as { connectorStatus?: string }).connectorStatus,
        );
      expect(after?.transaction).toBeNull();
      expect(after?.status).not.toBe(OCPPStatus.Charging);
      expect(reported).not.toContain("Occupied");
    } finally {
      stopAnswering();
      cp.disconnect();
      await csms.stop();
    }
  }, 20_000);
});
