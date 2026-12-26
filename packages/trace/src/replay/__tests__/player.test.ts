import { describe, expect, it } from "vitest";
import { runReplay } from "../player";
import { planReplay } from "../plan";
import {
  FakeTransport,
  VirtualClock,
  baseOptions,
  exchange,
  rec,
  sequentialIds,
  type FakeCsmsHandler,
} from "./helpers";
import type { ReplayRecord } from "../types";

function plan(records: ReplayRecord[]) {
  const r = planReplay(records);
  if (!r.ok) throw new Error(r.message);
  return r.plan;
}

/** A CSMS that answers like the recording unless `override` says otherwise. */
const csms =
  (override: Record<string, unknown> = {}): FakeCsmsHandler =>
  (frame, send) => {
    if (frame[0] !== 2) return;
    const action = String(frame[2]);
    const body =
      action in override
        ? override[action]
        : action === "StartTransaction"
          ? { transactionId: 901, idTagInfo: { status: "Accepted" } }
          : action === "Authorize" || action === "StopTransaction"
            ? { idTagInfo: { status: "Accepted" } }
            : {};
    send([3, frame[1], body]);
  };

const session: ReplayRecord[] = [
  ...exchange(
    "b1",
    "Authorize",
    { idTag: "T" },
    { idTagInfo: { status: "Accepted" } },
    "2026-01-01T10:00:00.000Z",
    "2026-01-01T10:00:00.050Z",
  ),
  ...exchange(
    "b2",
    "StartTransaction",
    {
      connectorId: 1,
      idTag: "T",
      meterStart: 0,
      timestamp: "2026-01-01T10:00:02.000Z",
    },
    { transactionId: 7, idTagInfo: { status: "Accepted" } },
    "2026-01-01T10:00:02.000Z",
    "2026-01-01T10:00:02.050Z",
  ),
  ...exchange(
    "b3",
    "MeterValues",
    {
      connectorId: 1,
      transactionId: 7,
      meterValue: [
        {
          timestamp: "2026-01-01T10:00:12.000Z",
          sampledValue: [{ value: "100" }],
        },
      ],
    },
    {},
    "2026-01-01T10:00:12.000Z",
    "2026-01-01T10:00:12.050Z",
  ),
  ...exchange(
    "b4",
    "StopTransaction",
    { transactionId: 7, meterStop: 100, timestamp: "2026-01-01T10:00:22.000Z" },
    { idTagInfo: { status: "Accepted" } },
    "2026-01-01T10:00:22.000Z",
    "2026-01-01T10:00:22.050Z",
  ),
];

async function play(
  records: ReplayRecord[],
  handler: FakeCsmsHandler,
  options = {},
) {
  const clock = new VirtualClock();
  const transport = new FakeTransport(handler);
  const start = clock.now();
  const result = await clock.run(
    runReplay(plan(records), transport, clock, {
      ...baseOptions,
      newId: sequentialIds(),
      ...options,
    }),
  );
  return { result, transport, clock, elapsed: clock.now() - start };
}

