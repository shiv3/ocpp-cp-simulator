// Unit tests for the pure logic in lib.ts — flag validation, the Prometheus
// exposition parser, and histogram diffing/quantile math. Runs under `bun
// test` (picked up by `bun.test` name filter, see package.json's `test:bun`).
import { describe, expect, it } from "bun:test";
import { z } from "zod";
// The real daemon-side cap the bench's literal stands in for. Imported here,
// not in lib.ts, which stays zod-free.
import { PER_STATION } from "../../../packages/contracts/src/limits.ts";
import {
  BenchValidationError,
  EVICTIONS_METRIC,
  SUBSCRIBE_SNAPSHOT_CAP,
  type Sample,
  assertDaemonEmpty,
  assertMetricsAreCurrent,
  assertSubscriptionSnapshotFits,
  diffHistogram,
  fleetGauge,
  formatSeconds,
  histogramQuantile,
  mergeHistogramDeltas,
  parseExposition,
  subscriptionSnapshotFits,
} from "../lib.ts";

function bucketSet(
  action: string,
  cumulative: readonly number[],
  edges: readonly number[],
): Sample[] {
  const out = edges.map((le, i) =>
    histSample(
      "ocppcp_ocpp_call_duration_seconds_bucket",
      action,
      String(le),
      cumulative[i]!,
    ),
  );
  const total = cumulative[cumulative.length - 1]!;
  out.push(
    histSample(
      "ocppcp_ocpp_call_duration_seconds_bucket",
      action,
      "+Inf",
      total,
    ),
  );
  out.push({
    name: "ocppcp_ocpp_call_duration_seconds_sum",
    labels: { action },
    value: total * 0.1, // arbitrary, not exercised precisely here
  });
  out.push({
    name: "ocppcp_ocpp_call_duration_seconds_count",
    labels: { action },
    value: total,
  });
  return out;
}

function histSample(
  name: string,
  action: string,
  le: string,
  value: number,
): Sample {
  return { name, labels: { action, le }, value };
}

describe("parseExposition", () => {
  it("parses gauges, counters and skips HELP/TYPE/blank lines", () => {
    const text = [
      "# HELP ocppcp_charge_points x",
      "# TYPE ocppcp_charge_points gauge",
      'ocppcp_charge_points{state="Available"} 3',
      "",
      "ocppcp_ws_reconnects_total 7",
    ].join("\n");
    const samples = parseExposition(text);
    expect(samples).toEqual([
      {
        name: "ocppcp_charge_points",
        labels: { state: "Available" },
        value: 3,
      },
      { name: "ocppcp_ws_reconnects_total", labels: {}, value: 7 },
    ]);
  });

  it("unescapes label values the way render.ts escapes them", () => {
    const text = 'x{a="a \\"quoted\\" \\\\ line\\nbreak"} 1';
    const samples = parseExposition(text);
    expect(samples[0]!.labels.a).toBe('a "quoted" \\ line\nbreak');
  });

  it("ignores a line that fails to parse rather than throwing", () => {
    expect(() => parseExposition("not a metric line at all")).not.toThrow();
    expect(parseExposition("not a metric line at all")).toEqual([]);
  });
});

