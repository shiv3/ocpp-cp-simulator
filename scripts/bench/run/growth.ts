import { CP_CREATE_MANY_MAX } from "../../../packages/contracts/src/limits.ts";
import {
  benchCpId,
  benchIdPattern,
  cleanupIdsAfterBatch,
  createFailureHint,
  fleetGauge,
  sleep,
  unpredictedCreatedIds,
  type BenchOptions,
  type FleetGauge,
  type Sample,
} from "../lib.ts";
import type { SocketPool } from "./pool.ts";
import { fetchMetrics } from "./preflight.ts";

/** Where the next generated charge point id starts.
 *
 *  Tracked separately from the live fleet size on purpose: `cp.create_many`
 *  succeeds partially, so "how many charge points exist" and "which ids have
 *  been handed out" diverge the moment one creation fails. Indexing the id
 *  pattern off the live count made the next step restart inside the previous
 *  step's id range, where every id already existed — so the failure cascaded
 *  and every later step's nominal `N` sat below target. */
export interface IdCursor {
  nextIndex: number;
}

/** Create `count` more CPs, chunked at `CP_CREATE_MANY_MAX` per call. Returns
 *  every id `cp.create_many` reported created; failures are logged and
 *  excluded rather than retried, matching `cp.create_many`'s own
 *  partial-success contract.
 *
 *  Every id a chunk *offers* enters `cleanupIds` before the RPC is awaited,
 *  and the ids the ack **names as failures leave it again**. See
 *  {@link cleanupIdsAfterBatch} for why those two rules are not in tension:
 *  the first covers the indeterminate case (an RPC deadline does not cancel
 *  the server-side work, so the daemon may hold charge points whose ids never
 *  reached this process), while the second covers the determinate one — a
 *  reported failure is positive evidence the charge point is not ours, and
 *  under `--allow-existing` an id collision with someone else's charge point
 *  is reported exactly that way. Deleting on that evidence destroyed fleets
 *  this run never created. */
export async function growFleet(
  pool: SocketPool,
  opts: BenchOptions,
  runId: string,
  cursor: IdCursor,
  count: number,
  cleanupIds: Set<string>,
  abort: { requested: boolean },
): Promise<string[]> {
  const created: string[] = [];
  let remaining = count;
  while (remaining > 0) {
    // Checked between batches, so an interrupt that lands mid-step stops
    // offering new ids rather than racing the cleanup snapshot.
    if (abort.requested) break;
    const chunk = Math.min(remaining, CP_CREATE_MANY_MAX);
    // Spend the ids *before* awaiting. Whether the call succeeds, partly
    // succeeds or rejects outright, this index range has been offered to the
    // daemon and must never be offered again.
    const index = cursor.nextIndex;
    cursor.nextIndex += chunk;
    const offered: string[] = [];
    for (let i = 0; i < chunk; i++) offered.push(benchCpId(runId, index + i));
    // Provisional, and deliberately added before the await: if this call
    // throws, the ids stay listed, because an RPC deadline does not tell the
    // daemon to stop and it may hold every one of them.
    for (const id of offered) cleanupIds.add(id);
    const result = await pool.rpc<{
      created: string[];
      failed: { cpId: string; reason: string }[];
    }>("cp.create_many", {
      wsUrl: opts.csmsUrl,
      // Passed explicitly: `cp.create_many` defaults to OCPP-1.6J, so against
      // a 2.x-only CSMS every handshake was rejected and the run reported an
      // unsettled fleet with no latency data and no reason why.
      ocppVersion: opts.ocppVersion,
      connectors: 1,
      vendor: "ocpp-cp-simulator",
      model: "fleet-bench",
      autoConnect: true,
      // Every reconnect re-boots, as before OCPP-J 1.6 section 5.4 became the
      // default: the sweeps and the heartbeat-override accounting measure that
      // load, and rows stay comparable with earlier runs.
      bootOnReconnect: "always",
      count: chunk,
      idPattern: benchIdPattern(runId),
      startIndex: index,
    });
    // Determinate. Re-derive this batch's cleanup membership from the ack:
    // failures drop out, unpredicted creations come in.
    for (const id of offered) cleanupIds.delete(id);
    for (const id of cleanupIdsAfterBatch(offered, result)) cleanupIds.add(id);

    // The daemon expands `idPattern` itself, so this is the check that keeps
    // the local copy honest: an id it created that this process did not
    // predict is an id cleanup would miss.
    const unpredicted = unpredictedCreatedIds(offered, result.created);
    if (unpredicted.length > 0) {
      process.stderr.write(
        `[bench] WARNING: cp.create_many returned ${unpredicted.length} id(s) this ` +
          `script did not predict (e.g. ${unpredicted[0]}). benchCpId() has drifted ` +
          `from expandIdPattern() in packages/contracts/src/methods.ts.\n`,
      );
    }
    created.push(...result.created);
    for (const f of result.failed) {
      process.stderr.write(
        `[bench] create failed for ${f.cpId} (not deleted at teardown: this run ` +
          `did not create it): ${f.reason}${createFailureHint(f.reason)}\n`,
      );
    }
    remaining -= chunk;
  }
  return created;
}

/** Poll the `ocppcp_charge_points` gauge until at least `targetConnected`
 *  charge points report a state other than "Unavailable" (the value
 *  `ChargePoint.status` takes on disconnect / before boot), or the timeout
 *  elapses.
 *
 *  The gauge rather than `cp.list`: `cp.list`'s *result* schema is
 *  `PER_STATION` (`packages/contracts/src/methods.ts`), so past 10,000 charge points the
 *  response fails validation and the RPC answers `internal` — which made the
 *  advertised 2000-CP sweep abort at the step that crossed the cap. The gauge
 *  is one bounded number whatever the fleet size. */
export async function waitForSettle(
  opts: BenchOptions,
  targetConnected: number,
  timeoutSec: number,
): Promise<{ gauge: FleetGauge; notSettled: number; reconnects: number }> {
  const deadline = Date.now() + timeoutSec * 1000;
  for (;;) {
    const samples = await fetchMetrics(opts.daemonUrl, opts.daemonBasicAuth);
    const gauge = fleetGauge(samples);
    if (gauge.connected >= targetConnected || Date.now() >= deadline) {
      return {
        gauge,
        // The whole gauge, not just this number: the caller has to decide
        // whether the reading is this run's fleet or a daemon-wide count with
        // a baseline subtracted, and `total` is what says so.
        notSettled: Math.max(0, targetConnected - gauge.connected),
        // Read off a scrape this poll was making anyway. It tightens the
        // "reconnects since the event socket was lost" bound by one stage —
        // without it the last known value before a loss during settle or
        // warmup is the *previous* step's final scrape.
        reconnects: reconnectsTotal(samples),
      };
    }
    await sleep(500);
  }
}

/** `ocppcp_ws_reconnects_total`, or 0 when the daemon does not expose it. */
export function reconnectsTotal(samples: readonly Sample[]): number {
  return (
    samples.find((s) => s.name === "ocppcp_ws_reconnects_total")?.value ?? 0
  );
}
