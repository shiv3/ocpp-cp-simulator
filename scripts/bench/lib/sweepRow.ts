import {
  formatSeconds,
  histogramQuantile,
  type mergeHistogramDeltas,
} from "./prometheus.ts";

// ---------------------------------------------------------------------------
// One sweep step's reported row. Here rather than in fleet-bench.ts because
// that file connects a socket and calls main() on import, so nothing in it can
// be unit-tested; the row's labelling is a claim about what a number describes
// and must be.
// ---------------------------------------------------------------------------

export interface StepResult {
  /** The fleet size this step *asked* for — the `--counts` entry. */
  readonly requested: number;
  /** The fleet size it actually has. `cp.create_many` succeeds partially, so
   *  the two diverge the moment a creation fails, and reporting a row's
   *  latency under `requested` attributes it to a fleet that never existed. */
  readonly fleet: number;
  /** Charge points connected when the step finished settling, i.e. before the
   *  warmup and the measurement window. */
  readonly connectedAtSettle: number;
  /** Whether `connectedAtSettle`, `connectedAtEnd`, `notSettled` and the
   *  `dropped` derived from them count **this run's** charge points, or are a
   *  daemon-wide gauge with a preflight baseline subtracted from it. See
   *  {@link attributeConnectivity}: under `--allow-existing` the baseline is
   *  not guaranteed constant, and a bystander's churn moves these numbers in
   *  either direction. */
  readonly connectivityAttributable: boolean;
  /** Charge points connected in the **final** scrape — the fleet that actually
   *  generated the histogram this row reports. Reporting the settle-time count
   *  attributed a window's latency to a fleet larger than the one producing
   *  it whenever a charge point dropped during warmup or the window, and a
   *  warmup disconnect is invisible otherwise: its reconnect attempts land
   *  before the `before` scrape, so even the `reconnects` column stays 0. */
  readonly connectedAtEnd: number;
  readonly notSettled: number;
  readonly aggregate: ReturnType<typeof mergeHistogramDeltas>;
  readonly heartbeat: ReturnType<typeof mergeHistogramDeltas> | null;
  /** Watchdog-abandoned CALLs, or `null` on a transport with no watchdog —
   *  where the honest answer is "not measured", not "zero". */
  readonly timeouts: number | null;
  readonly evictions: number;
  readonly errors: number;
  readonly reconnects: number;
  /** Reconnects observed since the event socket carrying accepted-boot events
   *  was lost, or `null` while it is still up.
   *
   *  Since the **loss**, not since this window opened. A charge point that
   *  reconnects during creation, settling or the warmup has already done so by
   *  the time the `before` scrape is taken, so a window delta reads zero for
   *  exactly the charge points whose heartbeat cadence has silently reverted
   *  to the CSMS's. An upper bound — see `reconnectsAtOverrideLoss` in
   *  `fleet-bench.ts` — because over-warning is the safe direction here.
   *
   *  **A diagnostic, not the basis of `hb.load`.** It used to be the test for
   *  drift; it is not sound as one, because an initial boot carries a
   *  `BootNotification.conf` interval without necessarily incrementing
   *  `ocppcp_ws_reconnects_total`. See {@link heartbeatLoadIsConfigured}, which
   *  reads {@link StepResult.heartbeatOverrideLost} instead. What this number
   *  still says is *how many* reconnects are known to have happened with
   *  nothing left to re-arm them. */
  readonly reconnectsSinceOverrideLoss: number | null;
  /** Whether the event socket that triggers heartbeat reapplication was lost
   *  at or before this row. Per row, evaluated when the row is assembled: rows
   *  before the loss are unaffected and must not be retro-marked, and the row
   *  the loss happened *during* counts as affected because nothing says where
   *  in the window it fell. */
  readonly heartbeatOverrideLost: boolean;
  /** Initial `start_heartbeat` calls that have failed, **cumulatively across
   *  every step so far**, not just this one.
   *
   *  Cumulative because the condition is standing, not an event: a charge point
   *  whose arm failed in step 3 is still on the CSMS's cadence in steps 4, 5
   *  and 6, and a per-step delta would read 0 there and call the load
   *  configured. */
  readonly heartbeatArmFailures: number;
  /** `start_heartbeat` reapplications that have failed, **cumulatively across
   *  every step so far**, for the same reason as
   *  {@link StepResult.heartbeatArmFailures}: a reapplication that failed
   *  leaves that charge point on the CSMS's `BootNotification` interval until
   *  some later boot happens to re-arm it, which nothing guarantees. */
  readonly heartbeatOverrideFailures: number;
  readonly unconfirmedStarts: number;
  /** Transactions whose confirmation alone outlasted the configured hold, so
   *  they were already on longer than asked for by the time they could be
   *  stopped. A non-zero value means this row's duty cycle is not the
   *  configured one. */
  readonly lateHolds: number;
  /** Charge points withdrawn from the transaction cycle because the CSMS never
   *  assigned a transaction id inside the bound. The fleet's offered load
   *  falls by this much from then on, and each of them keeps its transaction
   *  open until teardown — stopping it would send a placeholder id and destroy
   *  the handle that closes the CSMS session. See
   *  {@link dispositionAfterStart}. */
  readonly retired: number;
}

/** Calls that *answered* later than the last finite bucket edge (30s) — the
 *  `+Inf` bucket's count minus the last finite bucket's cumulative count.
 *
 *  This is emphatically **not** the timeout count. A duration is only observed
 *  when an answer arrives, so a CALL the CSMS never answers contributes
 *  nothing here at all; that is what `ocppcp_ocpp_call_timeouts_total` is for.
 *  A non-zero number in this column means the CSMS answered after the charge
 *  point had already given up on the call. */
