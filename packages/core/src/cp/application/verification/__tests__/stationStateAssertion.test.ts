// station_state (schema 1.15) on hand-built samples: every expected
// number below is computed by hand from the samples in the comments.
import { describe, expect, it } from "vitest";
import { evaluateAssertions } from "../ScenarioAssertions";
import { stationStateProblem } from "../stationStateAssertion";
import type { CallFrame, Frame } from "../ocpp";
import type { RunObservations, StationSample } from "../stationObservations";
import type { AssertionSpec } from "../../scenario/ScenarioTypes";

const T0 = Date.parse("2030-01-01T00:00:00.000Z");

function sample(offsetMs: number, acceptedW: number): StationSample {
  return {
    t: T0 + offsetMs,
    status: acceptedW > 0 ? "Charging" : "Preparing",
    acceptedW,
    offeredW: acceptedW,
    currentA: acceptedW / 230,
    offeredCurrentA: acceptedW / 230,
    scheduleLimitW: null,
    boundW: null,
    soc: 40,
    activePhases: 1,
    limitedBy: "none",
    energyWh: offsetMs / 1000,
  };
}

// acceptedW: 0 from 0 s, 7000 from 2 s, 6900 from 5 s; the run ends at 8 s.
function observations(
  overrides: Partial<RunObservations> = {},
): RunObservations {
  return {
    startedAt: T0,
    endedAt: T0 + 8000,
    timeScale: 1,
    events: [],
    samples: [sample(0, 0), sample(2000, 7000), sample(5000, 6900)],
    ...overrides,
  };
}

// The CSMS sets the limit at 1 s.
function profileCall(offsetMs = 1000): CallFrame {
  return {
    kind: "call",
    direction: "received",
    uniqueId: "p1",
    action: "SetChargingProfile",
    payload: {},
    timestamp: new Date(T0 + offsetMs).toISOString(),
    at: T0 + offsetMs,
    raw: "",
  };
}

const anchor = { action: "SetChargingProfile", direction: "received" as const };

function judge(
  spec: Partial<AssertionSpec>,
  obs: RunObservations | undefined = observations(),
  frames: Frame[] = [profileCall()],
) {
  const [result] = evaluateAssertions(
    [{ id: "s", type: "station_state", quantity: "acceptedW", ...spec }],
    frames,
    [],
    obs,
  );
  return result;
}

describe("station_state: at one instant", () => {
  it("reads the latest sample at or before the instant, within a percent tolerance", () => {
    // at 3 s the value is 7000; 3% of 7200 is 216 and |7000 - 7200| = 200.
    const r = judge({ afterMs: 3000, equals: 7200, tolerance: { pct: 3 } });
    expect(r.status).toBe("passed");
    expect(r.evidence).toBe(
      "acceptedW = 7000 at +3.000 s from the start of the run; expected = 7200 ± 3%",
    );
  });

  it("fails outside the tolerance and names the value", () => {
    // 2% of 7200 is 144 < 200.
    const r = judge({ afterMs: 3000, equals: 7200, tolerance: { pct: 2 } });
    expect(r.status).toBe("failed");
    expect(r.detail).toBe(
      "acceptedW = 7000 at +3.000 s from the start of the run; expected = 7200 ± 2%",
    );
  });

  it("takes the larger of an absolute and a percent slack", () => {
    // abs 250 > 2% of 7200 (144): |7000 - 7200| = 200 passes.
    expect(
      judge({ afterMs: 3000, equals: 7200, tolerance: { abs: 250, pct: 2 } })
        .status,
    ).toBe("passed");
  });

  it("compares strings and null exactly", () => {
    expect(
      judge({ quantity: "status", afterMs: 2000, equals: "Charging" }).status,
    ).toBe("passed");
    expect(judge({ quantity: "scheduleLimitW", equals: null }).status).toBe(
      "passed",
    );
    // null is not a number: a range never passes on it.
    expect(judge({ quantity: "scheduleLimitW", max: 1e9 }).status).toBe(
      "failed",
    );
  });

  it("an instant after the end of the run is not evaluated, never a pass", () => {
    const r = judge({ afterMs: 9000, min: 0 });
    expect(r.status).toBe("failed");
    expect(r.detail).toBe(
      "not evaluated: the run ended at +8.000 s from the start of the run, before +9.000 s",
    );
  });
});

