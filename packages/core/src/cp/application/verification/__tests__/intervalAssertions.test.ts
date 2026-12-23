// message_interval and recovery_time (schema 1.14) on hand-built
// frames and events; the expected numbers are the differences of the times in
// the comments.
import { describe, expect, it } from "vitest";
import { evaluateAssertions } from "../ScenarioAssertions";
import type { CallFrame, Frame } from "../ocpp";
import type { RunObservations } from "../stationObservations";
import type { AssertionSpec } from "../../scenario/ScenarioTypes";

const T0 = Date.parse("2030-01-01T00:00:00.000Z");

function call(
  uniqueId: string,
  offsetMs: number,
  action = "MeterValues",
  payload: unknown = {},
): CallFrame {
  return {
    kind: "call",
    direction: "sent",
    uniqueId,
    action,
    payload,
    timestamp: new Date(T0 + offsetMs).toISOString(),
    at: T0 + offsetMs,
    raw: "",
  };
}

function obs(overrides: Partial<RunObservations> = {}): RunObservations {
  return {
    startedAt: T0,
    endedAt: T0 + 60_000,
    timeScale: 1,
    events: [],
    ...overrides,
  };
}

function judge(
  spec: Partial<AssertionSpec>,
  frames: Frame[],
  observations: RunObservations | undefined = obs(),
) {
  const [result] = evaluateAssertions(
    [{ id: "a", type: "message_interval", ...spec } as AssertionSpec],
    frames,
    [],
    observations,
  );
  return result;
}

// MeterValues at 0, 10, 20 and 30.5 s.
const meterValues = [
  call("m0", 0),
  call("m1", 10_000),
  call("m2", 20_000),
  call("m3", 30_500),
];

describe("message_interval", () => {
  it("passes when every spacing is within the bounds and reports the widest", () => {
    const r = judge(
      { action: "MeterValues", minMs: 9000, maxMs: 11_000, minCount: 4 },
      meterValues,
    );
    expect(r.status).toBe("passed");
    expect(r.measuredMs).toBe(10_500);
    expect(r.evidence).toBe(
      "4 sent MeterValues CALL(s), spacing 10000 to 10500 ms; expected [9000, 11000] ms",
    );
    expect(r.frameRefs).toEqual([0, 1, 2, 3]);
  });

  it("names the first spacing out of bounds", () => {
    // 45 s - 30.5 s = 14.5 s
    const r = judge({ action: "MeterValues", minMs: 9000, maxMs: 11_000 }, [
      ...meterValues,
      call("m4", 45_000),
    ]);
    expect(r.status).toBe("failed");
    expect(r.measuredMs).toBe(14_500);
    expect(r.detail).toBe(
      "14500 ms between MeterValues #3 (uniqueId=m3) and #4 (uniqueId=m4); expected [9000, 11000] ms",
    );
    expect(r.frameRefs).toEqual([3, 4]);
  });

  it("fails with fewer CALLs than minCount", () => {
    const r = judge(
      { action: "MeterValues", maxMs: 11_000, minCount: 5 },
      meterValues,
    );
    expect(r.status).toBe("failed");
    expect(r.detail).toBe(
      "only 4 matching sent MeterValues CALL(s), at least 5 needed",
    );
  });

  it("counts only the CALLs whose payload contains the subset", () => {
    // Updated at 0, 15 and 30 s; Started and Ended in between do not count.
    const frames = [
      call("t0", 0, "TransactionEvent", { eventType: "Updated" }),
      call("t1", 1000, "TransactionEvent", { eventType: "Started" }),
      call("t2", 15_000, "TransactionEvent", { eventType: "Updated" }),
      call("t3", 30_000, "TransactionEvent", { eventType: "Updated" }),
      call("t4", 31_000, "TransactionEvent", { eventType: "Ended" }),
    ];
    const r = judge(
      {
        action: "TransactionEvent",
        payload: { eventType: "Updated" },
        minMs: 15_000,
        maxMs: 15_000,
        minCount: 3,
      },
      frames,
    );
    expect(r.status).toBe("passed");
    expect(r.evidence).toBe(
      "3 sent TransactionEvent CALL(s), spacing 15000 to 15000 ms; expected [15000, 15000] ms",
    );
  });

  it("converts a scaled clock: 1 s of capture time at scale 60 is 60 s", () => {
    const r = judge(
      { action: "MeterValues", minMs: 60_000, maxMs: 60_000 },
      [call("m0", 0), call("m1", 1000)],
      obs({ timeScale: 60 }),
    );
    expect(r.status).toBe("passed");
    expect(r.measuredMs).toBe(60_000);
  });

  it.each([
    [{ maxMs: 1 }, "message_interval requires 'action'"],
    [{ action: "A" }, "message_interval requires 'minMs' or 'maxMs'"],
    [
      { action: "A", minMs: 5, maxMs: 1 },
      "message_interval 'minMs' is above 'maxMs'",
    ],
    [
      { action: "A", maxMs: 1, minCount: 1 },
      "message_interval 'minCount' must be a whole number of at least 2",
    ],
  ])("refuses a malformed spec %#", (extra, detail) => {
    const r = judge(extra as Partial<AssertionSpec>, meterValues);
    expect(r.status).toBe("failed");
    expect(r.detail).toBe(detail);
  });
});

