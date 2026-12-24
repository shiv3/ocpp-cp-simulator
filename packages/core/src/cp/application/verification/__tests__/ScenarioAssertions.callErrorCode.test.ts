import { describe, expect, it } from "vitest";
import { Logger, LogType } from "../../../shared/Logger";
import { evaluateAssertions } from "../ScenarioAssertions";
import { TranscriptBuffer } from "../TranscriptBuffer";
import {
  formatRawFrameOutcome,
  parseRawFrameOutcome,
  type RawFrameOutcomeRecord,
} from "../rawFrameOutcome";
import type { Frame } from "../ocpp";
import type { AssertionSpec } from "../../scenario/ScenarioTypes";

const SPEC: AssertionSpec = {
  id: "bad",
  type: "callerror_code",
  node: "raw",
  errorCodes: ["NotImplemented"],
  warnCodes: ["NotSupported"],
};

const record = (
  extra: Partial<RawFrameOutcomeRecord> = {},
): RawFrameOutcomeRecord => ({
  node: "raw",
  frame: '[2,"x-1","NoSuchAction",{}]',
  messageId: "x-1",
  partialId: null,
  waitMs: 5000,
  reply: null,
  closed: null,
  replies: 0,
  unmatched: [],
  ...extra,
});

const judge = (
  outcome: RawFrameOutcomeRecord | undefined,
  spec: AssertionSpec = SPEC,
) => evaluateAssertions([spec], [] as Frame[], outcome ? [outcome] : [])[0];

describe("callerror_code (#1169)", () => {
  it("passes on a CALLERROR with an accepted code", () => {
    const r = judge(record({ reply: [4, "x-1", "NotImplemented", "no", {}] }));
    expect(r.status).toBe("passed");
    expect(r.severity).toBe("failure");
    expect(r.detail).toContain("NotImplemented");
  });

  it("warns on a tolerated code", () => {
    const r = judge(record({ reply: [4, "x-1", "NotSupported", "", {}] }));
    expect(r).toMatchObject({ status: "failed", severity: "warning" });
  });

  it("fails on any other code and lists the accepted and tolerated ones", () => {
    const r = judge(record({ reply: [4, "x-1", "InternalError", "", {}] }));
    expect(r).toMatchObject({ status: "failed", severity: "failure" });
    expect(r.detail).toContain("expected NotImplemented");
    expect(r.detail).toContain("tolerated: NotSupported");
  });

  it("fails on a CALLRESULT", () => {
    const r = judge(record({ reply: [3, "x-1", { currentTime: "t" }] }));
    expect(r).toMatchObject({ status: "failed", severity: "failure" });
    expect(r.detail).toContain("CALLRESULT");
  });

  it("a closed socket is a failure unless the template makes it a warning", () => {
    const closed = record({ closed: "network" });
    expect(judge(closed)).toMatchObject({
      status: "failed",
      severity: "failure",
    });
    expect(judge(closed, { ...SPEC, onClosed: "warning" })).toMatchObject({
      status: "failed",
      severity: "warning",
    });
    expect(judge(closed).detail).toContain("closed the WebSocket (network)");
  });

  it("silence is a failure unless the template makes it a warning", () => {
    expect(judge(record())).toMatchObject({
      status: "failed",
      severity: "failure",
    });
    const r = judge(record(), { ...SPEC, onNoAnswer: "warning" });
    expect(r).toMatchObject({ status: "failed", severity: "warning" });
    expect(r.detail).toContain("did not answer");
  });

  it('accepts the id of the frame, and "-1" only for a frame whose id cannot be read', () => {
    const reply = (id: string) => [4, id, "NotImplemented", "", {}];
    expect(judge(record({ reply: reply("x-1") })).status).toBe("passed");
    // A readable id: "-1" and "" are the wrong id, with a note that does not
    // claim the "-1" rule for 1.6.
    const minus = judge(record({ reply: reply("-1") }));
    expect(minus).toMatchObject({ status: "failed", severity: "warning" });
    expect(minus.detail).toContain('"x-1"');
    expect(minus.detail).toContain("OCPP-J 1.6 has no such rule");
    const empty = judge(record({ reply: reply("") }));
    expect(empty).toMatchObject({ status: "failed", severity: "warning" });
    // A frame that is not valid JSON: "-1", or the id read from its text.
    const cut = { messageId: null, partialId: "x-1" };
    expect(judge(record({ ...cut, reply: reply("-1") })).status).toBe("passed");
    expect(judge(record({ ...cut, reply: reply("x-1") })).status).toBe(
      "passed",
    );
    expect(judge(record({ ...cut, reply: reply("zzz") })).severity).toBe(
      "warning",
    );
  });

  it("shows a close after the answer without changing the verdict", () => {
    const r = judge(
      record({
        reply: [4, "x-1", "NotImplemented", "", {}],
        closed: "network",
      }),
    );
    expect(r.status).toBe("passed");
    expect(r.detail).toContain("then closed the WebSocket (network)");
  });

  it("says how long it waited, and names a CALLERROR with another id", () => {
    const r = judge(
      record({ unmatched: [{ id: "zzz", code: "NotImplemented" }] }),
    );
    expect(r.detail).toContain("did not answer within 5000 ms");
    expect(r.detail).toContain('NotImplemented for "zzz"');
  });

  it("fails clearly when the node never ran or the spec is incomplete", () => {
    expect(judge(undefined).detail).toContain("recorded no outcome");
    expect(judge(record(), { ...SPEC, errorCodes: [] }).detail).toContain(
      "requires",
    );
    expect(judge(record(), { ...SPEC, node: undefined }).detail).toContain(
      "requires",
    );
    expect(judge(record(), { ...SPEC, occurrence: "any" }).detail).toContain(
      "not supported",
    );
  });

  it("keeps the description of the template", () => {
    const r = judge(record({ closed: "network" }), {
      ...SPEC,
      description: "the CSMS answers",
    });
    expect(r.description).toBe("the CSMS answers");
  });

  it("an error description cannot smuggle a secret into the detail", () => {
    const r = judge(
      record({
        reply: [4, "x-1", "InternalError", "Bearer abcdefghijklmnop", {}],
      }),
    );
    expect(r.detail).not.toContain("abcdefghijklmnop");
  });
});

