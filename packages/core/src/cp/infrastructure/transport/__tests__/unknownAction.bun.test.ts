import { describe, it, expect } from "bun:test";
import { normalizeTranscript } from "./mockCsms";
import { answered, frameArray, startMemoryCsms } from "./memoryCsms";
import { createChargePoint } from "../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";

describe("OCPP 1.6 unknown action (golden)", () => {
  it("answers CALLERROR NotImplemented to an unknown CSMS action", async () => {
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
      "CP002",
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
      await answered(csms, boot.messageId);

      csms.sendRaw(JSON.stringify([2, "err-1", "TotallyUnknownAction", {}]));

      const callError = frameArray(
        await csms.waitForFrame(
          (f) =>
            f.direction === "in" &&
            f.frame.kind === "callError" &&
            f.frame.messageId === "err-1",
        ),
      );
      // Full CALLERROR frame: [4, messageId, errorCode, errorDescription, errorDetails].
      expect(callError[0]).toBe(4);
      expect(callError[2]).toBe("NotImplemented");
      expect(callError.length).toBe(5);
      // Freeze the full normalized CALLERROR frame as a golden snapshot.
      expect(normalizeTranscript([callError])).toMatchSnapshot();
    } finally {
      cp.disconnect();
      server.stop();
    }
  });
});
