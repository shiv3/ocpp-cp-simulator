import { describe, expect, it, vi } from "vitest";
import { Logger, LogType } from "../../../shared/Logger";
import { ScaledClock } from "../../../shared/clock";
import {
  WIRE_QUIET_ANSWER_CAP_MS,
  waitForWireQuiet,
  whenWireQuiet,
} from "../wireQuiet";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";

function fakeChargePoint(online = true): { cp: ChargePoint; logger: Logger } {
  const logger = new Logger();
  return {
    logger,
    cp: { logger, isOnline: () => online } as unknown as ChargePoint,
  };
}

const sent = (logger: Logger, id: string, action: string) =>
  logger.info(`Sent: [2,"${id}","${action}",{}]`, LogType.WEBSOCKET);
const received = (logger: Logger, id: string) =>
  logger.info(`Received: [3,"${id}",{}]`, LogType.WEBSOCKET);

describe("whenWireQuiet", () => {
  it("waits for frames that go out after the call, and for their answers", async () => {
    vi.useFakeTimers();
    try {
      const { cp, logger } = fakeChargePoint();
      let settled = false;
      void whenWireQuiet(cp, { quietMs: 250, maxMs: 5_000 }).then(() => {
        settled = true;
      });

      await vi.advanceTimersByTimeAsync(200);
      sent(logger, "a", "DataTransfer"); // queued behind another CALL

      await vi.advanceTimersByTimeAsync(1_000);
      // Unanswered: not quiet however long the silence.
      expect(settled).toBe(false);

      received(logger, "a");
      await vi.advanceTimersByTimeAsync(249);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(2);
      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up at maxMs, and does not wait on a link that is down", async () => {
    vi.useFakeTimers();
    try {
      const busy = fakeChargePoint();
      let busyDone = false;
      void whenWireQuiet(busy.cp, { quietMs: 250, maxMs: 1_000 }).then(() => {
        busyDone = true;
      });
      sent(busy.logger, "x", "StatusNotification");
      await vi.advanceTimersByTimeAsync(999);
      expect(busyDone).toBe(false);
      await vi.advanceTimersByTimeAsync(2);
      expect(busyDone).toBe(true);

      const offline = fakeChargePoint(false);
      let offlineDone = false;
      void whenWireQuiet(offline.cp, { quietMs: 250, maxMs: 5_000 }).then(
        () => {
          offlineDone = true;
        },
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(offlineDone).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("answerWithinMs keeps waiting past the default 2 s for a pending CALL", async () => {
    vi.useFakeTimers();
    try {
      const { cp, logger } = fakeChargePoint();
      let settled = false;
      void whenWireQuiet(cp, { answerWithinMs: 5_000 }).then(() => {
        settled = true;
      });
      sent(logger, "h", "Heartbeat");
      await vi.advanceTimersByTimeAsync(2_500);
      expect(settled).toBe(false); // the default maxMs (2 s) would have ended it
      received(logger, "h");
      await vi.advanceTimersByTimeAsync(300);
      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("without answerWithinMs the wait still ends at 2 s", async () => {
    vi.useFakeTimers();
    try {
      const { cp, logger } = fakeChargePoint();
      let settled = false;
      void whenWireQuiet(cp).then(() => {
        settled = true;
      });
      sent(logger, "h", "Heartbeat");
      await vi.advanceTimersByTimeAsync(2_001);
      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("answerWithinMs is capped", async () => {
    vi.useFakeTimers();
    try {
      const { cp, logger } = fakeChargePoint();
      let settled = false;
      void whenWireQuiet(cp, { answerWithinMs: 10 * 60_000 }).then(() => {
        settled = true;
      });
      sent(logger, "h", "Heartbeat");
      await vi.advanceTimersByTimeAsync(WIRE_QUIET_ANSWER_CAP_MS + 1);
      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("on a scaled clock: skipped without answerWithinMs, waits in wall time with it", async () => {
    vi.useFakeTimers();
    try {
      const { cp, logger } = fakeChargePoint();
      (cp as unknown as { clock: ScaledClock }).clock = new ScaledClock(10);
      expect(await waitForWireQuiet(cp)).toMatchObject({
        reason: "virtual_clock",
      });

      let settled = false;
      void whenWireQuiet(cp, { answerWithinMs: 5_000 }).then(() => {
        settled = true;
      });
      sent(logger, "h", "Heartbeat");
      await vi.advanceTimersByTimeAsync(2_500);
      expect(settled).toBe(false);
      received(logger, "h");
      await vi.advanceTimersByTimeAsync(300);
      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("counts a CALL written before the wait, until it is answered or no longer awaited", async () => {
    vi.useFakeTimers();
    try {
      const logger = new Logger();
      let awaiting: string[] = ["early"];
      const cp = {
        logger,
        isOnline: () => true,
        get callsAwaitingAnswer() {
          return awaiting;
        },
      } as unknown as ChargePoint;
      let outcome: unknown = null;
      void waitForWireQuiet(cp, { quietMs: 250, maxMs: 5_000 }).then((o) => {
        outcome = o;
      });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(outcome).toBeNull();
      // Its answer arrives.
      received(logger, "early");
      awaiting = [];
      await vi.advanceTimersByTimeAsync(251);
      expect(outcome).toEqual({ reason: "quiet", outstandingCalls: 0 });

      // A CALL that timed out (the station no longer awaits it) stops counting.
      awaiting = ["late"];
      outcome = null;
      void waitForWireQuiet(cp, { quietMs: 250, maxMs: 5_000 }).then((o) => {
        outcome = o;
      });
      await vi.advanceTimersByTimeAsync(300);
      expect(outcome).toBeNull();
      awaiting = [];
      await vi.advanceTimersByTimeAsync(251);
      expect(outcome).toEqual({ reason: "quiet", outstandingCalls: 0 });
    } finally {
      vi.useRealTimers();
    }
  });
});