describe("runReplay", () => {
  it("reproduces a session: order, fresh ids, transactionId remap, recorded gaps", async () => {
    const { result, transport, elapsed } = await play(session, csms());
    expect(result.verdict.reproduced).toBe(true);
    expect(result.verdict.summary).toMatchObject({ calls: 4, equal: 4 });
    expect(transport.sent.map((f) => [f[1], f[2]])).toEqual([
      ["live-1", "Authorize"],
      ["live-2", "StartTransaction"],
      ["live-3", "MeterValues"],
      ["live-4", "StopTransaction"],
    ]);
    expect(
      (transport.sent[2][3] as { transactionId: number }).transactionId,
    ).toBe(901);
    expect(
      (transport.sent[3][3] as { transactionId: number }).transactionId,
    ).toBe(901);
    // the recorded time between the CALLs is kept: 2 s + 10 s + 10 s
    expect(elapsed).toBe(22_000);
  });

  it("shifts timestamps to the send time, and keeps them on request", async () => {
    const { transport } = await play(session, csms());
    const start = transport.sent[1][3] as { timestamp: string };
    // virtual clock epoch + 2 s of recorded time: the shifted time, not the recorded one
    expect(Date.parse(start.timestamp)).toBe(1_002_000);
    const kept = await play(session, csms(), { keepTimestamps: true });
    expect((kept.transport.sent[1][3] as { timestamp: string }).timestamp).toBe(
      "2026-01-01T10:00:02.000Z",
    );
  });

  it("raw sends the recorded frames with their ids and payloads", async () => {
    const raw = session.map((r, i) =>
      i === 0 ? { ...r, raw: '[2,"b1","Authorize",{"idTag":"T"}]' } : r,
    );
    const { transport } = await play(raw, csms(), { raw: true });
    expect(transport.sent[0]).toEqual([2, "b1", "Authorize", { idTag: "T" }]);
    expect(
      (transport.sent[2][3] as { transactionId: number }).transactionId,
    ).toBe(7);
    expect((transport.sent[1][3] as { timestamp: string }).timestamp).toBe(
      "2026-01-01T10:00:02.000Z",
    );
  });

  it("speed scales gaps, 0 does not wait, maxGap caps", async () => {
    expect((await play(session, csms(), { speed: 10 })).elapsed).toBeLessThan(
      3000,
    );
    expect((await play(session, csms(), { speed: 0 })).elapsed).toBe(0);
    const capped = await play(session, csms(), { maxGapMs: 500 });
    expect(capped.elapsed).toBeLessThan(2000);
  });

  it("names the call whose answer differs", async () => {
    const { result } = await play(
      session,
      csms({ Authorize: { idTagInfo: { status: "Blocked" } } }),
    );
    expect(result.verdict.reproduced).toBe(false);
    expect(result.verdict.calls[0]).toMatchObject({
      action: "Authorize",
      outcome: "different",
      differences: [
        { path: "idTagInfo.status", recorded: "Accepted", live: "Blocked" },
      ],
    });
    expect(result.verdict.summary.equal).toBe(3);
  });

  it("does not wait for a reply the recording did not wait for", async () => {
    const records: ReplayRecord[] = [
      rec({
        direction: "cp-to-csms",
        messageType: "CALL",
        messageId: "a",
        action: "Heartbeat",
        payload: {},
        timestamp: "2026-01-01T10:00:00.000Z",
      }),
      rec({
        direction: "cp-to-csms",
        messageType: "CALL",
        messageId: "b",
        action: "Heartbeat",
        payload: {},
        timestamp: "2026-01-01T10:00:00.010Z",
      }),
      rec({
        direction: "csms-to-cp",
        messageType: "CALLRESULT",
        messageId: "a",
        payload: {},
        timestamp: "2026-01-01T10:00:00.500Z",
      }),
      rec({
        direction: "csms-to-cp",
        messageType: "CALLRESULT",
        messageId: "b",
        payload: {},
        timestamp: "2026-01-01T10:00:00.510Z",
      }),
    ];
    const silent: FakeCsmsHandler = () => {};
    const clock = new VirtualClock();
    const transport = new FakeTransport(silent);
    const run = runReplay(plan(records), transport, clock, {
      ...baseOptions,
      newId: sequentialIds(),
      replyTimeoutMs: 100,
    });
    const { verdict } = await clock.run(run);
    expect(transport.sent).toHaveLength(2);
    expect(verdict.summary.noReply).toBe(2);
    expect(verdict.reproduced).toBe(false);
  });

  const withCsmsCalls: ReplayRecord[] = [
    ...exchange("h1", "Heartbeat", {}, {}, "2026-01-01T10:00:00.000Z"),
    rec({
      direction: "csms-to-cp",
      messageType: "CALL",
      messageId: "s1",
      action: "Reset",
      payload: { type: "Soft" },
    }),
    rec({
      direction: "cp-to-csms",
      messageType: "CALLRESULT",
      messageId: "s1",
      payload: { status: "Accepted" },
    }),
  ];

  it("answers a CSMS CALL with the recorded reply under the live id", async () => {
    const handler: FakeCsmsHandler = (frame, send) => {
      csms()(frame, send);
      if (frame[2] === "Heartbeat")
        send([2, "csms-9", "Reset", { type: "Hard" }]);
    };
    const { result, transport } = await play(withCsmsCalls, handler);
    expect(transport.sent.at(-1)).toEqual([
      3,
      "csms-9",
      { status: "Accepted" },
    ]);
    expect(result.verdict.reproduced).toBe(true);
    expect(result.verdict.summary.csmsMatched).toBe(1);
  });

  it("reports a missing CSMS CALL after the settle time", async () => {
    const { result, elapsed } = await play(withCsmsCalls, csms());
    expect(result.verdict.missingCsmsCalls).toEqual([
      { index: 0, action: "Reset" },
    ]);
    expect(result.verdict.reproduced).toBe(false);
    expect(elapsed).toBeGreaterThanOrEqual(1000);
  });

  it("answers an extra CSMS CALL NotImplemented and reports it; fail mode stops", async () => {
    const handler: FakeCsmsHandler = (frame, send) => {
      csms()(frame, send);
      if (frame[2] === "Heartbeat") send([2, "csms-1", "GetConfiguration", {}]);
    };
    const ok = await play(withCsmsCalls.slice(0, 2), handler);
    expect(ok.transport.sent.at(-1)).toEqual([
      4,
      "csms-1",
      "NotImplemented",
      "",
      {},
    ]);
    expect(ok.result.verdict.summary.csmsExtra).toBe(1);
    expect(ok.result.verdict.reproduced).toBe(false);
    const failing = await play(withCsmsCalls.slice(0, 2), handler, {
      onUnexpectedCall: "fail",
    });
    expect(failing.result.verdict.aborted).toContain("GetConfiguration");
  });

  it("flags a CSMS CALL that arrives out of order", async () => {
    const records: ReplayRecord[] = [
      ...exchange("h1", "Heartbeat", {}, {}, "2026-01-01T10:00:00.000Z"),
      rec({
        direction: "csms-to-cp",
        messageType: "CALL",
        messageId: "s1",
        action: "Reset",
        payload: {},
      }),
      rec({
        direction: "csms-to-cp",
        messageType: "CALL",
        messageId: "s2",
        action: "GetConfiguration",
        payload: {},
      }),
    ];
    const handler: FakeCsmsHandler = (frame, send) => {
      csms()(frame, send);
      if (frame[2] === "Heartbeat") {
        send([2, "c1", "GetConfiguration", {}]);
        send([2, "c2", "Reset", {}]);
      }
    };
    const { result } = await play(records, handler);
    expect(result.verdict.summary.csmsOutOfOrder).toBe(1);
    expect(result.verdict.reproduced).toBe(false);
  });

  it("reports a connection that closes mid-replay as a transport error", async () => {
    const clock = new VirtualClock();
    const transport: FakeTransport = new FakeTransport((frame, send) => {
      if (frame[2] === "Authorize") transport.close("1006");
      else csms()(frame, send);
    });
    const { verdict, transportError } = await clock.run(
      runReplay(plan(session), transport, clock, {
        ...baseOptions,
        newId: sequentialIds(),
      }),
    );
    expect(transportError).toBe("1006");
    expect(verdict.aborted).toContain("connection closed");
    expect(verdict.reproduced).toBe(false);
  });
});

