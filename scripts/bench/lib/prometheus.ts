import { BenchValidationError } from "./flags.ts";

// ---------------------------------------------------------------------------
// Prometheus text exposition — parsing and before/after histogram diffing.
// ---------------------------------------------------------------------------

export interface Sample {
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly value: number;
}

const SAMPLE_LINE = /^([A-Za-z_:][A-Za-z0-9_:]*)(\{.*\})?\s+(\S+)$/;

function parseLabels(raw: string | undefined): Record<string, string> {
  if (!raw) return {};
  const body = raw.slice(1, -1); // strip { }
  const labels: Record<string, string> = {};
  // Labels are `key="value"` pairs separated by commas; values may contain
  // escaped `\"`, `\\` and `\n` (the exact escaping `render.ts` produces).
  const re = /([A-Za-z_][A-Za-z0-9_]*)="((?:[^"\\]|\\.)*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    const key = m[1]!;
    const value = m[2]!
      .replace(/\\n/g, "\n")
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\");
    labels[key] = value;
  }
  return labels;
}

/** Parse a Prometheus text-exposition body (the `/metrics` response) into a
 *  flat sample list. `# HELP` / `# TYPE` / blank lines are skipped; anything
 *  else that fails to parse is skipped too, rather than throwing — a scrape
 *  racing a daemon restart should degrade, not crash the whole sweep. */
export function parseExposition(text: string): Sample[] {
  const samples: Sample[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    const m = SAMPLE_LINE.exec(trimmed);
    if (!m) continue;
    const value = Number(m[3]);
    if (!Number.isFinite(value)) continue;
    samples.push({ name: m[1]!, labels: parseLabels(m[2]), value });
  }
  return samples;
}

export function findSamples(
  samples: readonly Sample[],
  name: string,
): Sample[] {
  return samples.filter((s) => s.name === name);
}

export function counterValue(
  samples: readonly Sample[],
  name: string,
  labels: Readonly<Record<string, string>> = {},
): number {
  let total = 0;
  for (const s of samples) {
    if (s.name !== name) continue;
    if (Object.entries(labels).every(([k, v]) => s.labels[k] === v)) {
      total += s.value;
    }
  }
  return total;
}

/** The registered-charge-point gauge, labelled by state. */
/**
 * The counter this benchmark's own metrics work added, used as a version
 * probe.
 *
 * A daemon old enough to serve `/metrics` but predating the timeout and
 * eviction counters passes every other preflight check and then reports
 * **zero** for both — so on OCPP 1.6 the run says "no abandoned calls", the
 * headline knee signal, with nothing to say the counter simply is not there.
 * This one is rendered unconditionally, even at zero, so its *absence* means
 * the daemon is too old rather than that nothing has happened.
 */
export const EVICTIONS_METRIC = "ocppcp_ocpp_pending_calls_evicted_total";

/** Throws when `/metrics` predates the counters this benchmark reads. */
export function assertMetricsAreCurrent(samples: readonly Sample[]): void {
  if (samples.some((s) => s.name === EVICTIONS_METRIC)) return;
  throw new BenchValidationError(
    `this daemon's /metrics does not expose ${EVICTIONS_METRIC}, so it predates ` +
      `the counters this benchmark reads. The "timeouts" and eviction columns ` +
      `would report 0 because the counters are missing, not because nothing ` +
      `happened — and on OCPP-1.6J that is the headline knee signal. Upgrade ` +
      `the daemon, or run the benchmark from the same checkout.`,
  );
}

export const CHARGE_POINTS_METRIC = "ocppcp_charge_points";
/** The state `ChargePoint.status` takes while disconnected or pre-boot. */
export const UNAVAILABLE_STATE = "Unavailable";

export interface FleetGauge {
  /** Every registered charge point, whatever its state. */
  readonly total: number;
  /** Those past boot — the settle criterion, and bounded/cheap where
   *  `cp.list` is neither (its result schema caps at 10,000 entries, so polling
   *  it past that size fails validation and the RPC answers `internal`). */
  readonly connected: number;
}

