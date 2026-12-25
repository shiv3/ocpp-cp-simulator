import { describe, it, expect } from "bun:test";
import { normalizeTranscript } from "./mockCsms";
import { answered, frameArray, startMemoryCsms } from "./memoryCsms";
import { createChargePoint } from "../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";

describe("OCPP 2.0.1 unknown action", () => {
  it("answers CALLERROR NotImplemented to an unsupported CSMS action", async () => {
    const server = startMemoryCsms({
      version: "2.0.1",
      answers: {
        BootNotification: {
          status: "Accepted",
          currentTime: new Date(0).toISOString(),
          interval: 300,
        },
        StatusNotification: {},
      },
    });
    const cp = createChargePoint(
      "CP201-UNKNOWN",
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
      const boot = await csms.waitForCall("BootNotification");
      await answered(csms, boot.messageId);

      csms.sendRaw(
        JSON.stringify([2, "err-201-1", "TotallyUnknownAction", {}]),
      );

      const callError = frameArray(
        await csms.waitForFrame(
          (f) =>
            f.direction === "in" &&
            f.frame.kind === "callError" &&
            f.frame.messageId === "err-201-1",
        ),
      );
      expect(callError).toEqual([
        4,
        "err-201-1",
        "NotImplemented",
        "This action is not supported",
        {},
      ]);
      expect(normalizeTranscript([callError])).toMatchSnapshot();
    } finally {
      cp.disconnect();
      server.stop();
    }
  });
});
