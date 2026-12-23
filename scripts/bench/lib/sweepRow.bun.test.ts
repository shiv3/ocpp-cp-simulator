// Unit tests for the pure logic in lib.ts — flag validation, the Prometheus
// exposition parser, and histogram diffing/quantile math. Runs under `bun
// test` (picked up by `bun.test` name filter, see package.json's `test:bun`).
import { describe, expect, it } from "bun:test";
import {
  STEP_COLUMNS,
  type StepResult,
  answeredAfterWatchdog,
  attributeConnectivity,
  droppedDuringWindow,
  heartbeatLoadIsConfigured,
  mergeHistogramDeltas,
  row,
} from "../lib.ts";

describe("a step's reported row (#302)", () => {
  const emptyAggregate = mergeHistogramDeltas(new Map());

  function step(over: Partial<StepResult> = {}): StepResult {
    return {
      requested: 10,
      fleet: 10,
      connectedAtSettle: 10,
      connectedAtEnd: 10,
      connectivityAttributable: true,
      notSettled: 0,
      aggregate: emptyAggregate,
      heartbeat: null,
      timeouts: 0,
      evictions: 0,
      errors: 0,
      reconnects: 0,
      reconnectsSinceOverrideLoss: null,
      heartbeatOverrideLost: false,
      heartbeatArmFailures: 0,
      heartbeatOverrideFailures: 0,
      unconfirmedStarts: 0,
      lateHolds: 0,
      retired: 0,
      ...over,
    };
  }

  const col = (r: StepResult, name: (typeof STEP_COLUMNS)[number]): string =>
    row(r)[STEP_COLUMNS.indexOf(name)]!;

  it("has one cell per column", () => {
    expect(row(step())).toHaveLength(STEP_COLUMNS.length);
  });

  it("labels a partial fleet with the size it actually has", () => {
    // 10 requested, 8 created, 8 connected used to print "N=10, connected=8,
    // unsettled=0" — attributing the latency to a fleet that never existed.
    const r = step({
      requested: 10,
      fleet: 8,
      connectedAtSettle: 8,
      connectedAtEnd: 8,
      notSettled: 0,
    });
    expect(col(r, "N")).toBe("8");
    expect(col(r, "uncreated")).toBe("2");
    expect(col(r, "connected")).toBe("8");
    expect(col(r, "unsettled")).toBe("0");
  });

  it("reports no uncreated charge points when the whole fleet came up", () => {
    expect(col(step(), "uncreated")).toBe("0");
  });

  it("prints n/a, not 0, where the watchdog does not exist", () => {
    // OCPP 2.x has no per-CALL watchdog, so nothing feeds the timeout
    // counter there. A 0 would read as "no calls were abandoned".
    expect(col(step({ timeouts: null }), "timeouts")).toBe("n/a");
    expect(col(step({ timeouts: 3 }), "timeouts")).toBe("3");
  });

  it("keeps late answers out of the timeout column", () => {
    // A duration is only observed when an answer arrives, so a CALL that was
    // never answered contributes nothing to the histogram at all.
    const late = mergeHistogramDeltas(
      new Map([
        [
          "Heartbeat",
          {
            action: "Heartbeat",
            buckets: [
              { le: 1, count: 1 },
              { le: 30, count: 1 },
            ],
            count: 4,
            sum: 100,
          },
        ],
      ]),
    );
    const r = step({ aggregate: late, timeouts: 0 });
    expect(answeredAfterWatchdog(r)).toBe(3);
    expect(col(r, "late>30s")).toBe("3");
    expect(col(r, "timeouts")).toBe("0");
  });

  it("surfaces unconfirmed transaction starts", () => {
    expect(col(step({ unconfirmedStarts: 7 }), "unconf.tx")).toBe("7");
  });
});