describe("station_state: holds", () => {
  it("passes when every value from the anchor on stays within the bound", () => {
    // anchor 1 s, afterMs 1000 -> window 2 s..5 s: samples 7000 (2 s) and 6900 (5 s).
    const r = judge({
      anchor,
      afterMs: 1000,
      window: "holds",
      durationMs: 3000,
      max: 7000,
    });
    expect(r.status).toBe("passed");
    expect(r.evidence).toBe(
      "acceptedW between 6900 and 7000 over 2 sample(s) from +1.000 s to +4.000 s after received SetChargingProfile #0; expected <= 7000",
    );
    expect(r.frameRefs).toEqual([0]);
  });

  it("names the first value that breaks the bound", () => {
    const r = judge({
      anchor,
      afterMs: 1000,
      window: "holds",
      durationMs: 3000,
      max: 6950,
    });
    expect(r.status).toBe("failed");
    expect(r.detail).toBe(
      "acceptedW = 7000 at +1.000 s from received SetChargingProfile #0; expected <= 6950 from +1.000 s to +4.000 s",
    );
  });

  it("a window the run did not cover fails as not evaluated", () => {
    // the run ends at 4 s, the window closes at 5 s.
    const r = judge(
      { anchor, afterMs: 1000, window: "holds", durationMs: 3000, max: 7000 },
      observations({ endedAt: T0 + 4000 }),
    );
    expect(r.status).toBe("failed");
    expect(r.detail).toBe(
      "not evaluated: the run ended at +3.000 s from received SetChargingProfile #0, before +4.000 s",
    );
  });

  it("converts a scaled clock: 30 s of station time at scale 10 are 3 s of capture time", () => {
    const r = judge(
      {
        anchor,
        afterMs: 10_000,
        window: "holds",
        durationMs: 30_000,
        max: 7000,
      },
      observations({ timeScale: 10 }),
    );
    expect(r.status).toBe("passed");
    expect(r.evidence).toContain("from +10.000 s to +40.000 s");
  });
});

describe("station_state: reaches", () => {
  it("measures the time to the first passing value", () => {
    // window 1 s..3 s: 0 at 1 s, 7000 from 2 s -> reached after 1000 ms.
    const r = judge({
      anchor,
      window: "reaches",
      durationMs: 2000,
      min: 6000,
      max: 7000,
    });
    expect(r.status).toBe("passed");
    expect(r.measuredMs).toBe(1000);
    expect(r.evidence).toBe(
      "acceptedW = 7000 reached 1000 ms after +0.000 s from received SetChargingProfile #0; expected >= 6000 and <= 7000 within 2000 ms",
    );
  });

  it("fails when the window closes first", () => {
    const r = judge({ anchor, window: "reaches", durationMs: 500, min: 6000 });
    expect(r.status).toBe("failed");
    expect(r.detail).toBe(
      "acceptedW never >= 6000 from +0.000 s to +0.500 s after received SetChargingProfile #0 (last 0)",
    );
  });

  it("is not evaluated when the run ends before the window closes", () => {
    const r = judge(
      { anchor, window: "reaches", durationMs: 5000, min: 8000 },
      observations({ endedAt: T0 + 3000 }),
    );
    expect(r.status).toBe("failed");
    expect(r.detail).toMatch(/^not evaluated: the run ended at \+2\.000 s/);
  });
});

describe("station_state: what it cannot judge", () => {
  it("a run without samples fails as not evaluated", () => {
    // No observations at all (judge() would default them).
    const [r] = evaluateAssertions(
      [{ id: "s", type: "station_state", quantity: "acceptedW", min: 0 }],
      [profileCall()],
      [],
      undefined,
    );
    expect(r.status).toBe("failed");
    expect(r.detail).toMatch(
      /^not evaluated: this run took no station samples/,
    );
    expect(judge({ min: 0 }, observations({ samples: null })).status).toBe(
      "failed",
    );
  });

  it("a missing anchor fails", () => {
    const r = judge({ anchor, min: 0 }, observations(), []);
    expect(r.detail).toBe(
      "anchor not found: no received CALL for action=SetChargingProfile (occurrence 0)",
    );
  });

  it("an event anchor reads the run's events", () => {
    const r = judge(
      { anchor: { event: "power_restored" }, afterMs: 0, equals: 6900 },
      observations({ events: [{ kind: "power_restored", t: T0 + 6000 }] }),
    );
    expect(r.status).toBe("passed");
  });

  it.each([
    [{ quantity: undefined, min: 0 }, /requires 'quantity'/],
    [{}, /requires 'equals', 'min' or 'max'/],
    [{ min: 5, max: 1 }, /'min' is above 'max'/],
    [{ equals: "x", tolerance: { abs: 1 } }, /needs a numeric 'equals'/],
    [{ equals: 1, tolerance: {} }, /'tolerance' takes/],
    [{ min: 0, window: "holds" }, /requires a non-negative 'durationMs'/],
    [{ min: 0, durationMs: 5 }, /belongs to window/],
    [
      { min: 0, anchor: { action: "A", event: "connected" } },
      /either 'action' or 'event'/,
    ],
    [{ min: 0, anchor: { event: "boot" } }, /'anchor.event' must be one of/],
  ])("refuses a malformed spec %#", (extra, message) => {
    const spec = {
      id: "s",
      type: "station_state",
      quantity: "acceptedW",
      ...extra,
    } as unknown as AssertionSpec;
    expect(stationStateProblem(spec)).toMatch(message);
    expect(judge(extra as unknown as Partial<AssertionSpec>).status).toBe(
      "failed",
    );
  });
});
