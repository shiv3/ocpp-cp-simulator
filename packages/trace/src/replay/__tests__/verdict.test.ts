import { describe, expect, it } from "vitest";
import { CsmsCallMatcher } from "../matcher";
import { compareReplies, formatVerdict, statusFields } from "../verdict";

const result = (payload: unknown) => ({ kind: "CALLRESULT" as const, payload });

describe("status fields", () => {
  it("collects status and *Status keys at any depth", () => {
    expect([
      ...statusFields({
        idTagInfo: { status: "Accepted", expiryDate: "x" },
        chargingProfileStatus: "A",
        list: [{ status: "B" }],
        interval: 300,
      }),
    ]).toEqual([
      ["idTagInfo.status", "Accepted"],
      ["chargingProfileStatus", "A"],
      ["list[0].status", "B"],
    ]);
  });
  it("compares only those, and error codes", () => {
    expect(
      compareReplies(
        result({ status: "Accepted", interval: 300 }),
        result({ status: "Accepted", interval: 60 }),
      ),
    ).toEqual([]);
    expect(
      compareReplies(
        result({ idTagInfo: { status: "Accepted" } }),
        result({ idTagInfo: { status: "Blocked" } }),
      ),
    ).toEqual([
      { path: "idTagInfo.status", recorded: "Accepted", live: "Blocked" },
    ]);
    expect(compareReplies(result({ status: "Accepted" }), result({}))).toEqual([
      { path: "status", recorded: "Accepted", live: undefined },
    ]);
    expect(
      compareReplies(result({}), {
        kind: "CALLERROR",
        payload: {},
        errorCode: "InternalError",
      })[0].path,
    ).toBe("(reply)");
    expect(
      compareReplies(
        { kind: "CALLERROR", payload: {}, errorCode: "A" },
        { kind: "CALLERROR", payload: {}, errorCode: "B" },
      ),
    ).toHaveLength(1);
  });
});

describe("CsmsCallMatcher", () => {
  const rc = (index: number, action: string) => ({
    index,
    action,
    messageId: `s${index}`,
    payload: {},
  });
  it("matches by action in order, flags out of order, extra and missing", () => {
    const m = new CsmsCallMatcher([
      rc(0, "Reset"),
      rc(1, "GetConfiguration"),
      rc(2, "Reset"),
    ]);
    expect(m.match("Reset")).toMatchObject({
      kind: "matched",
      outOfOrder: false,
      recorded: { index: 0 },
    });
    expect(m.match("Reset")).toMatchObject({
      kind: "matched",
      outOfOrder: true,
      recorded: { index: 2 },
    });
    expect(m.match("Reset").kind).toBe("extra");
    expect(m.match("Nothing").kind).toBe("extra");
    expect(m.missing().map((c) => c.action)).toEqual(["GetConfiguration"]);
  });
});

describe("formatVerdict", () => {
  it("names the diverging call", () => {
    const text = formatVerdict({
      reproduced: false,
      chargePointId: "CP1",
      ocppVersion: "1.6",
      calls: [
        {
          index: 1,
          action: "Authorize",
          recordedMessageId: "m2",
          sentMessageId: "x",
          outcome: "different",
          differences: [
            { path: "idTagInfo.status", recorded: "Accepted", live: "Blocked" },
          ],
        },
      ],
      csmsCalls: [],
      missingCsmsCalls: [{ index: 0, action: "Reset" }],
      summary: {
        calls: 1,
        equal: 0,
        different: 1,
        noReply: 0,
        noRecordedReply: 0,
        abandoned: 0,
        csmsMatched: 0,
        csmsOutOfOrder: 0,
        csmsExtra: 0,
        csmsMissing: 1,
      },
    });
    expect(text).toContain("DIVERGED");
    expect(text).toContain(
      'CALL #2 Authorize (m2): idTagInfo.status recorded "Accepted", live "Blocked"',
    );
    expect(text).toContain("CSMS CALL #1 Reset: recorded, never sent");
  });
});
