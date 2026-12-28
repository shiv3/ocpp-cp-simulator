import { describe, expect, it, vi } from "vitest";
import { realClock, ScaledClock, VirtualClock } from "../../../shared/clock";
import { Logger, LogType } from "../../../shared/Logger";
import { evaluateAssertions } from "../ScenarioAssertions";
import { TranscriptBuffer } from "../TranscriptBuffer";
import type { CallFrame, Frame, ResponseFrame } from "../ocpp";
import type { AssertionSpec } from "../../scenario/ScenarioTypes";

const T0 = Date.parse("2026-07-13T00:00:00.000Z");
const iso = (offsetMs: number) => new Date(T0 + offsetMs).toISOString();

function call(
  uniqueId: string,
  offsetMs: number,
  action = "Heartbeat",
  direction: "sent" | "received" = "sent",
): CallFrame {
  return {
    kind: "call",
    direction,
    uniqueId,
    action,
    payload: {},
    timestamp: iso(offsetMs),
    raw: "",
  };
}

function answer(
  uniqueId: string,
  offsetMs: number,
  kind: "callresult" | "callerror" = "callresult",
  direction: "sent" | "received" = "received",
): ResponseFrame {
  return kind === "callresult"
    ? {
        kind,
        direction,
        uniqueId,
        payload: {},
        timestamp: iso(offsetMs),
        raw: "",
      }
    : {
        kind,
        direction,
        uniqueId,
        errorCode: "InternalError",
        errorDescription: "",
        errorDetails: {},
        timestamp: iso(offsetMs),
        raw: "",
      };
}

const spec = (extra: Partial<AssertionSpec>): AssertionSpec => ({
  id: "rt",
  type: "response_time",
  action: "Heartbeat",
  maxMs: 100,
  ...extra,
});

const evaluate = (frames: Frame[], extra: Partial<AssertionSpec> = {}) =>
  evaluateAssertions([spec(extra)], frames)[0]!;