describe("attributing connectivity to this run's own fleet (#302)", () => {
  const g = (total: number, connected: number) => ({ total, connected });

  it("needs no subtraction on a daemon the preflight found empty", () => {
    // `assertDaemonEmpty` guarantees baseline.total === 0 without
    // --allow-existing, so every connected charge point is this run's and the
    // number is exact.
    const a = attributeConnectivity(g(0, 0), g(10, 10), 10);
    expect(a).toEqual({ connected: 10, attributable: true, caveat: null });
  });

  it("marks a row estimated when something else created charge points mid-run", () => {
    // The daemon was empty at preflight and now holds more than this run
    // created: someone else is using it, and the gauge is no longer ours.
    // Detectable for free from `total` in the same scrape.
    const a = attributeConnectivity(g(0, 0), g(12, 12), 10);
    expect(a.attributable).toBe(false);
    expect(a.caveat).toMatch(/creating or deleting/);
    expect(a.connected).toBe(10); // never above what this run created
  });

  it("never claims attribution under --allow-existing, even when nothing looks wrong", () => {
    // THE finding. A bystander disconnecting while one of this run's charge
    // points connects nets to zero on BOTH gauges, so "no drift detected" is
    // not evidence of no drift. Subtracting a baseline that the flag exists to
    // permit changing is inference, not attribution.
    const a = attributeConnectivity(g(5, 5), g(15, 15), 10);
    expect(a.connected).toBe(10);
    expect(a.attributable).toBe(false);
    expect(a.caveat).toMatch(/pre-existing/);
  });

  it("does not let a bystander's disconnect report one of ours as unsettled", () => {
    // Before: baseline 5 connected, 10 of ours up, one bystander drops → the
    // gauge reads 14 and the subtraction says 9 of ours are connected, naming
    // a charge point of ours that is in fact fine. It still says 9 — there is
    // no way to know better from a gauge with no cpId label — but it no longer
    // says it as a fact.
    const a = attributeConnectivity(g(5, 5), g(15, 14), 10);
    expect(a.connected).toBe(9);
    expect(a.attributable).toBe(false);
  });

  it("clamps to the fleet this run created", () => {
    // A bystander connecting can push the subtraction above the number of
    // charge points this run owns; reporting 11-of-10 connected is worse than
    // reporting 10 with a caveat.
    expect(attributeConnectivity(g(5, 3), g(15, 15), 10).connected).toBe(10);
    // And it never goes negative when the baseline shrinks.
    expect(attributeConnectivity(g(5, 5), g(11, 2), 10).connected).toBe(0);
  });

  it("marks the row in the table, so the caveat travels with the number", () => {
    const base: StepResult = {
      requested: 10,
      fleet: 10,
      connectedAtSettle: 10,
      connectedAtEnd: 10,
      connectivityAttributable: true,
      notSettled: 0,
      aggregate: mergeHistogramDeltas(new Map()),
      heartbeat: null,
      timeouts: 0,
      evictions: 0,
      errors: 0,
      reconnects: 0,
      reconnectsSinceOverrideLoss: null,
      heartbeatOverrideLost: false,
      heartbeatArmFailures: 0,
      heartbeatOverrideFailures: 0,
      unconfirmedStarts: 0,
      lateHolds: 0,
      retired: 0,
    };
    expect(row(base)[STEP_COLUMNS.indexOf("conn.src")]).toBe("own");
    expect(
      row({ ...base, connectivityAttributable: false })[
        STEP_COLUMNS.indexOf("conn.src")
      ],
    ).toBe("est");
  });
});

