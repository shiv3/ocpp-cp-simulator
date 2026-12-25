import { describe, expect, it } from "bun:test";
import { createChargePoint } from "../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";
import { outgoingV201Warning } from "../codec/validateV201";
import { startMemoryCsms } from "./memoryCsms";

describe("OCPP 2.0.1 CP-initiated DataTransfer", () => {
  it("sends a DataTransfer CALL with vendor id, message id, and string data", async () => {
    const server = startMemoryCsms({
      version: "2.0.1",
      answers: {
        BootNotification: {
          status: "Accepted",
          currentTime: "2026-06-24T00:00:00.000Z",
          interval: 300,
        },
        StatusNotification: {},
        // Answered at once: an unanswered DataTransfer rejects after 25 s,
        // and that late rejection surfaced as an unhandled error inside
        // whichever test happened to be running then.
        DataTransfer: { status: "Accepted" },
      },
    });
    const cp = createChargePoint(
      "CP201-DATA-TRANSFER",
      DefaultBootNotification,
      1,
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

      await csms.waitForCall("BootNotification");
      await csms.waitForCall("StatusNotification");

      const answer = cp.sendDataTransfer(
        "E2E",
        "scenario",
        "plain-string-data",
      );

      const dataTransfer = await csms.waitForCall("DataTransfer");

      expect(dataTransfer.payload).toEqual({
        vendorId: "E2E",
        messageId: "scenario",
        data: "plain-string-data",
      });
      expect(outgoingV201Warning("DataTransfer", dataTransfer.payload)).toBe(
        null,
      );
      expect(await answer).toEqual({ status: "Accepted" });
    } finally {
      cp.disconnect();
      server.stop();
    }
  });
});