export function answeredAfterWatchdog(r: StepResult): number {
  const lastFiniteCount = r.aggregate.buckets.at(-1)?.count ?? 0;
  return Math.max(0, r.aggregate.count - lastFiniteCount);
}

/**
 * Whether this row's heartbeat load is the one `--heartbeat-interval` asked
 * for.
 *
 * `set` is a **claim**: *every charge point in this row heartbeated at
 * `--heartbeat-interval` for the whole window*. It is therefore derived from
 * what has to be true for that claim to hold, not from the ways the run
 * happens to notice it failing — the earlier version enumerated detections and
 * over-claimed wherever a real failure produced no detection:
 *
 *  1. **The arm succeeded.** Every charge point got its initial
 *     `start_heartbeat` (`heartbeatArmFailures`). A failure there was
 *     previously printed to stderr and nothing else; the charge point stayed on
 *     the CSMS's `BootNotification` interval for the rest of the run while the
 *     row said `set`.
 *  2. **Every reapplication succeeded.** `heartbeatOverrideFailures` — and
 *     cumulatively, because a failed reapplication is a standing condition and
 *     not a per-window event.
 *  3. **The reapplier still exists.** `heartbeatOverrideLost`. Once the event
 *     socket is gone, no accepted boot can be observed and no override can be
 *     put back, so nothing downstream can be established for any later row.
 *
 * Point 3 replaces the previous test, which asked instead whether the fleet had
 * reconnected since the loss (`reconnectsSinceOverrideLoss`). That was unsound
 * in two independent ways, and the reasoning behind it — the reconnect counter
 * as a stand-in for "a charge point booted again" — is simply wrong:
 *
 *  - **trigger.** A charge point's *initial* boot need not increment
 *    `ocppcp_ws_reconnects_total` at all, yet it carries a
 *    `BootNotification.conf` interval exactly like a reconnect's. A fleet grown
 *    after the loss therefore drifted with the counter reading 0.
 *  - **ordering / destruction.** The socket can die between the boot being
 *    observed and its reapplication RPC being issued, so even a sound boot
 *    signal would leave an in-flight window in which a charge point is owed a
 *    reapplication that nothing will ever issue.
 *
 * No cheap signal closes both, so the rule is the blunt one: whatever cannot be
 * established reads `drift`. This over-warns — a socket lost in the last second
 * of a run where nothing booted afterwards still marks the row — and that is
 * the intended direction. `reconnectsSinceOverrideLoss` survives as a
 * diagnostic beside the marker — an upper bound on the reconnects since the
 * loss, which is a useful "how bad" next to the marker's "whether" — not as the
 * basis of the claim.
 */
export function heartbeatLoadIsConfigured(r: StepResult): boolean {
  if (r.heartbeatArmFailures > 0) return false;
  if (r.heartbeatOverrideFailures > 0) return false;
  if (r.heartbeatOverrideLost) return false;
  return true;
}

/** Charge points that were connected when the step settled but not when it
 *  ended: lost during the warmup or the measurement window. Reported next to
 *  the end-of-window `connected` so both ends of the step are explicit rather
 *  than one standing in for the other. */
export function droppedDuringWindow(r: StepResult): number {
  return Math.max(0, r.connectedAtSettle - r.connectedAtEnd);
}

export function row(r: StepResult): string[] {
  const p50 = formatSeconds(histogramQuantile(r.aggregate, 0.5));
  const p95 = formatSeconds(histogramQuantile(r.aggregate, 0.95));
  const hbP50 = r.heartbeat
    ? formatSeconds(histogramQuantile(r.heartbeat, 0.5))
    : "-";
  const hbP95 = r.heartbeat
    ? formatSeconds(histogramQuantile(r.heartbeat, 0.95))
    : "-";
  return [
    String(r.fleet),
    String(r.requested - r.fleet),
    String(r.connectedAtEnd),
    String(droppedDuringWindow(r)),
    String(r.notSettled),
    r.connectivityAttributable ? "own" : "est",
    String(r.aggregate.count),
    p50,
    p95,
    hbP50,
    hbP95,
    heartbeatLoadIsConfigured(r) ? "set" : "drift",
    r.timeouts === null ? "n/a" : String(r.timeouts),
    String(answeredAfterWatchdog(r)),
    String(r.errors),
    String(r.reconnects),
    String(r.unconfirmedStarts),
    String(r.lateHolds),
    String(r.retired),
  ];
}

/** Header row for {@link row}. Kept beside it so a column added to one is
 *  a compile error in the other rather than a silently shifted table. */
export const STEP_COLUMNS = [
  "N",
  "uncreated",
  "connected",
  "dropped",
  "unsettled",
  // Whether the three columns to the left count this run's own charge points
  // ("own") or are a daemon-wide gauge minus a preflight baseline ("est").
  "conn.src",
  "calls",
  "p50",
  "p95",
  "hb p50",
  "hb p95",
  // Whether the heartbeat cadence this row measured is the one
  // `--heartbeat-interval` asked for ("set"), or at least one charge point
  // reverted to the CSMS's `BootNotification` interval ("drift").
  "hb.load",
  "timeouts",
  "late>30s",
  "errors",
  "reconnects",
  "unconf.tx",
  "late hold",
  "retired",
] as const;
