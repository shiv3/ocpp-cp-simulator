import { describe, expect, it } from "vitest";
import { planReplay, stationIds, subprotocolFor } from "../plan";
import { exchange, rec } from "./helpers";

describe("planReplay", () => {
  it("errors with the ids when the file has several stations", () => {
    const records = [
      ...exchange(
        "a",
        "Heartbeat",
        {},
        {},
        "2026-01-01T10:00:00Z",
        undefined,
        "CP1",
      ),
      ...exchange(
        "b",
        "Heartbeat",
        {},
        {},
        "2026-01-01T10:00:01Z",
        undefined,
        "CP2",
      ),
    ];
    expect(stationIds(records)).toEqual(["CP1", "CP2"]);
    const r = planReplay(records);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain('"CP1", "CP2"');
    const one = planReplay(records, "CP2");
    expect(one.ok && one.plan.chargePointId).toBe("CP2");
    expect(planReplay(records, "nope").ok).toBe(false);
  });

  it("works out gaps and which replies a CALL waited for", () => {
    const records = [
      ...exchange(
        "1",
        "BootNotification",
        { v: 1 },
        { status: "Accepted" },
        "2026-01-01T10:00:00.000Z",
        "2026-01-01T10:00:00.200Z",
      ),
      // sent after the boot reply: awaits call 0
      rec({
        direction: "cp-to-csms",
        messageType: "CALL",
        messageId: "2",
        action: "StatusNotification",
        payload: {},
        timestamp: "2026-01-01T10:00:01.200Z",
      }),
      // sent with no reply in between: awaits nothing
      rec({
        direction: "cp-to-csms",
        messageType: "CALL",
        messageId: "3",
        action: "Heartbeat",
        payload: {},
        timestamp: "2026-01-01T10:00:01.300Z",
      }),
      rec({
        direction: "csms-to-cp",
        messageType: "CALLRESULT",
        messageId: "2",
        payload: {},
        timestamp: "2026-01-01T10:00:01.400Z",
      }),
      rec({
        direction: "csms-to-cp",
        messageType: "CALLRESULT",
        messageId: "3",
        payload: {},
        timestamp: "2026-01-01T10:00:01.500Z",
      }),
      rec({
        direction: "cp-to-csms",
        messageType: "CALL",
        messageId: "4",
        action: "Heartbeat",
        payload: {},
        timestamp: "2026-01-01T10:00:02.500Z",
      }),
    ];
    const r = planReplay(records);
    if (!r.ok) throw new Error(r.message);
    const [c0, c1, c2, c3] = r.plan.calls;
    expect(c0.awaits).toEqual([]);
    expect(c1.awaits).toEqual([0]);
    expect(c1.gapMs).toBe(1000);
    expect(c2.awaits).toEqual([]);
    expect(c2.gapMs).toBe(100);
    expect(c3.awaits).toEqual([1, 2]);
    expect(c3.gapMs).toBe(1000);
    expect(c0.recordedReply).toMatchObject({
      kind: "CALLRESULT",
      payload: { status: "Accepted" },
    });
  });

  it("collects CSMS calls with the station's recorded reply", () => {
    const records = [
      ...exchange("1", "Heartbeat", {}, {}, "2026-01-01T10:00:00Z"),
      rec({
        direction: "csms-to-cp",
        messageType: "CALL",
        messageId: "s1",
        action: "Reset",
        payload: { type: "Soft" },
      }),
      rec({
        direction: "cp-to-csms",
        messageType: "CALLERROR",
        messageId: "s1",
        errorCode: "NotSupported",
        errorDescription: "no",
        payload: undefined,
      }),
      rec({
        direction: "csms-to-cp",
        messageType: "CALL",
        messageId: "s2",
        action: "GetConfiguration",
        payload: {},
      }),
    ];
    const r = planReplay(records);
    if (!r.ok) throw new Error(r.message);
    expect(r.plan.csmsCalls).toHaveLength(2);
    expect(r.plan.csmsCalls[0].reply).toMatchObject({
      kind: "CALLERROR",
      errorCode: "NotSupported",
    });
    expect(r.plan.csmsCalls[1].reply).toBeUndefined();
  });

  it("refuses a station without CALLs and mixed versions", () => {
    expect(
      planReplay([
        rec({
          direction: "csms-to-cp",
          messageType: "CALL",
          messageId: "x",
          action: "Reset",
        }),
      ]).ok,
    ).toBe(false);
    expect(
      planReplay([
        ...exchange("1", "Heartbeat", {}, {}, "2026-01-01T10:00:00Z"),
        rec({
          ocppVersion: "2.0.1",
          direction: "cp-to-csms",
          messageType: "CALL",
          messageId: "2",
          action: "Heartbeat",
        }),
      ]).ok,
    ).toBe(false);
  });
});