/** Read `ocppcp_charge_points` out of one scrape. */
export function fleetGauge(samples: readonly Sample[]): FleetGauge {
  let total = 0;
  let connected = 0;
  for (const s of samples) {
    if (s.name !== CHARGE_POINTS_METRIC) continue;
    total += s.value;
    if (s.labels.state !== UNAVAILABLE_STATE) connected += s.value;
  }
  return { total, connected };
}

/**
 * What a fleet gauge reading says about **this run's own** charge points.
 *
 * `ocppcp_charge_points` is a daemon-wide gauge with no `cpId` label, so
 * subtracting a baseline taken at preflight is the only arithmetic available.
 * That subtraction assumes the pre-existing population is constant — and
 * `--allow-existing` is precisely the flag that says it is not. A bystander
 * disconnecting made the run report one of its *own* charge points as
 * unsettled and undercount `connected`; a bystander connecting let a step
 * settle before this run's fleet was up. Both wrong, both silent.
 *
 * So the subtraction is still done — there is nothing better to offer without
 * polling every charge point individually, which at these fleet sizes is
 * itself a load on the daemon being measured — but the result now says whether
 * it is attributable. A number with a stated caveat beats a wrong number.
 */
export interface ConnectivityAttribution {
  /** This run's connected charge points: exact when `attributable`, and the
   *  baseline-subtracted estimate otherwise. Never above `owned`. */
  readonly connected: number;
  /** True only when every registered charge point on the daemon belongs to
   *  this run, so the gauge needs no subtraction at all. */
  readonly attributable: boolean;
  /** Why the number is only an estimate. `null` when it is exact. */
  readonly caveat: string | null;
}

/**
 * Attribute one gauge reading to this run's fleet.
 *
 * Exact in the default mode: {@link assertDaemonEmpty} refuses a daemon that
 * holds anything, so `baseline.total === 0` and every connected charge point
 * is this run's — no subtraction, nothing to be wrong about. The one thing
 * still checked there is that the population has not grown behind the run's
 * back: someone creating charge points on a daemon the preflight found empty
 * contaminates it just as thoroughly, and `total` says so for free in the same
 * scrape.
 *
 * Never exact under `--allow-existing` with a non-empty daemon, and not
 * because a drift was detected — because it cannot be. A bystander
 * disconnecting while one of this run's charge points connects nets to zero on
 * both `total` and `connected`.
 */
export function attributeConnectivity(
  baseline: FleetGauge,
  now: FleetGauge,
  owned: number,
): ConnectivityAttribution {
  const clamp = (n: number): number => Math.max(0, Math.min(owned, n));
  if (baseline.total === 0) {
    if (now.total === owned) {
      return {
        connected: clamp(now.connected),
        attributable: true,
        caveat: null,
      };
    }
    return {
      connected: clamp(now.connected),
      attributable: false,
      caveat:
        `the daemon holds ${now.total} charge point(s) but this run created ` +
        `${owned} — either a \`cp.create_many\` outlived its client deadline and ` +
        `is still registering ids this run never got back, or something else ` +
        `is creating or deleting charge points on this daemon. Either way the ` +
        `connected count is not this run's fleet counted`,
    };
  }
  return {
    connected: clamp(now.connected - baseline.connected),
    attributable: false,
    caveat:
      `--allow-existing: ${baseline.total} pre-existing charge point(s) share ` +
      `this gauge, and the connected count is the baseline subtracted rather ` +
      `than this run's fleet counted. A bystander connecting or disconnecting ` +
      `moves it in either direction and is undetectable from here`,
  };
}

/** Preflight guard: refuse to measure a daemon that already holds charge
 *  points, because `/metrics` carries no `cpId` label — their traffic would
 *  land in the same histogram as the bench fleet's while the reported `N`
 *  counts only the charge points this script created. Returns the
 *  pre-existing count, which the report and the `--out` file record when
 *  `--allow-existing` waives the refusal. */