function recovery(
  spec: Partial<AssertionSpec>,
  frames: Frame[],
  observations: RunObservations | undefined,
) {
  const [result] = evaluateAssertions(
    [{ id: "r", type: "recovery_time", ...spec } as AssertionSpec],
    frames,
    [],
    observations,
  );
  return result;
}

// Dropped at 1 s, back at 4 s; BootNotification at 4.2 s.
const dropped = obs({
  events: [
    { kind: "disconnected", t: T0 + 1000 },
    { kind: "connected", t: T0 + 4000 },
    { kind: "reconnected", t: T0 + 4000 },
  ],
});
const boot = [
  call("b0", 0, "BootNotification"),
  call("b1", 4200, "BootNotification"),
];

describe("recovery_time", () => {
  it("measures from the event to the first CALL at or after it", () => {
    const r = recovery(
      { event: "reconnected", action: "BootNotification", maxMs: 500 },
      boot,
      dropped,
    );
    expect(r.status).toBe("passed");
    expect(r.measuredMs).toBe(200);
    expect(r.evidence).toBe(
      "1 reconnected(s), BootNotification after 200 ms; expected <= 500 ms",
    );
    expect(r.frameRefs).toEqual([1]);
  });

  it("fails above the bound and names the time", () => {
    // 4.2 s - 1 s = 3.2 s
    const r = recovery(
      { event: "disconnected", action: "BootNotification", maxMs: 2000 },
      boot,
      dropped,
    );
    expect(r.status).toBe("failed");
    expect(r.measuredMs).toBe(3200);
    expect(r.detail).toBe(
      "BootNotification (uniqueId=b1) 3200 ms after disconnected #0; expected <= 2000 ms",
    );
  });

  it("judges every event: a second reconnect without a CALL fails", () => {
    const twice = obs({
      events: [
        { kind: "reconnected", t: T0 + 4000 },
        { kind: "reconnected", t: T0 + 9000 },
      ],
    });
    const r = recovery(
      { event: "reconnected", action: "BootNotification", maxMs: 500 },
      boot,
      twice,
    );
    expect(r.status).toBe("failed");
    expect(r.detail).toBe(
      "no sent BootNotification after reconnected #1 before the run ended",
    );
    // occurrence picks one event
    expect(
      recovery(
        {
          event: "reconnected",
          action: "BootNotification",
          maxMs: 500,
          occurrence: 0,
        },
        boot,
        twice,
      ).status,
    ).toBe("passed");
  });

  it("a CALL after the next event does not belong to the earlier one", () => {
    const twice = obs({
      events: [
        { kind: "reconnected", t: T0 + 2000 },
        { kind: "reconnected", t: T0 + 4000 },
      ],
    });
    const r = recovery(
      { event: "reconnected", action: "BootNotification", maxMs: 5000 },
      boot,
      twice,
    );
    expect(r.detail).toBe(
      "no sent BootNotification after reconnected #0 before the next one",
    );
  });

  it("with capture order, a Boot logged just before the connection event counts as 0 ms", () => {
    // The station sends BootNotification from the socket-open handler and
    // emits "connected" afterwards: Boot at 3.999 s, event noted at 4 s
    // after 2 frames. The drop was noted after 1 frame, so b0 (frame 0)
    // belongs to the old connection and b1 (frame 1) to the new one.
    const early = [
      call("b0", 0, "BootNotification"),
      call("b1", 3999, "BootNotification"),
    ];
    const ordered = obs({
      events: [
        { kind: "disconnected", t: T0 + 1000, seq: 1 },
        { kind: "connected", t: T0 + 4000, seq: 2 },
        { kind: "reconnected", t: T0 + 4000, seq: 2 },
      ],
    });
    const r = recovery(
      { event: "reconnected", action: "BootNotification", maxMs: 500 },
      early,
      ordered,
    );
    expect(r.status).toBe("passed");
    expect(r.measuredMs).toBe(0);
    expect(r.frameRefs).toEqual([1]);
    // Without capture order only the clock counts: 3.999 s < 4 s.
    const timesOnly = obs({
      events: ordered.events.map(({ kind, t }) => ({ kind, t })),
    });
    expect(
      recovery(
        { event: "reconnected", action: "BootNotification", maxMs: 500 },
        early,
        timesOnly,
      ).detail,
    ).toBe(
      "no sent BootNotification after reconnected #0 before the run ended",
    );
  });

  it("no event, or no observations, fails", () => {
    expect(
      recovery(
        { event: "power_restored", action: "StatusNotification", maxMs: 1 },
        boot,
        dropped,
      ).detail,
    ).toBe("no power_restored in the run");
    expect(
      recovery(
        { event: "reconnected", action: "BootNotification", maxMs: 1 },
        boot,
        undefined,
      ).detail,
    ).toMatch(/^not evaluated: this run recorded no station events/);
  });

  it("refuses a spec without maxMs or with an unknown event", () => {
    expect(
      recovery(
        { event: "reconnected", action: "BootNotification" },
        boot,
        dropped,
      ).detail,
    ).toBe("recovery_time requires 'maxMs'");
    expect(
      recovery(
        { event: "boot" as never, action: "BootNotification", maxMs: 1 },
        boot,
        dropped,
      ).detail,
    ).toMatch(/^recovery_time requires 'event'/);
  });
});