describe("diffHistogram / mergeHistogramDeltas / histogramQuantile", () => {
  const edges = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];

  it("computes a per-action delta between two cumulative scrapes", () => {
    const before = bucketSet(
      "Heartbeat",
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      edges,
    );
    // after: 10 samples total, 5 at/under 0.05s, 10 at/under 0.1s.
    const after = bucketSet(
      "Heartbeat",
      [0, 0, 5, 10, 10, 10, 10, 10, 10, 10, 10],
      edges,
    );
    const deltas = diffHistogram(
      before,
      after,
      "ocppcp_ocpp_call_duration_seconds",
    );
    const hb = deltas.get("Heartbeat")!;
    expect(hb.count).toBe(10);
    expect(hb.buckets.find((b) => b.le === 0.05)?.count).toBe(5);
    expect(hb.buckets.find((b) => b.le === 0.1)?.count).toBe(10);
  });

  it("treats an action absent from the baseline as starting at 0", () => {
    const before: Sample[] = [];
    const after = bucketSet(
      "StartTransaction",
      [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
      edges,
    );
    const deltas = diffHistogram(
      before,
      after,
      "ocppcp_ocpp_call_duration_seconds",
    );
    expect(deltas.get("StartTransaction")?.count).toBe(1);
  });

  it("clamps a negative delta (counter reset) to zero instead of going negative", () => {
    const before = bucketSet(
      "Heartbeat",
      [5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5],
      edges,
    );
    const after = bucketSet(
      "Heartbeat",
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      edges,
    );
    const deltas = diffHistogram(
      before,
      after,
      "ocppcp_ocpp_call_duration_seconds",
    );
    expect(deltas.get("Heartbeat")?.count).toBe(0);
  });

  it("merges two actions' deltas into one series by summing per-bucket counts", () => {
    const before: Sample[] = [];
    const after = [
      ...bucketSet(
        "Heartbeat",
        [10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10],
        edges,
      ),
      ...bucketSet(
        "StartTransaction",
        [0, 0, 0, 0, 0, 10, 10, 10, 10, 10, 10],
        edges,
      ),
    ];
    const deltas = diffHistogram(
      before,
      after,
      "ocppcp_ocpp_call_duration_seconds",
    );
    const merged = mergeHistogramDeltas(deltas);
    expect(merged.count).toBe(20);
    expect(merged.buckets.find((b) => b.le === 0.01)?.count).toBe(10);
    expect(merged.buckets.find((b) => b.le === 0.5)?.count).toBe(20);
  });

  it("interpolates p50 linearly within the bucket the target falls in", () => {
    // 100 samples uniform up to bucket le=0.1 (cumulative 100 there), 0
    // below 0.05. p50 target = 50, which is exactly at 0.1 given the jump
    // from 0 (at 0.05) to 100 (at 0.1): interpolate between (0.05, 0) and
    // (0.1, 100) -> 0.05 + 0.5*(0.1-0.05) = 0.075.
    const before: Sample[] = [];
    const after = bucketSet(
      "Heartbeat",
      [0, 0, 0, 100, 100, 100, 100, 100, 100, 100, 100],
      edges,
    );
    const deltas = diffHistogram(
      before,
      after,
      "ocppcp_ocpp_call_duration_seconds",
    );
    const q = histogramQuantile(deltas.get("Heartbeat")!, 0.5);
    expect(q.kind).toBe("value");
    expect((q as { seconds: number }).seconds).toBeCloseTo(0.075, 10);
  });

  it("reports overflow when the quantile falls past the last finite bucket", () => {
    // All 10 samples land past the last finite edge (30s) — impossible in
    // practice for this histogram (the +Inf bucket count would then exceed
    // every finite bucket), constructed here purely to exercise the
    // overflow branch.
    const before: Sample[] = [];
    const zeros = edges.map(() => 0);
    const bucketsBefore = bucketSet("Heartbeat", zeros, edges);
    // Manually raise +Inf above every finite bucket.
    const after = bucketsBefore.map((s) =>
      s.labels.le === "+Inf" ? { ...s, value: 10 } : s,
    );
    const deltas = diffHistogram(
      before,
      after,
      "ocppcp_ocpp_call_duration_seconds",
    );
    const q = histogramQuantile(deltas.get("Heartbeat")!, 0.99);
    expect(q.kind).toBe("overflow");
  });

  it("reports no-data for a series with zero samples", () => {
    const before: Sample[] = [];
    const after = bucketSet(
      "Heartbeat",
      edges.map(() => 0),
      edges,
    );
    const deltas = diffHistogram(
      before,
      after,
      "ocppcp_ocpp_call_duration_seconds",
    );
    expect(histogramQuantile(deltas.get("Heartbeat")!, 0.5)).toEqual({
      kind: "no-data",
    });
  });
});

describe("formatSeconds", () => {
  it("renders sub-second values in ms and larger ones in s", () => {
    expect(formatSeconds({ kind: "value", seconds: 0.075 })).toBe("75ms");
    expect(formatSeconds({ kind: "value", seconds: 1.5 })).toBe("1.50s");
    expect(formatSeconds({ kind: "overflow", lastEdge: 30 })).toBe(">30s");
    expect(formatSeconds({ kind: "no-data" })).toBe("-");
  });
});

describe("fleetGauge", () => {
  const scrape = (text: string): Sample[] => parseExposition(text);

  it("sums the gauge and excludes Unavailable from the connected count", () => {
    const samples = scrape(
      [
        "# TYPE ocppcp_charge_points gauge",
        'ocppcp_charge_points{state="Available"} 7',
        'ocppcp_charge_points{state="Charging"} 2',
        'ocppcp_charge_points{state="Unavailable"} 3',
        "ocppcp_transactions_active 2",
      ].join("\n"),
    );
    expect(fleetGauge(samples)).toEqual({ total: 12, connected: 9 });
  });

  it("reports zeroes for an empty daemon", () => {
    expect(fleetGauge(scrape("ocppcp_transactions_active 0"))).toEqual({
      total: 0,
      connected: 0,
    });
  });
});