describe("response_time assertion", () => {
  it("passes an answer 1 ms inside the bound and reports the time and frames", () => {
    const result = evaluate([call("a", 0), answer("a", 99)]);
    expect(result).toMatchObject({
      status: "passed",
      measuredMs: 99,
      detail: "measured 99 ms (max 100)",
      frameRefs: [0, 1],
    });
  });

  it("passes an answer exactly at the bound", () => {
    expect(evaluate([call("a", 0), answer("a", 100)])).toMatchObject({
      status: "passed",
      measuredMs: 100,
    });
  });

  it("fails an answer 1 ms past the bound, still reporting the time", () => {
    expect(evaluate([call("a", 0), answer("a", 101)])).toMatchObject({
      status: "failed",
      measuredMs: 101,
      detail: "slowest answer 101 ms (max 100)",
      frameRefs: [0, 1],
    });
  });

  it("measures from the CALL's own answer when other traffic is interleaved", () => {
    const frames = [
      call("a", 0),
      call("b", 10, "StatusNotification"),
      answer("b", 20),
      answer("a", 90),
    ];
    expect(evaluate(frames)).toMatchObject({
      status: "passed",
      measuredMs: 90,
    });
  });

  it("takes the Nth occurrence", () => {
    const frames = [
      call("a", 0),
      answer("a", 10),
      call("b", 1000),
      answer("b", 1500),
    ];
    expect(evaluate(frames, { occurrence: 0 }).status).toBe("passed");
    expect(evaluate(frames, { occurrence: 1 })).toMatchObject({
      status: "failed",
      measuredMs: 500,
    });
    expect(evaluate(frames, { occurrence: 2 })).toMatchObject({
      status: "failed",
      detail: "no sent CALL found for action=Heartbeat (occurrence 2)",
    });
  });

  it('"any" passes when one call was in time, "all" needs every one', () => {
    const frames = [
      call("a", 0),
      answer("a", 500),
      call("b", 1000),
      answer("b", 1050),
    ];
    expect(evaluate(frames, { occurrence: "any" })).toMatchObject({
      status: "passed",
      measuredMs: 50,
      frameRefs: [0, 1, 2, 3],
    });
    expect(evaluate(frames, { occurrence: "all" })).toMatchObject({
      status: "failed",
      measuredMs: 500,
    });
    expect(evaluate(frames, { occurrence: "all", maxMs: 500 })).toMatchObject({
      status: "passed",
      measuredMs: 500,
    });
    expect(evaluate(frames, { occurrence: "any", maxMs: 49 })).toMatchObject({
      status: "failed",
      measuredMs: 50,
    });
  });

  describe("no response", () => {
    it("fails a CALL that was never answered, with no measured time", () => {
      const result = evaluate([call("a", 0)]);
      expect(result.status).toBe("failed");
      expect(result.detail).toContain("no answer for 1 Heartbeat CALL(s)");
      expect(result.measuredMs).toBeUndefined();
      expect(result.frameRefs).toEqual([0]);
    });

    it("an answer to another uniqueId is not this CALL's answer", () => {
      expect(evaluate([call("a", 0), answer("zzz", 5)]).status).toBe("failed");
    });

    it('"all" fails when one CALL is unanswered even if the others were fast', () => {
      const result = evaluate([call("a", 0), answer("a", 5), call("b", 10)], {
        occurrence: "all",
      });
      expect(result.status).toBe("failed");
      expect(result.detail).toContain("no answer for 1 Heartbeat CALL(s)");
      expect(result.measuredMs).toBe(5);
    });

    it('"any" still passes on an answered fast CALL next to an unanswered one', () => {
      expect(
        evaluate([call("a", 0), call("b", 10), answer("b", 20)], {
          occurrence: "any",
        }).status,
      ).toBe("passed");
    });

    it("a repeated uniqueId: the answer to the later CALL is not the earlier one's", () => {
      const frames = [call("a", 0), call("a", 50), answer("a", 60)];
      const first = evaluate(frames);
      expect(first.status).toBe("failed");
      expect(first.detail).toContain("no answer for 1 Heartbeat CALL(s)");
      expect(evaluate(frames, { occurrence: 1 })).toMatchObject({
        status: "passed",
        measuredMs: 10,
      });
    });

    it('"any" with nothing answered fails', () => {
      const result = evaluate([call("a", 0)], { occurrence: "any" });
      expect(result).toMatchObject({
        status: "failed",
        detail: "none of the 1 Heartbeat CALL(s) was answered",
      });
    });

    it("fails when the action was never called", () => {
      expect(evaluate([], {})).toMatchObject({
        status: "failed",
        detail: "no sent CALL found for action=Heartbeat (occurrence 0)",
      });
      expect(evaluate([], { occurrence: "all" }).detail).toBe(
        "no sent CALL found for action=Heartbeat",
      );
    });
  });

  it("counts a CALLERROR as an answer", () => {
    expect(
      evaluate([call("a", 0), answer("a", 30, "callerror")]),
    ).toMatchObject({ status: "passed", measuredMs: 30 });
  });

  it("reads CALLs the CSMS sent when direction is received", () => {
    const frames = [
      call("c", 0, "Reset", "received"),
      answer("c", 40, "callresult", "sent"),
    ];
    expect(
      evaluate(frames, { action: "Reset", direction: "received" }),
    ).toMatchObject({ status: "passed", measuredMs: 40 });
    expect(evaluate(frames, { action: "Reset" }).status).toBe("failed");
  });

  it("a malformed spec fails with a reason instead of throwing", () => {
    for (const bad of [
      { maxMs: undefined },
      { maxMs: -1 },
      { maxMs: Number.NaN },
      { maxMs: "100" as unknown as number },
      { action: undefined },
    ]) {
      const result = evaluate([call("a", 0), answer("a", 1)], bad);
      expect(result.status).toBe("failed");
      expect(result.detail).toContain(
        "requires 'action' and a non-negative 'maxMs'",
      );
    }
  });

  it("fails when a timestamp cannot be read", () => {
    const broken = { ...answer("a", 1), timestamp: "not a time" };
    expect(evaluate([call("a", 0), broken]).detail).toContain(
      "no usable timestamp",
    );
  });

  it("severity warning is kept on the result", () => {
    expect(
      evaluate([call("a", 0), answer("a", 500)], { severity: "warning" }),
    ).toMatchObject({ status: "failed", severity: "warning" });
  });

  it("prefers the station-clock stamp over the log timestamp", () => {
    // Wall timestamps are equal (a virtual run logs in no time); `at` differs.
    const c = { ...call("a", 0), at: 1_000 };
    const a = { ...answer("a", 0), at: 1_101 };
    expect(evaluate([c, a])).toMatchObject({
      status: "failed",
      measuredMs: 101,
    });
  });
});