describe("a row discloses a heartbeat load that drifted (#302)", () => {
  const base: StepResult = {
    requested: 10,
    fleet: 10,
    connectedAtSettle: 10,
    connectedAtEnd: 10,
    connectivityAttributable: true,
    notSettled: 0,
    aggregate: mergeHistogramDeltas(new Map()),
    heartbeat: null,
    timeouts: 0,
    evictions: 0,
    errors: 0,
    reconnects: 0,
    reconnectsSinceOverrideLoss: null,
    heartbeatOverrideLost: false,
    heartbeatArmFailures: 0,
    heartbeatOverrideFailures: 0,
    unconfirmedStarts: 0,
    lateHolds: 0,
    retired: 0,
  };

  it("reads `set` only when every condition for the claim holds", () => {
    expect(heartbeatLoadIsConfigured(base)).toBe(true);
    expect(row(base)[STEP_COLUMNS.indexOf("hb.load")]).toBe("set");
  });

  it("reads `drift` when a reapplication RPC failed", () => {
    // Previously a stderr WARNING and nothing else, so a collected result file
    // and a pasted table both said the load was the configured one.
    const r: StepResult = { ...base, heartbeatOverrideFailures: 1 };
    expect(heartbeatLoadIsConfigured(r)).toBe(false);
    expect(row(r)[STEP_COLUMNS.indexOf("hb.load")]).toBe("drift");
  });

  it("reads `drift` when a charge point's INITIAL arm failed", () => {
    // The marker over-claiming. `armLoad`'s first `start_heartbeat` per charge
    // point could fail, be printed, and be forgotten: `ready` still resolved,
    // that charge point stayed on its `BootNotification.conf` interval for the
    // whole run, and every row said `set`.
    const r: StepResult = { ...base, heartbeatArmFailures: 1 };
    expect(heartbeatLoadIsConfigured(r)).toBe(false);
    expect(row(r)[STEP_COLUMNS.indexOf("hb.load")]).toBe("drift");
  });

  it("keeps reading `drift` on later rows that added no new failures", () => {
    // The lib side of the CUMULATIVE contract: a row carrying a standing
    // failure count reads `drift` even though its own window added nothing.
    // The reason the counts are cumulative is that a failure in step 3 leaves
    // that charge point on the CSMS's cadence in steps 4, 5 and 6 — nothing
    // re-arms it — so a per-step delta would read 0 there and the row would go
    // back to claiming `set`.
    //
    // That `fleet-bench.ts` actually passes a cumulative value is verified by
    // reading, NOT by this test: mutation H put it back to a per-step delta and
    // the whole smoke suite still passed, because every smoke run has
    // `failed === 0` and both readings are then 0. No test in this repository
    // discriminates that choice.
    const later: StepResult = {
      ...base,
      reconnects: 0,
      heartbeatArmFailures: 1,
      heartbeatOverrideFailures: 2,
    };
    expect(row(later)[STEP_COLUMNS.indexOf("reconnects")]).toBe("0");
    expect(row(later)[STEP_COLUMNS.indexOf("hb.load")]).toBe("drift");
  });

  it("reads `drift` once the watcher is lost, ZERO reconnects included", () => {
    // The inversion. This case used to assert `set`, on the reasoning that
    // "the override only needs reapplying after an accepted boot, so a fleet
    // that never reconnects keeps the cadence". That reasoning was wrong: it
    // used `ocppcp_ws_reconnects_total` as a stand-in for "a charge point
    // booted", and a charge point's *first* boot carries a
    // `BootNotification.conf` interval without necessarily incrementing that
    // counter. A fleet grown after the loss therefore drifted with the counter
    // reading 0 — and the marker built to stop silent over-claiming was itself
    // silently over-claiming.
    //
    // Nor is a sound boot signal enough: the socket can die between observing
    // a boot and issuing its reapplication, leaving a charge point owed one
    // that nothing will ever issue. So the rule is the blunt one — once the
    // reapplier is gone, nothing later can be established, and what cannot be
    // established reads `drift`.
    const r: StepResult = {
      ...base,
      heartbeatOverrideLost: true,
      reconnectsSinceOverrideLoss: 0,
    };
    expect(heartbeatLoadIsConfigured(r)).toBe(false);
    expect(row(r)[STEP_COLUMNS.indexOf("hb.load")]).toBe("drift");
  });

  it("keeps the reconnect count as a diagnostic beside the marker", () => {
    // It is no longer what `hb.load` is derived from, but it is still the
    // "how many" under the marker's "whether", and a window delta of 0 must
    // not be mistaken for it: a charge point that reconnects during creation,
    // settling or the warmup has already done so by the time the `before`
    // scrape is taken.
    const r: StepResult = {
      ...base,
      reconnects: 0,
      heartbeatOverrideLost: true,
      reconnectsSinceOverrideLoss: 2,
    };
    expect(row(r)[STEP_COLUMNS.indexOf("reconnects")]).toBe("0");
    expect(r.reconnectsSinceOverrideLoss).toBe(2);
    expect(row(r)[STEP_COLUMNS.indexOf("hb.load")]).toBe("drift");
  });

  it("stays `set` while the socket is up, however many reconnects the window saw", () => {
    // A reconnect with the watcher still up is reapplied, so the cadence
    // holds. `heartbeatOverrideLost: false` is what says "still up", and
    // `reconnectsSinceOverrideLoss: null` must not be confused with zero.
    const r: StepResult = { ...base, reconnects: 9 };
    expect(r.heartbeatOverrideLost).toBe(false);
    expect(r.reconnectsSinceOverrideLoss).toBe(null);
    expect(heartbeatLoadIsConfigured(r)).toBe(true);
    expect(row(r)[STEP_COLUMNS.indexOf("hb.load")]).toBe("set");
  });
});

