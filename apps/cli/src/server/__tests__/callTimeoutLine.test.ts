import { describe, expect, it } from "vitest";

import { Logger, LogType } from "@ocpp-cp-simulator/core/cp/shared/Logger";
import { formatCallTimeoutLine } from "@ocpp-cp-simulator/core/cp/infrastructure/transport/v16/callTimeoutLine";
import { CALL_TIMEOUT_LINE, MetricsRecorder } from "../metrics/MetricsRecorder";

// The other half of the #302 contract: the core settlement test asserts that
// the 1.6 watchdog writes formatCallTimeoutLine's output as an OCPP line; this
// file asserts that the recorder counts that output.
describe("the 1.6 watchdog line reaches the timeout counter (#302)", () => {
  it("CALL_TIMEOUT_LINE matches the watchdog's wording", () => {
    const line = formatCallTimeoutLine("abc-1", "Heartbeat", 30_000);
    expect(CALL_TIMEOUT_LINE.exec(line)?.slice(1)).toEqual([
      "abc-1",
      "Heartbeat",
    ]);
  });

  it("counts one timeout per watchdog line, keyed by action", () => {
    const recorder = new MetricsRecorder();
    const logger = new Logger();
    const unsubscribe = recorder.attach({
      cpId: "TEST-CP",
      ocppVersion: "OCPP-1.6J",
      logger,
    });
    try {
      expect(recorder.callTimeouts.size).toBe(0);
      logger.warn(
        formatCallTimeoutLine("abc-1", "Heartbeat", 30_000),
        LogType.OCPP,
      );
      expect(recorder.callTimeouts.get("Heartbeat")).toBe(1);
    } finally {
      unsubscribe();
    }
  });
});
