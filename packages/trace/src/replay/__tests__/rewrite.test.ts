import { describe, expect, it } from "vitest";
import {
  TransactionIdMap,
  notImplementedFrame,
  replyFrame,
  rewritePayload,
  shiftTimestamps,
} from "../rewrite";

const opts = { raw: false, keepTimestamps: false };

describe("shiftTimestamps", () => {
  it("moves ISO date-times at any depth and leaves other strings alone", () => {
    const out = shiftTimestamps(
      {
        timestamp: "2026-01-01T10:00:00Z",
        meterValue: [
          { timestamp: "2026-01-01T10:00:05.500+00:00", v: "2026-01-01" },
        ],
        idTag: "ABC",
      },
      60_000,
    );
    expect(out).toEqual({
      timestamp: "2026-01-01T10:01:00.000Z",
      meterValue: [{ timestamp: "2026-01-01T10:01:05.500Z", v: "2026-01-01" }],
      idTag: "ABC",
    });
  });
});

describe("rewritePayload", () => {
  const payload = { timestamp: "2026-01-01T10:00:00.000Z" };
  const recorded = Date.parse("2026-01-01T10:00:00.000Z");
  const now = Date.parse("2027-05-05T00:00:00.000Z");
  it("shifts so the frame carries the send time", () => {
    expect(rewritePayload(payload, recorded, now, opts)).toEqual({
      timestamp: "2027-05-05T00:00:00.000Z",
    });
  });
  it("keeps timestamps with keepTimestamps, raw, or without a recorded time", () => {
    expect(
      rewritePayload(payload, recorded, now, { ...opts, keepTimestamps: true }),
    ).toBe(payload);
    expect(rewritePayload(payload, recorded, now, { ...opts, raw: true })).toBe(
      payload,
    );
    expect(rewritePayload(payload, undefined, now, opts)).toBe(payload);
  });
});

describe("TransactionIdMap", () => {
  it("replaces the id in MeterValues and StopTransaction only", () => {
    const m = new TransactionIdMap();
    m.learn(
      { transactionId: 7, idTagInfo: {} },
      { transactionId: 901, idTagInfo: {} },
    );
    expect(
      m.apply("MeterValues", { connectorId: 1, transactionId: 7 }),
    ).toEqual({ connectorId: 1, transactionId: 901 });
    expect(m.apply("StopTransaction", { transactionId: 7 })).toEqual({
      transactionId: 901,
    });
    expect(m.apply("StatusNotification", { transactionId: 7 })).toEqual({
      transactionId: 7,
    });
    expect(m.apply("MeterValues", { transactionId: 8 })).toEqual({
      transactionId: 8,
    });
    expect(m.apply("MeterValues", { connectorId: 1 })).toEqual({
      connectorId: 1,
    });
  });
  it("ignores a pair that lacks an id", () => {
    const m = new TransactionIdMap();
    m.learn(undefined, { transactionId: 1 });
    expect(m.apply("MeterValues", { transactionId: 7 })).toEqual({
      transactionId: 7,
    });
  });
});

describe("replyFrame", () => {
  const reply = {
    kind: "CALLRESULT" as const,
    payload: { status: "Accepted" },
    raw: '[3,"old",{"status":"Accepted"}]',
  };
  it("answers with the live id", () => {
    expect(JSON.parse(replyFrame(reply, "live", 0, opts))).toEqual([
      3,
      "live",
      { status: "Accepted" },
    ]);
  });
  it("raw keeps the recorded text and corrects only the id", () => {
    expect(
      JSON.parse(replyFrame(reply, "live", 0, { ...opts, raw: true })),
    ).toEqual([3, "live", { status: "Accepted" }]);
  });
  it("rebuilds a CALLERROR", () => {
    expect(
      JSON.parse(
        replyFrame(
          {
            kind: "CALLERROR",
            payload: undefined,
            errorCode: "NotSupported",
            errorDescription: "x",
          },
          "live",
          0,
          opts,
        ),
      ),
    ).toEqual([4, "live", "NotSupported", "x", {}]);
    expect(JSON.parse(notImplementedFrame("z"))).toEqual([
      4,
      "z",
      "NotImplemented",
      "",
      {},
    ]);
  });
});
