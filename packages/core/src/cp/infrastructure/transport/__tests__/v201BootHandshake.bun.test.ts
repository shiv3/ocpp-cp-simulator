import { describe, it, expect } from "bun:test";
import { normalizeTranscript } from "./mockCsms";
import { frameArray, receivedFrames, startMemoryCsms } from "./memoryCsms";
import { createChargePoint } from "../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";

describe("OCPP 2.0.1 boot handshake", () => {
  it("boots, accepts, then reports station and connector availability", async () => {
    const server = startMemoryCsms({
      version: "2.0.1",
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
      "CP201",
      DefaultBootNotification,
      2,
      server.url,
      null,
      null,
      null,
      {},
      [],
      "OCPP-2.0.1",
      {},
    );
    cp.events.on("error", () => undefined);

    try {
      cp.connect();
      const csms = await server.connected;

      const boot = await csms.waitForCall("BootNotification");
      expect(receivedFrames(csms)[0][2]).toBe("BootNotification");
      expect(boot.payload).toMatchObject({
        reason: "PowerUp",
        chargingStation: {
          model: "Model",
          vendorName: "Vendor",
        },
      });

      // B01.FR.05: connectors only; the station scope (evseId 0) has no
      // StatusNotification (#703).
      for (const evseId of [1, 2]) {
        const status = frameArray(
          await csms.waitForFrame(
            (f) =>
              f.direction === "in" &&
              f.frame.kind === "call" &&
              f.frame.action === "StatusNotification" &&
              (f.frame.payload as { evseId?: number; connectorId?: number })
                .evseId === evseId &&
              (f.frame.payload as { evseId?: number; connectorId?: number })
                .connectorId === 1,
          ),
        );
        expect(status[3]).toMatchObject({
          evseId,
          connectorId: 1,
          connectorStatus: "Available",
        });
      }

      expect(normalizeTranscript(receivedFrames(csms))).toMatchSnapshot();
    } finally {
      cp.disconnect();
      server.stop();
    }
  });
});