export function assertDaemonEmpty(
  samples: readonly Sample[],
  allowExisting: boolean,
): number {
  const { total } = fleetGauge(samples);
  if (total > 0 && !allowExisting) {
    throw new Error(
      `the daemon already holds ${total} charge point(s). Their OCPP traffic ` +
        `would be counted in this run's histogram while N counts only the ` +
        `bench's own fleet, so the N-vs-latency curve would be wrong. Point ` +
        `--daemon-url at a dedicated bench daemon, or pass --allow-existing ` +
        `to run anyway (the count is then recorded in the report).`,
    );
  }
  return total;
}

/** The most charge points an `events.subscribe` ack can carry.
 *
 *  `subscribeResultSchema` (`packages/contracts/src/envelope.ts`) puts `snapshot.cps`
 *  through `PER_STATION` (`packages/contracts/src/limits.ts`), and
 *  `captureSubscribeSnapshot` (`apps/cli/src/server/subscribeSnapshot.ts`) fills that
 *  snapshot with the daemon's whole registry **regardless of the requested
 *  scope** — the client uses it unconditionally to refresh its cache. So there
 *  is no narrower subscription the bench could ask for instead: over 10,000
 *  charge points, every subscribe fails schema validation.
 *
 *  A bounded array size is a control-plane invariant, not an oversight, so the
 *  refusal belongs here. Asserted in the unit tests so a change to the
 *  daemon-side cap fails loudly on this side rather than turning back into a
 *  schema error mid-sweep. */
export const SUBSCRIBE_SNAPSHOT_CAP = 10_000;

/** Whether a daemon holding `total` charge points can still answer the
 *  bench's `events.subscribe`. */
export function subscriptionSnapshotFits(total: number): boolean {
  return total <= SUBSCRIBE_SNAPSHOT_CAP;
}

/** Refuse `--allow-existing` on a daemon too full to answer the subscribe.
 *
 *  Checked in the preflight rather than discovered when `FleetWatcher.open`
 *  dies inside a Zod error: the run would otherwise fail after the banner, with
 *  a message naming a schema rather than the condition. The bench's own fleet
 *  is created *after* the subscribe, so only the pre-existing count matters —
 *  which is why this can only bite under `--allow-existing`. */
export function assertSubscriptionSnapshotFits(total: number): void {
  if (subscriptionSnapshotFits(total)) return;
  throw new Error(
    `--allow-existing needs a subscription snapshot of at most ` +
      `${SUBSCRIBE_SNAPSHOT_CAP} charge points; the daemon holds ${total}. The ` +
      `bench subscribes to the daemon's event stream before creating anything, ` +
      `and the ack carries a snapshot of the whole registry through a ` +
      `${SUBSCRIBE_SNAPSHOT_CAP}-element schema cap, so the subscribe would ` +
      `fail. Delete the pre-existing charge points, or point --daemon-url at a ` +
      `dedicated bench daemon.`,
  );
}

export interface HistogramBucketDelta {
  readonly le: number;
  readonly count: number;
}

export interface HistogramSeriesDelta {
  readonly action: string;
  /** Finite buckets, ascending `le`, cumulative counts (delta over the
   *  window — still cumulative, since a cumulative counter's difference
   *  over a window is itself a cumulative distribution of that window). */
  readonly buckets: readonly HistogramBucketDelta[];
  readonly sum: number;
  /** Total samples in the window (equals the `+Inf` bucket's delta). */
  readonly count: number;
}

/** A counter delta can only be negative if the daemon restarted mid-window
 *  (Prometheus counters never decrease otherwise). Clamped to 0 rather than
 *  reported negative or thrown — a restart mid-sweep should show up as
 *  suspiciously low counts, not crash the report. */
function clampedDelta(before: number, after: number): number {
  return Math.max(0, after - before);
}

/** Diff two scrapes of one histogram metric, per `action` label, returning
 *  only actions present in `after`. Buckets missing from `before` (a brand
 *  new action label) are treated as starting at 0. */
