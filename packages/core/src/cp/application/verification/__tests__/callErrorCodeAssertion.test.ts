import { describe, expect, it } from "vitest";

import type { AssertionSpec } from "../../scenario/ScenarioTypes";
import {
  UNREADABLE_MESSAGE_ID,
  evaluateCallErrorCode,
  evaluateCallResultReceived,
} from "../callErrorCodeAssertion";
import type { Frame } from "../ocpp";
import type { RawFrameOutcomeRecord } from "../rawFrameOutcome";

// Doc comment of callErrorCodeAssertion.ts and docs/entities/scenario-templates.md
// ("callerror_code"). CALLERROR codes: OCPP-J 1.6 section 4.2.3 Table 7; OCPP 2.0.1
// Part 4 section 4.2.3 (MessageId "-1" when the id cannot be read).

const SPEC: AssertionSpec = {
  id: "bad",
  type: "callerror_code",
  node: "raw",
  errorCodes: ["NotImplemented"],
  warnCodes: ["NotSupported"],
};

const outcome = (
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
const callError = (code: string, id = "x-1") => [4, id, code, "", {}];

describe("evaluateCallErrorCode: refusals", () => {
  it.each(["any", "all"] as const)(
    'refuses occurrence "%s" with the documented message',
    (occurrence) => {
      const r = evaluateCallErrorCode({ ...SPEC, occurrence }, [outcome()]);
      expect(r.status).toBe("failed");
      expect(r.detail).toBe(
        `occurrence "${occurrence}" is not supported by callerror_code`,
      );
    },
  );

  it.each([
    ["no node", { node: undefined }],
    ["no errorCodes", { errorCodes: undefined }],
    ["an empty errorCodes", { errorCodes: [] }],
    ["non-string errorCodes", { errorCodes: ["A", 3] as unknown as string[] }],
    ["non-string warnCodes", { warnCodes: ["A", 3] as unknown as string[] }],
    ["warnCodes that is not a list", { warnCodes: "A" as unknown as string[] }],
  ])("fails with the requirement message when the spec has %s", (_, patch) => {
    const r = evaluateCallErrorCode({ ...SPEC, ...patch }, [
      outcome({ reply: callError("NotImplemented") }),
    ]);
    expect(r.status).toBe("failed");
    expect(r.detail).toContain(
      "callerror_code requires 'node' and a non-empty 'errorCodes' list of strings",
    );
    expect(r.detail).toContain("'warnCodes' must be a list of strings too");
  });

  it("accepts a spec without warnCodes", () => {
    const { warnCodes: _unused, ...noWarn } = SPEC;
    void _unused;
    const r = evaluateCallErrorCode(noWarn, [
      outcome({ reply: callError("NotImplemented") }),
    ]);
    expect(r.status).toBe("passed");
  });
});

describe("evaluateCallErrorCode: verdicts", () => {
  it("a warn code yields a failed result with severity warning", () => {
    const r = evaluateCallErrorCode(SPEC, [
      outcome({ reply: callError("NotSupported") }),
    ]);
    expect(r).toMatchObject({ status: "failed", severity: "warning" });
    expect(r.detail).toContain("not the code the specification names");
  });

  it("an accepted code passes and keeps the severity the template sets", () => {
    const r = evaluateCallErrorCode({ ...SPEC, severity: "warning" }, [
      outcome({ reply: callError("NotImplemented") }),
    ]);
    expect(r).toMatchObject({ status: "passed", severity: "warning" });
  });

  it("an unknown code does not mention tolerated codes when the spec has none", () => {
    const { warnCodes: _unused, ...noWarn } = SPEC;
    void _unused;
    const r = evaluateCallErrorCode(noWarn, [
      outcome({ reply: callError("InternalError") }),
    ]);
    expect(r).toMatchObject({ status: "failed", severity: "failure" });
    expect(r.detail).not.toContain("tolerated");
  });

  it("a CALLERROR frame whose id cannot be read is answered with id -1 and passes", () => {
    // OCPP 2.0.1 Part 4 4.2.3: "When also the MessageId cannot be read, the
    // CALLERROR SHALL contain "-1" as MessageId."
    expect(UNREADABLE_MESSAGE_ID).toBe("-1");
    const unreadable = outcome({
      frame: "garbage",
      messageId: null,
      partialId: null,
    });
    const r = evaluateCallErrorCode(SPEC, [
      { ...unreadable, reply: callError("NotImplemented", "-1") },
    ]);
    expect(r.status).toBe("passed");
    // With nothing readable, any other id is the wrong one and only warns.
    const other = evaluateCallErrorCode(SPEC, [
      { ...unreadable, reply: callError("NotImplemented", "zzz") },
    ]);
    expect(other).toMatchObject({ status: "failed", severity: "warning" });
    expect(other.detail).toContain("the id of the frame cannot be read");
  });

  it("an accepted code with the wrong id is a warning, not a pass", () => {
    const r = evaluateCallErrorCode(SPEC, [
      outcome({ reply: callError("NotImplemented", "other") }),
    ]);
    expect(r).toMatchObject({ status: "failed", severity: "warning" });
    expect(r.detail).toContain('the id of the frame is "x-1"');
  });

  it("includes the error description of the CALLERROR in the detail", () => {
    const r = evaluateCallErrorCode(SPEC, [
      outcome({ reply: [4, "x-1", "NotImplemented", "unknown action", {}] }),
    ]);
    expect(r.detail).toContain('CALLERROR NotImplemented "unknown action"');
  });

  it("selects the outcome of the named node and the numeric occurrence", () => {
    const outcomes = [
      outcome({ node: "other", reply: callError("InternalError") }),
      outcome({ reply: callError("InternalError") }),
      outcome({ reply: callError("NotImplemented") }),
    ];
    expect(evaluateCallErrorCode(SPEC, outcomes).status).toBe("failed");
    expect(
      evaluateCallErrorCode({ ...SPEC, occurrence: 1 }, outcomes).status,
    ).toBe("passed");
    const missing = evaluateCallErrorCode({ ...SPEC, occurrence: 2 }, outcomes);
    expect(missing.detail).toContain("recorded no outcome");
  });
});

describe("evaluateCallResultReceived", () => {
  const spec: AssertionSpec = {
    id: "usable",
    type: "callresult_received",
    action: "Heartbeat",
  };
  const call = (uniqueId: string, direction: "sent" | "received"): Frame => ({
    kind: "call",
    direction,
    uniqueId,
    action: "Heartbeat",
    payload: {},
    timestamp: "2026-01-01T00:00:00.000Z",
    raw: "",
  });
  const result = (uniqueId: string, direction: "sent" | "received"): Frame => ({
    kind: "callresult",
    direction,
    uniqueId,
    payload: {},
    timestamp: "2026-01-01T00:00:01.000Z",
    raw: "",
  });

  // "all" is supported: ScenarioAssertions.callErrorCode.test.ts covers it.
  it('refuses occurrence "any"', () => {
    const r = evaluateCallResultReceived({ ...spec, occurrence: "any" }, []);
    expect(r.status).toBe("failed");
    expect(r.detail).toBe(
      'occurrence "any" is not supported by callresult_received',
    );
  });

  it("requires an action", () => {
    const r = evaluateCallResultReceived({ ...spec, action: undefined }, []);
    expect(r).toMatchObject({ status: "failed" });
    expect(r.detail).toBe("callresult_received requires 'action'");
  });

  it("defaults to the CALLs the station sent and honours direction", () => {
    const frames = [call("h-1", "received"), result("h-1", "sent")];
    expect(evaluateCallResultReceived(spec, frames).status).toBe("failed");
    expect(
      evaluateCallResultReceived({ ...spec, direction: "received" }, frames)
        .status,
    ).toBe("passed");
  });

  it("judges the numeric occurrence of the CALL and links the frames", () => {
    const frames = [
      call("h-1", "sent"),
      result("h-1", "received"),
      call("h-2", "sent"),
    ];
    expect(evaluateCallResultReceived(spec, frames).status).toBe("passed");
    const second = evaluateCallResultReceived(
      { ...spec, occurrence: 1 },
      frames,
    );
    expect(second.status).toBe("failed");
    expect(second.detail).toContain("uniqueId=h-2");
  });
});