describe("rawFrame outcome records", () => {
  it("round-trip through the log line and ignore other lines", () => {
    const original = record({ closed: "network", replies: 1 });
    expect(parseRawFrameOutcome(formatRawFrameOutcome(original))).toEqual(
      original,
    );
    expect(
      parseRawFrameOutcome(`[connector 1] ${formatRawFrameOutcome(original)}`),
    ).toEqual(original);
    expect(parseRawFrameOutcome("Rebooting the station")).toBeNull();
    // Text that only mentions the prefix is not a record.
    expect(
      parseRawFrameOutcome(`see: ${formatRawFrameOutcome(original)}`),
    ).toBeNull();
    expect(parseRawFrameOutcome("Raw frame outcome: {not json")).toBeNull();
    expect(parseRawFrameOutcome('Raw frame outcome: {"node":1}')).toBeNull();
  });

  it("are collected by the transcript from the scenario log only", () => {
    const logger = new Logger();
    const buffer = new TranscriptBuffer(logger);
    buffer.start();
    const first = record();
    logger.info(formatRawFrameOutcome(first), LogType.SCENARIO);
    // The same text in another log type is not an outcome.
    logger.info(formatRawFrameOutcome(record({ node: "other" })), LogType.OCPP);
    expect(buffer.rawFrameOutcomes).toEqual([first]);
    buffer.stop();
    logger.info(formatRawFrameOutcome(record()), LogType.SCENARIO);
    expect(buffer.rawFrameOutcomes).toHaveLength(1);
  });
});

describe("callresult_received (#1169)", () => {
  const sentCall: Frame = {
    kind: "call",
    direction: "sent",
    uniqueId: "h-1",
    action: "Heartbeat",
    payload: {},
    timestamp: "2026-01-01T00:00:00.000Z",
    raw: "",
  };
  const spec: AssertionSpec = {
    id: "usable",
    type: "callresult_received",
    action: "Heartbeat",
  };
  it("passes on a CALLRESULT, fails on a CALLERROR or no answer", () => {
    const ok: Frame = {
      kind: "callresult",
      direction: "received",
      uniqueId: "h-1",
      payload: {},
      timestamp: "2026-01-01T00:00:00.100Z",
      raw: "",
    };
    const err: Frame = {
      kind: "callerror",
      direction: "received",
      uniqueId: "h-1",
      errorCode: "SecurityError",
      errorDescription: "no",
      errorDetails: {},
      timestamp: "2026-01-01T00:00:00.100Z",
      raw: "",
    };
    expect(evaluateAssertions([spec], [sentCall, ok])[0].status).toBe("passed");
    const failed = evaluateAssertions([spec], [sentCall, err])[0];
    expect(failed.status).toBe("failed");
    expect(failed.detail).toContain("SecurityError");
    expect(evaluateAssertions([spec], [sentCall])[0].detail).toContain(
      "no response frame",
    );
    expect(evaluateAssertions([spec], [])[0].detail).toContain("no sent CALL");
  });
  describe('occurrence "all"', () => {
    const call = (n: number): Frame => ({
      kind: "call",
      direction: "sent",
      uniqueId: `t-${n}`,
      action: "TransactionEvent",
      payload: {},
      timestamp: "2026-01-01T00:00:00.000Z",
      raw: "",
    });
    const result = (n: number): Frame => ({
      kind: "callresult",
      direction: "received",
      uniqueId: `t-${n}`,
      payload: {},
      timestamp: "2026-01-01T00:00:00.100Z",
      raw: "",
    });
    const failure = (n: number): Frame => ({
      kind: "callerror",
      direction: "received",
      uniqueId: `t-${n}`,
      errorCode: "InternalError",
      errorDescription: "no",
      errorDetails: {},
      timestamp: "2026-01-01T00:00:00.100Z",
      raw: "",
    });
    const all: AssertionSpec = {
      id: "every",
      type: "callresult_received",
      action: "TransactionEvent",
      occurrence: "all",
    };
    it("passes when every CALL got a CALLRESULT", () => {
      const r = evaluateAssertions(
        [all],
        [call(1), result(1), call(2), result(2)],
      )[0]!;
      expect(r.status).toBe("passed");
      expect(r.frameRefs).toEqual([0, 1, 2, 3]);
    });
    it("fails and names the CALL that got a CALLERROR or no answer", () => {
      const err = evaluateAssertions(
        [all],
        [call(1), result(1), call(2), failure(2)],
      )[0]!;
      expect(err.status).toBe("failed");
      expect(err.detail).toContain("CALL 2 of 2");
      expect(err.detail).toContain("InternalError");
      const none = evaluateAssertions([all], [call(1), result(1), call(2)])[0]!;
      expect(none.status).toBe("failed");
      expect(none.detail).toContain("was not answered");
    });
    it("fails when there is no such CALL", () => {
      const r = evaluateAssertions([all], [])[0]!;
      expect(r.status).toBe("failed");
      expect(r.detail).toContain("no sent CALL");
    });
    it('still rejects "any"', () => {
      const r = evaluateAssertions(
        [{ ...all, occurrence: "any" }],
        [call(1), result(1)],
      )[0]!;
      expect(r.status).toBe("failed");
      expect(r.detail).toContain('"any" is not supported');
    });
  });
});