export function diffHistogram(
  before: readonly Sample[],
  after: readonly Sample[],
  metricName: string,
): Map<string, HistogramSeriesDelta> {
  const bucketName = `${metricName}_bucket`;
  const sumName = `${metricName}_sum`;
  const countName = `${metricName}_count`;

  const afterBuckets = findSamples(after, bucketName);
  const actions = new Set(afterBuckets.map((s) => s.labels.action ?? ""));

  const result = new Map<string, HistogramSeriesDelta>();
  for (const action of actions) {
    const les = new Set<string>();
    for (const s of afterBuckets) {
      if ((s.labels.action ?? "") === action) les.add(s.labels.le ?? "");
    }
    const buckets: HistogramBucketDelta[] = [];
    let infCount = 0;
    for (const leRaw of les) {
      const beforeVal = counterValue(before, bucketName, { action, le: leRaw });
      const afterVal = counterValue(after, bucketName, { action, le: leRaw });
      const delta = clampedDelta(beforeVal, afterVal);
      if (leRaw === "+Inf") {
        infCount = delta;
      } else {
        const le = Number(leRaw);
        if (Number.isFinite(le)) buckets.push({ le, count: delta });
      }
    }
    buckets.sort((a, b) => a.le - b.le);
    const sum = clampedDelta(
      counterValue(before, sumName, { action }),
      counterValue(after, sumName, { action }),
    );
    const count = clampedDelta(
      counterValue(before, countName, { action }),
      counterValue(after, countName, { action }),
    );
    result.set(action, { action, buckets, sum, count: count || infCount });
  }
  return result;
}

/** Merge per-action deltas into one series (all actions share the same
 *  fixed bucket edges — `CALL_DURATION_BUCKETS_SECONDS` in
 *  `apps/cli/src/server/metrics/MetricsRecorder.ts` — so summing counts per `le`
 *  across actions is a valid histogram merge). */
export function mergeHistogramDeltas(
  deltas: ReadonlyMap<string, HistogramSeriesDelta>,
): HistogramSeriesDelta {
  const byLe = new Map<number, number>();
  let sum = 0;
  let count = 0;
  for (const series of deltas.values()) {
    for (const b of series.buckets) {
      byLe.set(b.le, (byLe.get(b.le) ?? 0) + b.count);
    }
    sum += series.sum;
    count += series.count;
  }
  const buckets = [...byLe.entries()]
    .map(([le, c]) => ({ le, count: c }))
    .sort((a, b) => a.le - b.le);
  return { action: "*", buckets, sum, count };
}

export type QuantileResult =
  | { readonly kind: "value"; readonly seconds: number }
  /** The quantile falls past the last finite bucket edge (the `+Inf`
   *  bucket) — there is no upper edge to interpolate against, so this is
   *  reported as "past the last bucket" rather than a fabricated number. */
  | { readonly kind: "overflow"; readonly lastEdge: number }
  | { readonly kind: "no-data" };

/** Linear-interpolation histogram quantile, the same approximation
 *  Prometheus's own `histogram_quantile()` uses: assume samples are
 *  uniformly distributed within each bucket. Resolution is bounded by the
 *  fixed bucket edges (`CALL_DURATION_BUCKETS_SECONDS`); a quantile that
 *  lands inside a wide bucket (e.g. 5s..10s) is only as precise as that
 *  bucket is narrow. */
export function histogramQuantile(
  series: HistogramSeriesDelta,
  q: number,
): QuantileResult {
  if (series.count <= 0) return { kind: "no-data" };
  const target = q * series.count;
  let prevLe = 0;
  let prevCount = 0;
  for (const { le, count } of series.buckets) {
    if (target <= count) {
      if (count === prevCount) return { kind: "value", seconds: le };
      const frac = (target - prevCount) / (count - prevCount);
      return { kind: "value", seconds: prevLe + frac * (le - prevLe) };
    }
    prevLe = le;
    prevCount = count;
  }
  return { kind: "overflow", lastEdge: prevLe };
}

export function formatSeconds(q: QuantileResult): string {
  if (q.kind === "no-data") return "-";
  if (q.kind === "overflow") return `>${q.lastEdge}s`;
  return q.seconds < 1
    ? `${(q.seconds * 1000).toFixed(0)}ms`
    : `${q.seconds.toFixed(2)}s`;
}