describe("end-of-window connectivity (#302)", () => {
  const base = {
    requested: 10,
    fleet: 10,
    connectivityAttributable: true,
    notSettled: 0,
    aggregate: mergeHistogramDeltas(new Map()),
    heartbeat: null,
    timeouts: 0,
    evictions: 0,
    errors: 0,
    reconnects: 0,
    reconnectsSinceOverrideLoss: null,
    heartbeatOverrideLost: false,
    heartbeatArmFailures: 0,
    heartbeatOverrideFailures: 0,
    unconfirmedStarts: 0,
    lateHolds: 0,
    retired: 0,
  };

  it("reports the fleet that generated the histogram, not the one that settled", () => {
    // The finding: a charge point lost during the warmup or the window still
    // counted as connected, so the row claimed N connected while the histogram
    // covered only the survivors.
    const r: StepResult = { ...base, connectedAtSettle: 10, connectedAtEnd: 7 };
    const cells = row(r);
    expect(cells[STEP_COLUMNS.indexOf("connected")]).toBe("7");
    expect(cells[STEP_COLUMNS.indexOf("dropped")]).toBe("3");
    expect(droppedDuringWindow(r)).toBe(3);
  });

  it("shows nothing dropped when the fleet held up", () => {
    const r: StepResult = {
      ...base,
      connectedAtSettle: 10,
      connectedAtEnd: 10,
    };
    expect(row(r)[STEP_COLUMNS.indexOf("dropped")]).toBe("0");
  });

  it("never reports a negative drop when the fleet grew back", () => {
    // A charge point that reconnected inside the window can leave the end
    // count above the settle count; that is not "-2 dropped".
    const r: StepResult = { ...base, connectedAtSettle: 8, connectedAtEnd: 10 };
    expect(droppedDuringWindow(r)).toBe(0);
    expect(row(r)[STEP_COLUMNS.indexOf("connected")]).toBe("10");
  });
});

describe("a row discloses a duty cycle that slipped (#302)", () => {
  const base: StepResult = {
    requested: 2,
    fleet: 2,
    connectedAtSettle: 2,
    connectedAtEnd: 2,
    connectivityAttributable: true,
    notSettled: 0,
    aggregate: mergeHistogramDeltas(new Map()),
    heartbeat: null,
    timeouts: 0,
    evictions: 0,
    errors: 0,
    reconnects: 0,
    reconnectsSinceOverrideLoss: null,
    heartbeatOverrideLost: false,
    heartbeatArmFailures: 0,
    heartbeatOverrideFailures: 0,
    unconfirmedStarts: 0,
    lateHolds: 0,
    retired: 0,
  };

  it("has one cell per column", () => {
    expect(row(base)).toHaveLength(STEP_COLUMNS.length);
  });

  it("shows transactions held longer than configured", () => {
    const cells = row({ ...base, lateHolds: 4 });
    expect(cells[STEP_COLUMNS.indexOf("late hold")]).toBe("4");
  });

  it("shows charge points withdrawn from the cycle", () => {
    // Retiring one drops the fleet's offered load for the rest of the run, so
    // the row has to say so rather than reporting a load it no longer applies.
    const cells = row({ ...base, retired: 1 });
    expect(cells[STEP_COLUMNS.indexOf("retired")]).toBe("1");
  });
});
