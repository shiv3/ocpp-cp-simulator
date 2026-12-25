import { describe, expect, it } from "bun:test";
import {
  answerTo,
  bootedV201ChargePoint,
  startMockCsms,
  type MockCsms,
  type OcppFrame,
} from "./mockCsms";

function call(
  csms: MockCsms,
  messageId: string,
  action: string,
  payload: unknown,
): Promise<OcppFrame> {
  csms.send([2, messageId, action, payload]);
  return csms.waitForFrame(answerTo(messageId));
}

/**
 * Display messages over the wire (O01, O03, O05, O06): what a CSMS test
 * case sees from the station, on both 2.x versions.
 */
describe.each(["OCPP-2.0.1", "OCPP-2.1"] as const)(
  "%s display messages end to end",
  (version) => {
    it("sets, reports, replaces and clears a message", async () => {
      const csms = startMockCsms();
      const cp = await bootedV201ChargePoint(
        csms,
        `CP-DISPLAY-${version}`,
        version,
      );
      try {
        // O03.FR.06: nothing configured yet.
        expect(
          await call(csms, "get-0", "GetDisplayMessages", { requestId: 1 }),
        ).toEqual([3, "get-0", { status: "Unknown" }]);

        const info = {
          id: 7,
          priority: "InFront",
          state: "Idle",
          message: { format: "UTF8", language: "en", content: "Welcome" },
        };
        expect(
          await call(csms, "set-1", "SetDisplayMessage", { message: info }),
        ).toEqual([3, "set-1", { status: "Accepted" }]);

        // O03.FR.01-05: Accepted, then the report with the same requestId.
        expect(
          await call(csms, "get-1", "GetDisplayMessages", { requestId: 11 }),
        ).toEqual([3, "get-1", { status: "Accepted" }]);
        const notify = await csms.waitForCall("NotifyDisplayMessages");
        expect(notify.payload).toEqual({
          requestId: 11,
          messageInfo: [info],
          tbc: false,
        });
        csms.replyCallResult(notify.messageId, {});

        // O06.FR.01: same id, new parameters.
        const replacement = {
          ...info,
          priority: "NormalCycle",
          message: { format: "ASCII", content: "Replaced" },
        };
        expect(
          await call(csms, "set-2", "SetDisplayMessage", {
            message: replacement,
          }),
        ).toEqual([3, "set-2", { status: "Accepted" }]);
        expect(cp.displayMessages.list()).toEqual([replacement]);

        // O05.FR.01 / FR.02.
        expect(
          await call(csms, "clear-1", "ClearDisplayMessage", { id: 7 }),
        ).toEqual([3, "clear-1", { status: "Accepted" }]);
        expect(
          await call(csms, "clear-2", "ClearDisplayMessage", { id: 7 }),
        ).toEqual([3, "clear-2", { status: "Unknown" }]);

        // O02.FR.01: no transaction runs.
        expect(
          await call(csms, "set-3", "SetDisplayMessage", {
            message: { ...info, id: 8, transactionId: "no-such-tx" },
          }),
        ).toEqual([3, "set-3", { status: "UnknownTransaction" }]);
      } finally {
        cp.disconnect();
        await csms.stop();
      }
    });
  },
);
