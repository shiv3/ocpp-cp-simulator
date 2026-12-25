import { describe, it, expect } from "bun:test";
import { frameArray, receivedFrames, startMemoryCsms } from "./memoryCsms";
import { createChargePoint } from "../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";

describe("OCPP 2.1 boot handshake", () => {
  it("uses the v201-shaped boot and post-boot status frames", async () => {
    const server = startMemoryCsms({
      version: "2.1",
      answers: {
        BootNotification: {
          status: "Accepted",
          currentTime: "2026-06-24T00:00:00.000Z",
          interval: 300,
        },
        StatusNotification: {},
      },
    });
    const cp = createChargePoint(
      "CP21",
      DefaultBootNotification,
      1,
      server.url,
      null,
      null,
      null,
      {},
      [],
      "OCPP-2.1",
      {},
    );
    cp.events.on("error", () => undefined);

    try {
      cp.connect();
      const csms = await server.connected;

      const boot = await csms.waitForCall("BootNotification");
      expect(boot.payload).toMatchObject({
        reason: "PowerUp",
        chargingStation: {
          model: "Model",
          vendorName: "Vendor",
        },
      });

      // B01.FR.05: connectors only, no station-scope StatusNotification.
      const status1 = frameArray(
        await csms.waitForFrame(
          (f) =>
            f.direction === "in" &&
            f.frame.kind === "call" &&
            f.frame.action === "StatusNotification" &&
            (f.frame.payload as { evseId?: number; connectorId?: number })
              .evseId === 1 &&
            (f.frame.payload as { evseId?: number; connectorId?: number })
              .connectorId === 1,
        ),
      );
      expect(status1[3]).toMatchObject({
        evseId: 1,
        connectorId: 1,
        connectorStatus: "Available",
      });
      expect(
        receivedFrames(csms).some(
          (frame) =>
            frame[0] === 2 &&
            frame[2] === "StatusNotification" &&
            (frame[3] as { evseId?: number }).evseId === 0,
        ),
      ).toBe(false);
    } finally {
      cp.disconnect();
      server.stop();
    }
  });
});
