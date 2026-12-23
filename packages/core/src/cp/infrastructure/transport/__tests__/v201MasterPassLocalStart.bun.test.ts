import { describe, it, expect } from "bun:test";
import { startMockCsms, type MockCsms, type OcppFrame } from "./mockCsms";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { createChargePoint } from "../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";

// C12.FR.09 / C16.FR.03 (OCPP 2.0.1 Part 2): an idToken whose groupId is
// AuthCtrlr.MasterPassGroupId SHALL NOT start a transaction. The remote
// start refuses one (#598); a local start must too.

const startedFrame = (frame: OcppFrame): boolean =>
  frame[0] === 2 &&
  frame[2] === "TransactionEvent" &&
  (frame[3] as { eventType?: string }).eventType === "Started";

async function expectNoFrame(
  csms: MockCsms,
  pred: (frame: OcppFrame) => boolean,
): Promise<void> {
  try {
    const frame = await csms.waitForFrame(pred, 200);
    throw new Error(`Unexpected frame: ${JSON.stringify(frame)}`);
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "Timed out waiting for frame"
    ) {
      return;
    }
    throw error;
  }
}

async function bootedStation(csms: MockCsms, id: string): Promise<ChargePoint> {
  const cp = createChargePoint(
    id,
    DefaultBootNotification,
    1,
    csms.url,
    null,
    null,
    null,
    {},
    [],
    "OCPP-2.0.1",
    {},
  );
  cp.events.on("error", () => undefined);
  cp.connect();
  const boot = await csms.waitForCall("BootNotification");
  csms.replyCallResult(boot.messageId, {
    status: "Accepted",
    currentTime: "2026-06-24T00:00:00.000Z",
    interval: 300,
  });
  await csms.waitForFrame(
    (frame) =>
      frame[0] === 2 &&
      frame[2] === "StatusNotification" &&
      (frame[3] as { evseId?: number }).evseId === 1,
  );
  return cp;
}

async function localStartAuthorizedWithGroup(
  cp: ChargePoint,
  csms: MockCsms,
  group: string,
): Promise<{ started: boolean }> {
  const start = cp.startTransaction("OFFICER-1", 1);
  const auth = await csms.waitForCall("Authorize");
  csms.replyCallResult(auth.messageId, {
    idTokenInfo: {
      status: "Accepted",
      groupIdToken: { idToken: group, type: "Central" },
    },
  });
  return start;
}

describe("OCPP 2.0.1 master pass on a local start", () => {
  it("does not start a transaction for a token of the MasterPassGroupId group", async () => {
    const csms = startMockCsms();
    const cp = await bootedStation(csms, "CP201-MASTER-PASS");
    try {
      cp.configuration.applyChange("MasterPassGroupId", "MASTER");
      const outcome = await localStartAuthorizedWithGroup(cp, csms, "MASTER");
      expect(outcome.started).toBe(false);
      await expectNoFrame(csms, startedFrame);
      expect(cp.getConnector(1)?.transaction ?? null).toBeNull();
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("starts for a token of another group", async () => {
    const csms = startMockCsms();
    const cp = await bootedStation(csms, "CP201-MASTER-PASS-OTHER");
    try {
      cp.configuration.applyChange("MasterPassGroupId", "MASTER");
      const outcome = await localStartAuthorizedWithGroup(cp, csms, "FLEET");
      expect(outcome.started).toBe(true);
      await csms.waitForFrame(startedFrame);
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });
});
