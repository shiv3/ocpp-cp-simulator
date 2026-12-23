import { describe, it, expect } from "bun:test";
import { normalizeTranscript } from "./mockCsms";
import { frameArray, receivedFrames, startMemoryCsms } from "./memoryCsms";
import { createChargePoint } from "../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";

describe("OCPP 1.6 boot handshake (golden)", () => {
  it("boots, accepts, then reports connector-0 availability", async () => {
    const server = startMemoryCsms({
      version: "1.6",
      answers: {
        BootNotification: {
          currentTime: new Date(0).toISOString(),
          interval: 300,
          status: "Accepted",
        },
      },
    });
    const cp = createChargePoint(
      "CP001",
      DefaultBootNotification,
      1,
      server.url,
      null,
      null,
      null,
      {},
      [],
      "OCPP-1.6J",
      {},
    );
    try {
      cp.connect();
      const csms = await server.connected;
      // 1.6 has no answer for StatusNotification here, as before.
      csms.noAnswer("StatusNotification");

      const boot = await csms.waitForCall("BootNotification");
      expect(receivedFrames(csms)[0][2]).toBe("BootNotification");
      expect(boot.payload).toMatchObject({
        chargePointVendor: "Vendor",
        chargePointModel: "Model",
      });

      // Accepting boot triggers a post-boot StatusNotification for connector 0.
      const status = frameArray(
        await csms.waitForFrame(
          (f) =>
            f.direction === "in" &&
            f.frame.kind === "call" &&
            f.frame.action === "StatusNotification" &&
            (f.frame.payload as { connectorId?: number }).connectorId === 0,
        ),
      );
      expect((status[3] as { status?: string }).status).toBe("Available");

      // Freeze the full normalized transcript as a golden snapshot.
      expect(normalizeTranscript(receivedFrames(csms))).toMatchSnapshot();
    } finally {
      cp.disconnect();
      server.stop();
    }
  });
});