describe("runReplay: real-station behaviour", () => {
  it("a repeated message id in flight (raw) is answered in order", async () => {
    const rec1 = (at: string) =>
      rec({
        direction: "cp-to-csms",
        messageType: "CALL",
        messageId: "1",
        action: "Heartbeat",
        payload: {},
        timestamp: at,
      });
    const records: ReplayRecord[] = [
      rec1("2026-01-01T10:00:00.000Z"),
      rec1("2026-01-01T10:00:00.010Z"),
      rec({
        direction: "csms-to-cp",
        messageType: "CALLRESULT",
        messageId: "1",
        payload: {},
        timestamp: "2026-01-01T10:00:00.100Z",
      }),
    ];
    const held: Array<(f: unknown[]) => void> = [];
    const handler: FakeCsmsHandler = (_frame, send) => {
      held.push(send as never);
      if (held.length === 2) for (const s of held) s([3, "1", {}]);
    };
    const { result } = await play(records, handler, { raw: true });
    expect(result.verdict.summary.noReply).toBe(0);
    expect(result.verdict.calls).toHaveLength(2);
  });

  it("a station CALL waits for the CSMS CALL recorded before it, and keeps the idle time", async () => {
    const records: ReplayRecord[] = [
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
      ...exchange(
        "st",
        "StartTransaction",
        { connectorId: 1 },
        { transactionId: 1, idTagInfo: { status: "Accepted" } },
        "2026-01-01T10:01:00.500Z",
      ),
    ];
    // the CSMS sends its CALL 5 s after the Heartbeat reply
    const clock = new VirtualClock();
    let heartbeatAt = 0;
    const transport = new FakeTransport((frame, send) => {
      csms()(frame, send);
      if (frame[2] === "Heartbeat") {
        heartbeatAt = clock.now();
        void clock
          .sleep(5000)
          .then(() => send([2, "c1", "RemoteStartTransaction", {}]));
      }
    });
    const sentAt: number[] = [];
    const orig = transport.send.bind(transport);
    transport.send = (t: string) => {
      sentAt.push(clock.now());
      orig(t);
    };
    const { verdict } = await clock.run(
      runReplay(plan(records), transport, clock, {
        ...baseOptions,
        newId: sequentialIds(),
      }),
    );
    expect(transport.sent.map((f) => (f[0] === 3 ? "reply" : f[2]))).toEqual([
      "Heartbeat",
      "reply",
      "StartTransaction",
    ]);
    // StartTransaction not before the CSMS CALL (5 s), and not before the recorded 60.5 s
    expect(sentAt[2] - heartbeatAt).toBe(60_500);
    expect(verdict.reproduced).toBe(true);
  });

  it("with --no-wait the station CALL still goes after the CSMS CALL", async () => {
    const records: ReplayRecord[] = [
      ...exchange("h", "Heartbeat", {}, {}, "2026-01-01T10:00:00.000Z"),
      rec({
        direction: "csms-to-cp",
        messageType: "CALL",
        messageId: "s1",
        action: "RemoteStartTransaction",
        payload: {},
        timestamp: "2026-01-01T10:00:01.000Z",
      }),
      rec({
        direction: "cp-to-csms",
        messageType: "CALLRESULT",
        messageId: "s1",
        payload: {},
        timestamp: "2026-01-01T10:00:01.100Z",
      }),
      ...exchange(
        "st",
        "StartTransaction",
        {},
        { idTagInfo: { status: "Accepted" } },
        "2026-01-01T10:00:01.500Z",
      ),
    ];
    const handler: FakeCsmsHandler = (frame, send) => {
      csms()(frame, send);
      if (frame[2] === "Heartbeat")
        send([2, "c1", "RemoteStartTransaction", {}]);
    };
    const { transport } = await play(records, handler, { speed: 0 });
    expect(transport.sent.map((f) => (f[0] === 3 ? "reply" : f[2]))).toEqual([
      "Heartbeat",
      "reply",
      "StartTransaction",
    ]);
  });

  it("a CSMS CALL that never comes is waited for once, reported missing, and the replay goes on", async () => {
    const records: ReplayRecord[] = [
      ...exchange("h", "Heartbeat", {}, {}, "2026-01-01T10:00:00.000Z"),
      rec({
        direction: "csms-to-cp",
        messageType: "CALL",
        messageId: "s1",
        action: "Reset",
        payload: {},
        timestamp: "2026-01-01T10:00:01.000Z",
      }),
      ...exchange("b", "BootNotification", {}, {}, "2026-01-01T10:00:02.000Z"),
      ...exchange("b2", "Heartbeat", {}, {}, "2026-01-01T10:00:03.000Z"),
    ];
    const { result, elapsed } = await play(records, csms(), {
      csmsCallTimeoutMs: 4000,
      speed: 0,
    });
    expect(result.verdict.missingCsmsCalls).toEqual([
      { index: 0, action: "Reset" },
    ]);
    expect(result.verdict.calls).toHaveLength(3);
    expect(elapsed).toBe(4000); // once, not once per later CALL
  });

  it("no reply on either side is not a divergence", async () => {
    const records: ReplayRecord[] = [
      rec({
        direction: "cp-to-csms",
        messageType: "CALL",
        messageId: "a",
        action: "Heartbeat",
        payload: {},
        timestamp: "2026-01-01T10:00:00.000Z",
      }),
    ];
    const { result } = await play(records, () => {}, { replyTimeoutMs: 100 });
    expect(result.verdict.calls[0].outcome).toBe("no-recorded-reply");
    expect(result.verdict.reproduced).toBe(true);
  });

  it("--on-unexpected-call fail ends at once, without waiting for outstanding replies", async () => {
    const records: ReplayRecord[] = [
      ...exchange("h", "Heartbeat", {}, {}, "2026-01-01T10:00:00.000Z"),
      ...exchange("h2", "Heartbeat", {}, {}, "2026-01-01T10:00:00.010Z"),
    ];
    const handler: FakeCsmsHandler = (frame, send) => {
      if (frame[2] === "Heartbeat") send([2, "c1", "ClearCache", {}]); // and never answers
    };
    const { result, elapsed } = await play(records, handler, {
      onUnexpectedCall: "fail",
      replyTimeoutMs: 30000,
    });
    expect(result.verdict.aborted).toContain("ClearCache");
    expect(elapsed).toBeLessThan(100);
  });
});