describe("response_time on a scaled clock (#1739)", () => {
  it("measures the wall time the CSMS took, though the lines carry station time", () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-27T00:00:00Z") });
    try {
      const clock = new ScaledClock(600, realClock, Date.parse("2031-01-01"));
      const logger = new Logger();
      logger.setClock(clock);
      const buffer = new TranscriptBuffer(logger, clock);
      buffer.start();
      logger.info('Sent: [2,"hb-1","Heartbeat",{}]', LogType.WEBSOCKET);
      vi.advanceTimersByTime(250);
      logger.info('Received: [3,"hb-1",{}]', LogType.WEBSOCKET);
      buffer.stop();
      expect(buffer.frames[1]!.timestamp).toBe("2031-01-01T00:02:30.000Z");
      expect(evaluate([...buffer.frames], { maxMs: 250 })).toMatchObject({
        status: "passed",
        measuredMs: 250,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("response_time on a virtual-clock transcript", () => {
  /** A fake CSMS that answers `delayMs` of virtual time after the CALL. */
  async function transcriptWithDelay(delayMs: number | null) {
    const clock = new VirtualClock();
    const logger = new Logger();
    const buffer = new TranscriptBuffer(logger, clock);
    buffer.start();
    logger.info('Sent: [2,"hb-1","Heartbeat",{}]', LogType.WEBSOCKET);
    if (delayMs !== null) {
      clock.setTimeout(
        () =>
          logger.info(
            'Received: [3,"hb-1",{"currentTime":"x"}]',
            LogType.WEBSOCKET,
          ),
        delayMs,
      );
    }
    await clock.advanceBy(60_000);
    buffer.stop();
    return buffer.frames;
  }

  it("measures the simulated delay, not the wall time the test took", async () => {
    const frames = await transcriptWithDelay(2_500);
    expect(frames).toHaveLength(2);
    expect(evaluate([...frames], { maxMs: 2_500 })).toMatchObject({
      status: "passed",
      measuredMs: 2_500,
    });
    expect(evaluate([...frames], { maxMs: 2_499 })).toMatchObject({
      status: "failed",
      measuredMs: 2_500,
    });
  });

  it("an answer that never comes is a failure at any bound", async () => {
    const frames = await transcriptWithDelay(null);
    expect(frames).toHaveLength(1);
    expect(evaluate([...frames], { maxMs: 1_000_000 }).status).toBe("failed");
  });

  it("a buffer without a clock, or on the platform clock, adds no station stamp", async () => {
    const logger = new Logger();
    const plain = new TranscriptBuffer(logger);
    plain.start();
    logger.info('Sent: [2,"x","Heartbeat",{}]', LogType.WEBSOCKET);
    plain.stop();
    expect(plain.frames[0]).not.toHaveProperty("at");
  });

  describe("cannot measure", () => {
    it("an answer stamped before its CALL fails instead of passing", () => {
      const result = evaluate([call("a", 100), answer("a", 40)]);
      expect(result.status).toBe("failed");
      expect(result.detail).toContain("cannot measure Heartbeat");
      expect(result.measuredMs).toBeUndefined();
    });
  });

  describe('occurrence "all" on other assertion types', () => {
    // payload_match takes "all" since schema 1.14 (every CALL must match);
    // payloadMatchAssertion.test.ts covers it.
    it.each(["ocpp_sent", "ocpp_received", "response_status"] as const)(
      "%s fails with a clear reason instead of checking the first CALL",
      (type) => {
        const result = evaluateAssertions(
          [
            {
              id: "x",
              type,
              action: "Heartbeat",
              payload: {},
              occurrence: "all",
            },
          ],
          [call("a", 0), answer("a", 5)],
        )[0]!;
        expect(result.status).toBe("failed");
        expect(result.detail).toContain(
          '"all" is only supported by response_time',
        );
      },
    );
  });
});
