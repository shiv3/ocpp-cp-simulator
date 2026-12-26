import { describe, expect, it } from "vitest";
import { logLinesToTrace } from "../../logEntryToTrace";
import { planReplay } from "../plan";
import { runReplay } from "../player";
import {
  FakeTransport,
  VirtualClock,
  baseOptions,
  sequentialIds,
} from "./helpers";
import type { ReplayRecord } from "../types";

const at = (s: number) => `2026-01-01T10:00:${String(s).padStart(2, "0")}.000Z`;
const line = (s: number, sent: boolean, frame: unknown[]) => ({
  timestamp: at(s),
  message: `${sent ? "Sent" : "Received"}: ${JSON.stringify(frame)}`,
  cpId: "CP1",
});

/** Records made by the repo's own producer: the station's `--trace-output`. */
const ownRecords = (): ReplayRecord[] =>
  logLinesToTrace(
    [
      line(0, true, [2, "a1", "Authorize", { idTag: "T" }]),
      line(1, false, [4, "a1", "NotSupported", "no auth here", { x: 1 }]),
      line(2, false, [2, "c1", "Reset", { type: "Soft" }]),
      line(3, true, [4, "c1", "NotImplemented", "cannot", {}]),
      line(4, true, [2, "a2", "Heartbeat", {}]),
      line(5, false, [3, "a2", { currentTime: at(5) }]),
    ],
    { ocppVersion: "1.6", chargePointId: "CP1" },
  ) as unknown as ReplayRecord[];

/** The same exchanges as the gocpp trace proxy writes them. */
const proxyRecords = (): ReplayRecord[] =>
  [
    {
      direction: "cp-to-csms",
      messageType: "CALL",
      messageId: "a1",
      action: "Authorize",
      payload: { idTag: "T" },
      timestamp: at(0),
    },
    {
      direction: "csms-to-cp",
      messageType: "CALLERROR",
      messageId: "a1",
      error: { code: "NotSupported", description: "no auth here", details: {} },
      raw: '[4,"a1","NotSupported","no auth here",{}]',
      timestamp: at(1),
    },
    {
      direction: "csms-to-cp",
      messageType: "CALL",
      messageId: "c1",
      action: "Reset",
      payload: { type: "Soft" },
      timestamp: at(2),
    },
    {
      direction: "cp-to-csms",
      messageType: "CALLERROR",
      messageId: "c1",
      error: { code: "NotImplemented", description: "cannot", details: {} },
      raw: '[4,"c1","NotImplemented","cannot",{}]',
      timestamp: at(3),
    },
    {
      direction: "cp-to-csms",
      messageType: "CALL",
      messageId: "a2",
      action: "Heartbeat",
      payload: {},
      timestamp: at(4),
    },
    {
      direction: "csms-to-cp",
      messageType: "CALLRESULT",
      messageId: "a2",
      payload: { currentTime: at(5) },
      timestamp: at(5),
    },
  ].map((r) => ({
    ocppVersion: "1.6",
    chargePointId: "CP1",
    ...r,
  })) as unknown as ReplayRecord[];

describe.each([
  ["records of the repo's own producer", ownRecords],
  ["records written by the gocpp trace proxy", proxyRecords],
])("CALLERROR in %s", (_name, make) => {
  it("keeps the recorded error code in the plan", () => {
    const r = planReplay(make());
    if (!r.ok) throw new Error(r.message);
    expect(r.plan.calls[0]?.recordedReply?.kind).toBe("CALLERROR");
    expect(r.plan.calls[0]?.recordedReply?.errorCode).toBe("NotSupported");
    expect(r.plan.calls[0]?.recordedReply?.errorDescription).toBe(
      "no auth here",
    );
    expect(r.plan.csmsCalls[0]?.reply?.errorCode).toBe("NotImplemented");
  });

  it("a CSMS that answers with the same CALLERROR reproduces it", async () => {
    const r = planReplay(make());
    if (!r.ok) throw new Error(r.message);
    const clock = new VirtualClock();
    const transport = new FakeTransport((frame, send) => {
      if (frame[0] !== 2) return;
      if (frame[2] === "Authorize")
        send([4, frame[1], "NotSupported", "other words", {}]);
      else send([3, frame[1], { currentTime: at(5) }]);
      if (frame[2] === "Authorize")
        send([2, "csms-1", "Reset", { type: "Soft" }]);
    });
    const result = await clock.run(
      runReplay(r.plan, transport, clock, {
        ...baseOptions,
        speed: 0,
        newId: sequentialIds(),
      }),
    );
    expect(result.verdict.reproduced).toBe(true);
    expect(result.verdict.summary.different).toBe(0);
    // The station answers the live CSMS CALL with the recorded CALLERROR.
    const answer = transport.sent.find((f) => f[0] === 4);
    expect(answer?.slice(2)).toEqual(["NotImplemented", "cannot", {}]);
  });

  it("a CSMS that answers differently is a divergence", async () => {
    const r = planReplay(make());
    if (!r.ok) throw new Error(r.message);
    const clock = new VirtualClock();
    const transport = new FakeTransport((frame, send) => {
      if (frame[0] === 2) send([3, frame[1], {}]);
    });
    const result = await clock.run(
      runReplay(r.plan, transport, clock, {
        ...baseOptions,
        speed: 0,
        newId: sequentialIds(),
      }),
    );
    expect(result.verdict.reproduced).toBe(false);
  });
});