describe("assertDaemonEmpty", () => {
  const withCps = (n: number): Sample[] =>
    parseExposition(`ocppcp_charge_points{state="Available"} ${n}`);

  it("refuses a daemon that already holds charge points", () => {
    // /metrics has no cpId label by design, so pre-existing charge points'
    // traffic lands in the same histogram as the bench fleet's while the
    // reported N counts only the bench's own.
    expect(() => assertDaemonEmpty(withCps(4), false)).toThrow(
      /already holds 4 charge point/,
    );
  });

  it("returns 0 for an empty daemon", () => {
    expect(assertDaemonEmpty(withCps(0), false)).toBe(0);
    expect(assertDaemonEmpty(parseExposition(""), false)).toBe(0);
  });

  it("returns the pre-existing count when --allow-existing waives the refusal", () => {
    expect(assertDaemonEmpty(withCps(4), true)).toBe(4);
  });
});

describe("--allow-existing is refused above the subscription snapshot cap (#302)", () => {
  it("matches the daemon-side PER_STATION cap it is standing in for", () => {
    // `lib.ts` is deliberately zod-free, so the cap is a literal there. This
    // test is what keeps the literal honest: a change to `PER_STATION` fails
    // here rather than turning back into a Zod error mid-sweep.
    const parsed = PER_STATION(z.string()).safeParse(
      Array.from({ length: SUBSCRIBE_SNAPSHOT_CAP }, () => "cp"),
    );
    expect(parsed.success).toBe(true);
    const over = PER_STATION(z.string()).safeParse(
      Array.from({ length: SUBSCRIBE_SNAPSHOT_CAP + 1 }, () => "cp"),
    );
    expect(over.success).toBe(false);
  });

  it("admits a daemon holding exactly the cap and refuses one over it", () => {
    expect(subscriptionSnapshotFits(0)).toBe(true);
    expect(subscriptionSnapshotFits(SUBSCRIBE_SNAPSHOT_CAP)).toBe(true);
    expect(subscriptionSnapshotFits(SUBSCRIBE_SNAPSHOT_CAP + 1)).toBe(false);
    expect(() =>
      assertSubscriptionSnapshotFits(SUBSCRIBE_SNAPSHOT_CAP),
    ).not.toThrow();
  });

  it("names the condition and both numbers, not the schema that failed", () => {
    // The finding: with more than 10,000 pre-existing charge points the wildcard
    // `events.subscribe` fails every time, because its ack carries the whole
    // registry through `PER_STATION` regardless of the requested scope. The run
    // died inside a Zod error after the banner. A documented mode that cannot
    // start under a documented condition has to say the condition.
    let message = "";
    try {
      assertSubscriptionSnapshotFits(15_000);
    } catch (err) {
      message = String(err);
    }
    expect(message).toContain("--allow-existing");
    expect(message).toContain("10000");
    expect(message).toContain("15000");
  });
});

describe("refusing a daemon whose /metrics predates this benchmark (#302)", () => {
  const current = [
    'ocppcp_charge_points{state="Available"} 3',
    `${EVICTIONS_METRIC} 0`,
  ].join("\n");

  it("accepts a daemon that renders the eviction counter, even at zero", () => {
    // Rendered unconditionally, so its presence — not its value — is the
    // probe. A zero here is a real zero.
    expect(() =>
      assertMetricsAreCurrent(parseExposition(current)),
    ).not.toThrow();
  });

  it("refuses a daemon that serves /metrics without the counter", () => {
    // The failure this prevents: an older daemon passes every other check and
    // then reports 0 abandoned calls because the counter is missing, not
    // because nothing happened — and on 1.6 that is the headline knee signal.
    const old = parseExposition(
      [
        'ocppcp_charge_points{state="Available"} 3',
        'ocppcp_ocpp_messages_total{action="Heartbeat",direction="cp-to-csms"} 12',
      ].join("\n"),
    );
    expect(() => assertMetricsAreCurrent(old)).toThrow(BenchValidationError);
    expect(() => assertMetricsAreCurrent(old)).toThrow(/predates/);
    expect(() => assertMetricsAreCurrent(old)).toThrow(/knee signal/);
  });

  it("refuses an empty exposition rather than assuming the best", () => {
    expect(() => assertMetricsAreCurrent(parseExposition(""))).toThrow(
      BenchValidationError,
    );
  });

  it("is not fooled by a counter whose name merely starts the same", () => {
    const lookalike = parseExposition(`${EVICTIONS_METRIC}_bucket 4`);
    expect(() => assertMetricsAreCurrent(lookalike)).toThrow(
      BenchValidationError,
    );
  });
});
