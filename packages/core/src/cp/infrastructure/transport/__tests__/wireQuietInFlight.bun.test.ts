import { afterEach, describe, expect, it } from "bun:test";
import { OCPPStatus } from "../../../domain/types/OcppTypes";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { waitForWireQuiet } from "../../../application/verification/wireQuiet";
import { startMockCsms, type MockCsms, type OcppFrame } from "./mockCsms";
import { answerEverythingElse, bootedChargePoint } from "./stationHarness";

/**
 * The wait at the end of a scenario starts from the CALLs that are written and
 * unanswered at that moment (1.6 serial queue, 2.x pipeline), not only from the
 * ones it sees going out afterwards. A CALL queued behind the unanswered one
 * goes out when the answer arrives and re-arms the wait.
 */

/** The frames the CSMS holds back: the CALL in flight, and the one behind it. */
const HELD: Record<string, (frame: OcppFrame) => boolean> = {
  "OCPP-1.6J": (frame) =>
    frame[2] === "StartTransaction" ||
    (frame[2] === "StatusNotification" &&
      (frame[3] as { status?: string }).status === "Charging"),
  "OCPP-2.0.1": (frame) => frame[2] === "TransactionEvent",
};

let csms: MockCsms;
let cp: ChargePoint;
let stop: () => void = () => undefined;

afterEach(async () => {
  stop();
  cp.disconnect();
  await csms.stop();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const answerOf = (frame: OcppFrame): object =>
  frame[2] === "StartTransaction"
    ? { transactionId: 7, idTagInfo: { status: "Accepted" } }
    : {};

async function station(version: string): Promise<OcppFrame[]> {
  csms = startMockCsms();
  cp = await bootedChargePoint(csms, `CP-QUIET-${version}`, version);
  cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
  const held = HELD[version]!;
  stop = answerEverythingElse(csms, held);
  const frames: OcppFrame[] = [];
  void cp.startTransaction("TAG", 1);
  const first = await csms.waitForFrame(
    (frame) => frame[0] === 2 && held(frame),
  );
  frames.push(first);
  // Work queued behind the CALL in flight.
  if (version === "OCPP-2.0.1")
    cp.updateConnectorStatus(1, OCPPStatus.Charging);
  return frames;
}

for (const version of ["OCPP-1.6J", "OCPP-2.0.1"]) {
  describe(`${version}: wait at the end of a scenario`, () => {
    it("waits for a CALL written before it began, and for what goes out behind it", async () => {
      const [first] = await station(version);
      const began = Date.now();
      const outcome = waitForWireQuiet(cp, { quietMs: 250, maxMs: 5_000 });
      await sleep(400);
      csms.replyCallResult(first![1] as string, answerOf(first!));
      const held = HELD[version]!;
      const second = await csms.waitForFrame(
        (frame) => frame[0] === 2 && held(frame) && frame[1] !== first![1],
        2_000,
      );
      await sleep(300);
      csms.replyCallResult(second[1] as string, answerOf(second));
      const answeredAt = Date.now();
      const result = await outcome;
      expect(result).toEqual({ reason: "quiet", outstandingCalls: 0 });
      expect(answeredAt - began).toBeGreaterThanOrEqual(700);
      expect(Date.now() - answeredAt).toBeGreaterThanOrEqual(240);
    }, 20_000);

    it("a CALL that is never answered ends the wait at maxMs", async () => {
      await station(version);
      const began = Date.now();
      const result = await waitForWireQuiet(cp, {
        quietMs: 250,
        maxMs: 1_000,
      });
      expect(result).toEqual({ reason: "timeout", outstandingCalls: 1 });
      expect(Date.now() - began).toBeGreaterThanOrEqual(950);
      // Well under the default maxMs (2 s), with room for a slow runner.
      expect(Date.now() - began).toBeLessThan(1_900);
    }, 20_000);
  });
}