describe("subprotocolFor", () => {
  it("maps the versions a CSMS can negotiate", () => {
    expect(subprotocolFor("1.6")).toBe("ocpp1.6");
    expect(subprotocolFor("2.0.1")).toBe("ocpp2.0.1");
    expect(subprotocolFor("2.1")).toBe("ocpp2.1");
    expect(subprotocolFor("1.5")).toBeUndefined();
  });
});

describe("message id reuse (a reboot restarts the counter, some stations use one id)", () => {
  const c = (id: string, at: string, action = "Heartbeat") =>
    rec({
      direction: "cp-to-csms",
      messageType: "CALL",
      messageId: id,
      action,
      payload: {},
      timestamp: at,
    });
  const r = (id: string, at: string, payload: unknown = {}) =>
    rec({
      direction: "csms-to-cp",
      messageType: "CALLRESULT",
      messageId: id,
      payload,
      timestamp: at,
    });

  it("pairs each CALL with the first reply after it and before the id is reused", () => {
    const records = [
      r("1", "2026-01-01T09:59:00.000Z", { status: "orphan" }), // before any CALL: belongs to no CALL
      c("1", "2026-01-01T10:00:00.000Z"),
      r("1", "2026-01-01T10:00:01.000Z", { n: "first" }),
      c("1", "2026-01-01T10:05:00.000Z"), // counter restarted
      r("1", "2026-01-01T10:05:01.000Z", { n: "second" }),
    ];
    const p = planReplay(records);
    if (!p.ok) throw new Error(p.message);
    expect(
      p.plan.calls.map((x) => (x.recordedReply?.payload as { n: string }).n),
    ).toEqual(["first", "second"]);
    // the second CALL waited for nobody: its reply came after it
    expect(p.plan.calls[1].awaits).toEqual([0]);
  });

  it("a CALL whose id is reused before any reply has no reply", () => {
    const records = [
      c("1", "2026-01-01T10:00:00.000Z"),
      c("1", "2026-01-01T10:00:05.000Z"),
      r("1", "2026-01-01T10:00:06.000Z", { n: "late" }),
    ];
    const p = planReplay(records);
    if (!p.ok) throw new Error(p.message);
    expect(p.plan.calls[0].recordedReply).toBeUndefined();
    expect((p.plan.calls[1].recordedReply?.payload as { n: string }).n).toBe(
      "late",
    );
  });

  it("does the same for CSMS CALLs", () => {
    const s = (id: string, at: string) =>
      rec({
        direction: "csms-to-cp",
        messageType: "CALL",
        messageId: id,
        action: "Reset",
        payload: {},
        timestamp: at,
      });
    const a = (id: string, at: string, st: string) =>
      rec({
        direction: "cp-to-csms",
        messageType: "CALLRESULT",
        messageId: id,
        payload: { status: st },
        timestamp: at,
      });
    const records = [
      ...exchange("h", "Heartbeat", {}, {}, "2026-01-01T10:00:00Z"),
      s("x", "2026-01-01T10:00:01Z"),
      a("x", "2026-01-01T10:00:02Z", "Accepted"),
      s("x", "2026-01-01T10:00:03Z"),
      a("x", "2026-01-01T10:00:04Z", "Rejected"),
    ];
    const p = planReplay(records);
    if (!p.ok) throw new Error(p.message);
    expect(
      p.plan.csmsCalls.map(
        (x) => (x.reply?.payload as { status: string }).status,
      ),
    ).toEqual(["Accepted", "Rejected"]);
  });
});

describe("station CALLs after CSMS CALLs", () => {
  it("a CALL records the CSMS CALLs that came before it", () => {
    const records = [
      ...exchange("h", "Heartbeat", {}, {}, "2026-01-01T10:00:00.000Z"),
      rec({
        direction: "csms-to-cp",
        messageType: "CALL",
        messageId: "s1",
        action: "RemoteStartTransaction",
        payload: {},
        timestamp: "2026-01-01T10:01:00.000Z",
      }),
      rec({
        direction: "cp-to-csms",
        messageType: "CALLRESULT",
        messageId: "s1",
        payload: { status: "Accepted" },
        timestamp: "2026-01-01T10:01:00.100Z",
      }),
      ...exchange("st", "StartTransaction", {}, {}, "2026-01-01T10:01:00.500Z"),
    ];
    const p = planReplay(records);
    if (!p.ok) throw new Error(p.message);
    expect(p.plan.calls[0].awaitsCsms).toEqual([]);
    expect(p.plan.calls[1].awaitsCsms).toEqual([0]);
    // idle time since the previous CALL is kept for the timeline
    expect(p.plan.calls[1].sincePreviousCallMs).toBe(60_500);
  });
});
