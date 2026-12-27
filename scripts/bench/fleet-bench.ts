#!/usr/bin/env bun
// Fleet scale benchmark (issue #302). Stands up N charge points against a
// CSMS via `cp.create_many`, drives heartbeats (and, optionally, a
// start/stop transaction cycle) at a configurable rate, and reads the
// daemon's `/metrics` endpoint before and after each step to report where
// per-CP overhead starts distorting OCPP CALL round-trip latency.
//
// See scripts/bench/README.md for usage and docs/entities/daemon.md#limits--roadmap
// for how a run's output is meant to be recorded.
import {
  BENCH_OCPP_VERSIONS,
  BenchAbortError,
  BenchValidationError,
  CALL_WATCHDOG_SEC,
  answeredAfterWatchdog,
  attributeConnectivity,
  BENCH_ID_ROOT,
  benchIdPattern,
  cyclePeriodSec,
  daemonIsLocal,
  diffHistogram,
  droppedDuringWindow,
  fleetGauge,
  formatTable,
  HeartbeatOverride,
  heartbeatLoadIsConfigured,
  histogramQuantile,
  maxSustainableFleet,
  mergeHistogramDeltas,
  newRunId,
  parseArgv,
  recommendedWarmupSec,
  reconcileMissingIds,
  redactOptions,
  redactUrlsInText,
  redactUrlUserinfo,
  requiredRpcPerSec,
  row,
  sleep,
  socketPoolSize,
  STEP_COLUMNS,
  sustainableRpcPerSec,
  undeletedIdsReport,
  unresolvedIdsReport,
  validateOptions,
  type BenchOptions,
  type StepResult,
} from "./lib.ts";
import { OCPP_1_6 } from "../../packages/core/src/cp/domain/types/OcppVersion.ts";
import {
  CALL_DURATION_METRIC,
  CALL_TIMEOUTS_METRIC,
  PENDING_EVICTIONS_METRIC,
  RPC_TIMEOUT_MS,
  TEST_TIMINGS,
  TEST_TIMINGS_ERROR,
} from "./run/context.ts";
import {
  type IdCursor,
  growFleet,
  reconnectsTotal,
  waitForSettle,
} from "./run/growth.ts";
import { armLoad } from "./run/load.ts";
import { FleetWatcher, SocketPool } from "./run/pool.ts";
import { fetchMetrics, machineInfo, preflight } from "./run/preflight.ts";
import {
  RECONCILE_DELAY_MS,
  closeOpenTransactions,
  deleteFleet,
} from "./run/teardown.ts";

async function main(): Promise<void> {
  let opts: BenchOptions;
  try {
    if (TEST_TIMINGS_ERROR !== null) throw TEST_TIMINGS_ERROR;
    opts = validateOptions(parseArgv(process.argv.slice(2)));
  } catch (err) {
    if (err instanceof BenchValidationError) {
      process.stderr.write(`Error: ${err.message}\n\n`);
      printUsage();
      process.exitCode = 1;
      return;
    }
    throw err;
  }

  // Fixed once per process, before anything is created. Every charge point
  // this run makes is named under it, so a pre-existing charge point cannot
  // collide with an id this run offers — which is what makes "the benchmark
  // deleted something it did not create" unrepresentable rather than merely
  // guarded against.
  const runId = newRunId(Date.now());
  if (TEST_TIMINGS.overridden.length > 0) {
    // Said up front: these shorten deadlines the daemon's own timers define,
    // so a run under them is a test, not a measurement.
    process.stderr.write(
      `[bench] TEST-ONLY timing overrides in effect, results are not a ` +
        `measurement: ${TEST_TIMINGS.overridden.join(", ")}\n`,
    );
  }
  process.stderr.write(
    `[bench] preflight: health + /metrics on ${redactUrlUserinfo(opts.daemonUrl)}\n`,
  );
  process.stderr.write(
    `[bench] run id ${runId}: charge points are created as ${benchIdPattern(runId)}\n`,
  );
  const { daemonVersion, baseline, reconnectsAtStart } = await preflight(
    opts,
    runId,
  );

  process.stderr.write(machineInfo(opts.daemonUrl, daemonVersion) + "\n");
  process.stderr.write(
    `[bench] mode: ${opts.txIntervalSec > 0 ? `active (tx every ~${opts.txIntervalSec}s)` : "idle (heartbeat only)"}, heartbeat every ${opts.heartbeatIntervalSec}s\n`,
  );
  process.stderr.write(
    `[bench] OCPP version: ${opts.ocppVersion}, warmup ${opts.warmupSec}s per step\n`,
  );
  if (opts.ocppVersion !== OCPP_1_6) {
    process.stderr.write(
      `[bench] NOTE: the 30s per-CALL watchdog is implemented only in the ` +
        `OCPP-1.6J message handler, so on ${opts.ocppVersion} an abandoned CALL is ` +
        `never counted at all and the "timeouts" column reads n/a rather than 0. ` +
        `Use "late>30s", errors and reconnects as the knee signals there.\n`,
    );
  }
  if (opts.txIntervalSec > 0) {
    const maxN = opts.counts.at(-1)!;
    process.stderr.write(
      `[bench] transaction load at N=${maxN}: ` +
        `${requiredRpcPerSec(maxN, opts.txIntervalSec).toFixed(0)} RPC/s of a ` +
        `${sustainableRpcPerSec(socketPoolSize(maxN, opts.txIntervalSec)).toFixed(0)} RPC/s ` +
        `pool budget (2 calls per CP per ${cyclePeriodSec(opts.txIntervalSec)}s cycle)\n`,
    );
  }
  const recommendedWarmup = recommendedWarmupSec(opts.txIntervalSec);
  if (opts.warmupSec < recommendedWarmup) {
    process.stderr.write(
      `[bench] NOTE: --warmup ${opts.warmupSec}s is under the ${recommendedWarmup}s this run needs ` +
        `(${opts.txIntervalSec}s stagger ramp + the ${CALL_WATCHDOG_SEC}s CALL watchdog), so a step's ` +
        `"timeouts" delta can still contain calls issued before that step reached N.\n`,
    );
  }

  const maxN = opts.counts.at(-1)!;
  // Sized by the transaction rate as well as the fleet: 200 charge points fit
  // on one socket, but at `--tx-interval 2` they demand 200 RPC/s and one
  // socket allows 64, so a fleet-only pool applied a third of the configured
  // load and reported the latency of that smaller load. `validateOptions` has
  // already refused anything the full pool cannot sustain.
  const socketCount = socketPoolSize(maxN, opts.txIntervalSec);
  process.stderr.write(
    `[bench] opening ${socketCount} control-plane socket(s)\n`,
  );
  const pool = await SocketPool.connect(
    opts.daemonUrl,
    socketCount,
    opts.daemonBasicAuth,
  );

  // Opened inside the cleanup scope below, never before it. The pooled sockets
  // set `reconnection: true`, so anything that throws between their connect and
  // the `try`'s `finally` leaves them open and retrying: the top-level catch
  // prints the error and the process never exits. Every await from here on is
  // therefore covered by `cleanup()`.
  let watcher: FleetWatcher | null = null;

  const allCpIds: string[] = [];
  // A superset of `allCpIds`: every id offered to `cp.create_many`, including
  // those of a batch whose RPC never answered. Cleanup sweeps this, so an
  // indeterminate create cannot leave charge points behind for the next run's
  // preflight to trip over.
  const cleanupIds = new Set<string>();
  // Keeps every charge point this run created heartbeating at
  // `--heartbeat-interval` for the whole run, not just until its first
  // reconnect. Membership is `cleanupIds` itself rather than a second set, so
  // it is exactly "what this run created" — under `--allow-existing` a
  // stranger's charge point must not have its heartbeat rewritten by the
  // benchmark. See `HeartbeatOverride` for the two races it has to get right.
  const heartbeatOverride = new HeartbeatOverride({
    owns: (cpId) => cleanupIds.has(cpId),
    apply: async (cpId) => {
      await pool.rpc(
        "start_heartbeat",
        { interval: opts.heartbeatIntervalSec },
        cpId,
      );
    },
  });
  /** The `--counts` entry the sweep is on, so a loss can be attributed to a
   *  step rather than to the run as a whole. */
  let currentN: number | null = null;
  /** The step during which the event socket dropped, or `null` if it never
   *  did. On the idle axis the run continues past that point without
   *  reapplying `--heartbeat-interval`, so every later row that also saw a
   *  reconnect carries a heartbeat load that is not the configured one. */
  let overrideLostAtN: number | null = null;
  /** `ocppcp_ws_reconnects_total` as of the most recent scrape this process
   *  has made. Updated at every settle poll and both measurement scrapes.
   *
   *  Seeded from the **preflight** scrape rather than from 0, because the
   *  counter is cumulative since daemon start. From 0, an event-socket loss
   *  before the first settle poll would make the next row's "reconnects since
   *  the loss" the daemon's whole lifetime total, and `hb.load` would read
   *  `drift` on every row of every run against a daemon that had been up for a
   *  while — over-warning so badly the column would stop meaning anything.
   *  Seeded here, the worst case is "since preflight", which is this run's own
   *  lifetime. */
  let lastReconnectsSeen = reconnectsAtStart;
  /** {@link lastReconnectsSeen} at the instant the event socket was lost, or
   *  `null` while it is still up.
   *
   *  A **lower bound** on the true cumulative count at that instant — a
   *  reconnect between the last scrape and the loss is not in it — which makes
   *  every `reconnectsAfter - reconnectsAtOverrideLoss` an **upper** bound on
   *  reconnects since the loss. That is the conservative direction: it can
   *  over-warn, never under-warn, and under-warning is the defect being
   *  fixed. */
  let reconnectsAtOverrideLoss: number | null = null;
  const results: StepResult[] = [];
  // One stop handle per step's `armLoad` call — steps only ever *add* CPs, so
  // each step arms just the CPs it created and earlier steps' handles keep
  // running rather than being torn down and re-armed every step (which would
  // clear in-flight transaction timers and re-issue start_transaction on
  // connectors already mid-session).
  const stopLoads: Array<() => void> = [];
  const loads: Array<{
    unconfirmedStarts: () => number;
    lateHolds: () => number;
    retired: () => number;
    armFailures: () => number;
    openTransactions: () => string[];
    stopsAwaitingWire: () => string[];
    stopsAcked: () => number;
    cycleBoundMs: () => number;
    settle: (budgetMs: number) => Promise<void>;
  }> = [];

  // Runs once: the `finally` below and the SIGINT handler can both reach it,
  // and a second concurrent delete sweep would double the teardown budget for
  // charge points the first sweep is already deleting.
  // Set by the SIGINT handler, read by the sweep between steps and by
  // `growFleet` between batches. Creation must *stop* before cleanup reads the
  // id list, or the list is read too early — see below.
  const abort = { requested: false };
  // The abort *signal*, as opposed to the flag. The flag alone was only read
  // between steps and between create batches, so an interrupt during a
  // measurement or settle wait — up to an hour at the permitted maximum — held
  // every deletion until that wait finished on its own, and the only escape
  // was a second Ctrl-C, which explicitly leaks the fleet. Racing the long
  // waits against this lets the sweep unwind at once: the same shape
  // `untilLost` already uses for a dropped event socket.
  let signalAbort: () => void = () => {};
  const abortSignal = new Promise<never>((_resolve, reject) => {
    signalAbort = () =>
      reject(
        new BenchAbortError(
          "interrupted: stopping the sweep so the fleet can be deleted",
        ),
      );
  });
  // Nothing may be racing it at the instant it rejects, and an unobserved
  // rejection would be an unhandled-rejection crash carrying the wrong story.
  abortSignal.catch(() => undefined);
  /** Resolves when the sweep loop has unwound. Assigned as soon as the loop
   *  starts so the signal handler can await it. */
  let sweepSettled: Promise<unknown> = Promise.resolve();
  /** The `growFleet` call currently running, if any.
   *
   *  `untilLost` is a `Promise.race`, and a race rejecting on abort does not
   *  cancel or await its loser. So the sweep could look finished while the
   *  server was still working through the rest of a sequential batch —
   *  cleanup would then delete provisional ids whose charge points were
   *  registered *afterwards*, and those leaked. Teardown awaits this, bounded
   *  by the deadline the creation RPC itself carries. */
  let creationInFlight: Promise<unknown> | null = null;

  let cleanupStarted: Promise<void> | null = null;
  const cleanup = async (): Promise<void> => {
    cleanupStarted ??= (async () => {
      // Stop creating, then wait for creation to have stopped, and only then
      // snapshot the ids. A SIGINT landing while `growFleet` awaited one batch
      // of a multi-batch step used to snapshot `cleanupIds` immediately: the
      // outstanding batch then finished and later batches were offered and
      // created *after* the snapshot, so the handler exited having deleted
      // only the earlier ids and left BENCH-* charge points registered.
      abort.requested = true;
      signalAbort();
      for (const stop of stopLoads) stop();
      await sweepSettled.catch(() => undefined);
      // The sweep's promise settling is not the same as creation having
      // stopped: `untilLost` is a race, and an abort rejects it while the
      // `cp.create_many` it lost to keeps running. Deleting now would delete
      // provisional ids whose charge points are registered a moment later.
      // Bounded by the deadline the creation RPC itself carries, not by a
      // smaller number chosen here.
      if (creationInFlight) {
        await Promise.race([
          creationInFlight.catch(() => undefined),
          sleep(RPC_TIMEOUT_MS),
        ]);
      }
      // Let cycles already in flight finish first, so a start still on its way
      // to the CSMS is not overtaken by the stop meant to close it.
      // Each handle is given *its own* bound, not a number chosen here. A
      // cycle may legitimately wait the authorization timeout and, on 1.6, the
      // assigned-id timeout on top; waiting five seconds meant teardown
      // stopped transactions that did not exist yet, and their later
      // confirmation left the CSMS holding sessions the deletion could not
      // close.
      await Promise.all(loads.map((l) => l.settle(l.cycleBoundMs())));
      // Then close what is open. `stop()` cancelled the timers that would have
      // sent these, and a deleted charge point can no longer end its session,
      // so without this the CSMS is left holding them.
      // Unconditionally: every charge point that may have an open
      // transaction, whether or not its stop was acked. There is no way to
      // attribute a wire frame to a charge point — the message counter has no
      // `cpId` label by design — so teardown does not try to reason about
      // which ones still need it. It re-stops them all, which costs at most
      // one fleet's worth of RPCs and does not depend on attribution. It
      // counts the acks and verifies nothing per charge point: an ack means
      // queued, not sent, and `closeOpenTransactions` says so on stderr.
      //
      // Settling *before* this, and for each cycle's own bound, is pinned by
      // `fleetBench.slowpath.test-bun.ts` (#330): closing first, or settling
      // for less than the assigned-id stage, sends a placeholder stop the
      // CSMS cannot match. The RPC stage of that bound is pinned there too,
      // through a relay that holds the cycle's `stop_transaction` (#523):
      // without it, the charge point is deleted before that stop reaches the
      // daemon. The CSMS sees no difference — the re-stop below closes the
      // session either way — so that test asserts the order of the RPCs.
      const needClosing = loads.flatMap((l) => [
        ...l.openTransactions(),
        ...l.stopsAwaitingWire(),
      ]);
      await closeOpenTransactions(pool, [...new Set(needClosing)]);
      // Stop reapplying the heartbeat override before anything is deleted: an
      // RPC issued now would race `cp.delete` for a charge point that is about
      // to be gone, and the load it protects has already ended. Then let the
      // ones already travelling land, so a delete does not overtake one and
      // record a failure in the run's own `heartbeatOverride` count that says
      // the load drifted when it did not. Unbounded here on purpose: `close()`
      // has already cleared the owed reapplications, so what is left is at most
      // one round of `pool.rpc` calls, each of which carries the whole-call
      // deadline — the bound the operation was given, which is the only bound
      // teardown in this file is allowed to wait for.
      heartbeatOverride.close();
      await heartbeatOverride.idle();
      watcher?.close();
      const sweep = await deleteFleet(pool, runId, [...cleanupIds]);
      const notFound = sweep.notFound;
      /** Ids no sweep — the first one or any reconciliation pass — could
       *  account for. Accumulated across passes because a pass drops whatever
       *  it could not delete out of `pending`, so an id that answered
       *  `not_found` in the first sweep and `internal` in a later pass would
       *  otherwise vanish between the two: the same defect one level down. */
      const undeleted = new Set<string>(sweep.undeleted);
      let deleteTimedOut = sweep.daemonUnresponsive;
      // A `cp.create_many` whose *client* deadline expired does not stop the
      // daemon's sequential handler, which keeps creating charge points. The
      // sweep above then answered `not_found` for ids the handler registered
      // moments later, and those survived — so the next run's preflight would
      // refuse this daemon. The client promise settling is not the operation
      // completing, so reconcile afterwards instead of trusting it.
      //
      // Bounded by a pass count rather than settled by one retry: a second
      // `not_found` is not evidence the id is gone, only that the handler had
      // not reached it yet, and against a slow `--state-db` or a loaded daemon
      // that is exactly what one retry sees. Treating it as final was a
      // fail-open — the ids stayed in a local variable nothing read, the daemon
      // registered them after the pool closed, and the run said nothing.
      if (notFound.length > 0) {
        const outcome = await reconcileMissingIds(notFound, {
          delay: () => sleep(RECONCILE_DELAY_MS),
          deleteMissing: async (ids) => {
            const pass = await deleteFleet(pool, runId, ids);
            for (const id of pass.undeleted) undeleted.add(id);
            deleteTimedOut = deleteTimedOut || pass.daemonUnresponsive;
            return pass.notFound;
          },
          connected: () => pool.anyConnected(),
        });
        if (outcome.resolved > 0) {
          process.stderr.write(
            `[bench] reconciliation deleted ${outcome.resolved} charge point(s) ` +
              `the daemon created after its create RPC had already timed out ` +
              `(${outcome.passes} pass(es)).\n`,
          );
        }
        // Named, every one of them, and the exit code says so too. A charge
        // point the daemon registers after this gives up survives the run, and
        // the next run's preflight refuses that daemon — a WARNING lost in a
        // sweep's worth of stderr is not a report.
        //
        // Ids that turned out to be undeleted are dropped from this report:
        // `undeleted` is the stronger, unambiguous claim about the same id and
        // it is reported below, so naming it twice under two different reasons
        // would misrepresent one charge point as two problems.
        const unresolved = unresolvedIdsReport(
          {
            ...outcome,
            unresolved: outcome.unresolved.filter((id) => !undeleted.has(id)),
          },
          runId,
        );
        if (unresolved !== null) {
          process.exitCode = 1;
          process.stderr.write(unresolved);
        }
      }
      // The same instrument as the reconciliation report above, for the case
      // it never covered: a `cp.delete` that failed with anything other than
      // `not_found`, or that never ran because the daemon stopped answering.
      // Those ids used to reach a WARNING and nothing else, so a run that
      // leaked its entire fleet still exited 0.
      //
      // Verified by reading, not by test: `cleanup` is a closure inside
      // `main()`, which nothing exports, so nothing in `lib/*.bun.test.ts` can
      // drive this wiring. `undeletedIdsReport` is unit
      // tested; `deleteFleet`'s subtraction and this call site's pairing with
      // `process.exitCode = 1` are not — every smoke test runs against a
      // daemon that answers every delete, so `undeleted` is empty in all of
      // them and a mutation emptying it changes nothing observable. Confirmed
      // vacuous rather than assumed: the mutation was run.
      const undeletedReport = undeletedIdsReport(
        [...undeleted],
        runId,
        deleteTimedOut || !pool.anyConnected(),
      );
      if (undeletedReport !== null) {
        process.exitCode = 1;
        process.stderr.write(undeletedReport);
      }
      await pool.closeAll();
    })();
    return cleanupStarted;
  };
  let interrupted = false;
  process.on("SIGINT", () => {
    if (interrupted) {
      // A second Ctrl-C means the operator is no longer willing to wait for a
      // graceful teardown. Say what that costs rather than appearing to hang.
      process.stderr.write(
        `[bench] second interrupt: exiting now. Charge points named ` +
          `${BENCH_ID_ROOT}-${runId}-* may remain on the daemon.\n`,
      );
      process.exit(130);
    }
    interrupted = true;
    process.stderr.write(
      `[bench] interrupted: stopping creation and cleaning up. Ctrl-C again to ` +
        `exit immediately (which may leave charge points behind).\n`,
    );
    void cleanup().finally(() => process.exit(130));
  });

  try {
    // The sweep runs as a promise so `cleanup()` can await its unwinding
    // before reading the id list.
    const sweep = (async (): Promise<void> => {
      // Before the first charge point exists, on purpose: the `events.subscribe`
      // ack carries a snapshot of the whole fleet through an `PER_STATION`
      // schema, so subscribing once the sweep is past 10,000 charge points would
      // fail. A failure here reaches the `finally` and closes the pool.
      //
      // On **both** axes, unlike before: the idle axis drives nothing but
      // heartbeats, so it is the axis where letting `BootNotification.conf`'s
      // interval quietly replace `--heartbeat-interval` after a reconnect
      // changes the *whole* offered load rather than part of it.
      const events = await FleetWatcher.open(
        opts.daemonUrl,
        opts.daemonBasicAuth,
        (cpId) => heartbeatOverride.noteBootAccepted(cpId),
        () => {
          if (overrideLostAtN !== null) return;
          overrideLostAtN = currentN;
          // Verified by reading, not by test. A mutation here that snapshots
          // the *current* counter instead of the last-seen one makes
          // `reconnectsSinceOverrideLoss` permanently 0 and `hb.load`
          // permanently `set` — the exact suppression the finding describes,
          // moved one line — and nothing in this repository catches it: the
          // lib tests cannot reach `fleet-bench.ts`, and no smoke test loses
          // the event socket during a measured step. Confirmed vacuous rather
          // than assumed: the mutation was run.
          reconnectsAtOverrideLoss = lastReconnectsSeen;
        },
      );
      watcher = events;
      // Every long wait is raced against the interrupt, and — on the active
      // axis only — against the event socket's loss, so a run that can no
      // longer confirm transaction starts stops and says why instead of
      // printing rows whose load is no longer the load they claim.
      //
      // **The idle axis deliberately does not abort on that loss.** Nothing
      // there waits on a confirmation; the only casualty is the heartbeat
      // reapplication, and that only matters for charge points that actually
      // reconnect afterwards — which this run measures, per row, in
      // `reconnects`. Aborting would throw away every valid row to protect the
      // rows the table already identifies. The loss is recorded instead, and
      // any later row with a non-zero `reconnects` is called out as carrying a
      // heartbeat load that is no longer the configured one. This also keeps
      // the idle axis behaving as it did before it grew an event socket at
      // all: a passive run's failure modes are unchanged.
      const untilLost = <T>(p: Promise<T>): Promise<T> =>
        Promise.race([
          opts.txIntervalSec > 0 ? events.lost(p) : p,
          abortSignal,
        ]);

      // One origin for every cohort's stagger, fixed before the first charge
      // point exists. See `firstCycleDelayMs`.
      const runEpochMs = Date.now();
      const cursor: IdCursor = { nextIndex: 1 };
      // Cumulative across steps, like the daemon's counters: each row reports
      // its own delta.
      let unconfirmedStartsBefore = 0;
      let lateHoldsBefore = 0;
      let retiredBefore = 0;
      let hbOverrideFailuresBefore = 0;
      let hbRpcsBefore = 0;
      let hbBootsBefore = 0;
      for (const n of opts.counts) {
        currentN = n;
        if (abort.requested) return;
        const toCreate = n - allCpIds.length;
        process.stderr.write(
          `[bench] N=${n}: creating ${toCreate} more CP(s)\n`,
        );
        // Held so teardown can await the loser of the race below. Cleared on
        // settle, whichever way it settles.
        const creating = growFleet(
          pool,
          opts,
          runId,
          cursor,
          toCreate,
          cleanupIds,
          abort,
        );
        creationInFlight = creating;
        void creating
          .catch(() => undefined)
          .finally(() => {
            if (creationInFlight === creating) creationInFlight = null;
          });
        const created = await untilLost(creating);
        allCpIds.push(...created);
        const notCreated = n - allCpIds.length;
        if (notCreated > 0) {
          process.stderr.write(
            `[bench] N=${n}: only ${allCpIds.length} charge point(s) exist; the row ` +
              `below is labelled with that, not with ${n}\n`,
          );
        }

        // Relative to the preflight baseline, so `--allow-existing` measures
        // this run's fleet settling rather than the daemon's whole population.
        // The target is the best available, not a sound one: see
        // `attributeConnectivity` for why the subtraction cannot be trusted
        // once anything else shares the daemon, and what is reported instead.
        const settle = await untilLost(
          waitForSettle(
            opts,
            baseline.connected + allCpIds.length,
            opts.settleTimeoutSec,
          ),
        );
        const settleAttribution = attributeConnectivity(
          baseline,
          settle.gauge,
          allCpIds.length,
        );
        const notSettled = settle.notSettled;
        lastReconnectsSeen = settle.reconnects;
        if (notSettled > 0) {
          process.stderr.write(
            `[bench] N=${n}: ${notSettled} CP(s) did not report connected within ` +
              `${opts.settleTimeoutSec}s` +
              (settleAttribution.attributable
                ? ""
                : ` (estimated: ${settleAttribution.caveat})`) +
              `\n`,
          );
        }
        if (!settleAttribution.attributable) {
          // Once per step, because it changes what four columns of that step's
          // row mean. Not fatal: the latency histogram is the measurement, and
          // it is unaffected — what is contaminated is the count of charge
          // points the row attributes it to.
          process.stderr.write(
            `[bench] N=${n}: WARNING: connected/dropped/unsettled for this row ` +
              `are ESTIMATES — ${settleAttribution.caveat}. The row is marked ` +
              `"est" in the conn.src column.\n`,
          );
        }

        // The cohort's first global fleet index: `created` was just appended, so
        // the cohort occupies the tail of `allCpIds`. Phases are assigned from
        // these stable indices and never revisited, so growing the fleet never
        // re-phases a charge point that is already cycling.
        const load = armLoad(
          pool,
          created,
          allCpIds.length - created.length,
          runEpochMs,
          runId,
          opts,
          events,
        );
        stopLoads.push(load.stop);
        loads.push(load);
        await untilLost(load.ready);

        // Warm up *before* the `before` scrape, not after it. Every counter
        // below is a delta between the two scrapes, and a watchdog timeout
        // increments 30s after the CALL it belongs to — so without holding this
        // N and its load steady for the stagger ramp plus one watchdog
        // interval, the delta would carry expirations for calls issued during
        // the previous step, this step's boot, or its ramp, and the first
        // non-zero timeout would be reported at a larger N than the one that
        // produced it.
        if (opts.warmupSec > 0) {
          process.stderr.write(
            `[bench] N=${n}: warming up for ${opts.warmupSec}s before the first scrape\n`,
          );
          await untilLost(sleep(opts.warmupSec * 1000));
        }

        process.stderr.write(
          `[bench] N=${n}: measuring for ${opts.durationSec}s\n`,
        );
        const before = await untilLost(
          fetchMetrics(opts.daemonUrl, opts.daemonBasicAuth),
        );
        await untilLost(sleep(opts.durationSec * 1000));
        const after = await untilLost(
          fetchMetrics(opts.daemonUrl, opts.daemonBasicAuth),
        );

        const deltas = diffHistogram(before, after, CALL_DURATION_METRIC);
        const aggregate = mergeHistogramDeltas(deltas);
        const hbDelta = deltas.get("Heartbeat");
        const heartbeat = hbDelta
          ? mergeHistogramDeltas(new Map([["Heartbeat", hbDelta]]))
          : null;

        const errorsAfter = after
          .filter((s) => s.name === "ocppcp_ocpp_call_errors_total")
          .reduce((sum, s) => sum + s.value, 0);
        const errorsBefore = before
          .filter((s) => s.name === "ocppcp_ocpp_call_errors_total")
          .reduce((sum, s) => sum + s.value, 0);
        const reconnectsAfter = reconnectsTotal(after);
        const reconnectsBefore = reconnectsTotal(before);
        // The `before` scrape too, not only `after`: a loss during the
        // measurement window itself should snapshot the window's opening
        // count rather than the previous step's closing one.
        lastReconnectsSeen = Math.max(lastReconnectsSeen, reconnectsBefore);
        const timeoutsAfter = after
          .filter((s) => s.name === CALL_TIMEOUTS_METRIC)
          .reduce((sum, s) => sum + s.value, 0);
        const timeoutsBefore = before
          .filter((s) => s.name === CALL_TIMEOUTS_METRIC)
          .reduce((sum, s) => sum + s.value, 0);
        const evictionsAfter =
          after.find((s) => s.name === PENDING_EVICTIONS_METRIC)?.value ?? 0;
        const evictionsBefore =
          before.find((s) => s.name === PENDING_EVICTIONS_METRIC)?.value ?? 0;
        const evictions = Math.max(0, evictionsAfter - evictionsBefore);
        // The one case where p50/p95 are silently incomplete: an evicted CALL
        // loses its duration sample, and 4096 concurrent pending CALLs is a
        // condition this sweep is built to reach.
        if (evictions > 0) {
          process.stderr.write(
            `[bench] N=${n}: WARNING: the daemon's correlation cache evicted ` +
              `${evictions} in-flight CALL(s) during this window, so the latency ` +
              `below is missing that many observations. Not timeouts — the calls ` +
              `may well have been answered.\n`,
          );
        }
        const unconfirmedStarts = loads.reduce(
          (sum, l) => sum + l.unconfirmedStarts(),
          0,
        );
        const lateHolds = loads.reduce((sum, l) => sum + l.lateHolds(), 0);
        const retired = loads.reduce((sum, l) => sum + l.retired(), 0);
        // Cumulative on purpose, unlike `retired` and the two above it, which
        // are differenced below. Those are per-window events; an arm failure is
        // a standing condition — the charge point stayed on the CSMS's cadence
        // and no later step re-arms it — so differencing would make it vanish
        // from every row after the one it happened in, which is exactly the
        // over-claim being fixed.
        const hbArmFailures = loads.reduce(
          (sum, l) => sum + l.armFailures(),
          0,
        );

        // Read from the *final* scrape, not from the settle poll: a charge point
        // that dropped during the warmup or the window would otherwise still be
        // counted, attributing this row's latency to a fleet larger than the one
        // that produced it. A warmup disconnect is the worst case — its
        // reconnect attempts land before the `before` scrape, so the
        // `reconnects` column stays 0 and nothing else in the row hints at it.
        const endAttribution = attributeConnectivity(
          baseline,
          fleetGauge(after),
          allCpIds.length,
        );
        const dropped = Math.max(
          0,
          settleAttribution.connected - endAttribution.connected,
        );
        if (dropped > 0) {
          process.stderr.write(
            `[bench] N=${n}: WARNING: ${dropped} charge point(s) that had settled ` +
              `were no longer connected at the end of the window; the row's ` +
              `latency comes from the ${endAttribution.connected} ` +
              `still connected, not from all ${settleAttribution.connected}.` +
              (endAttribution.attributable ? "" : " (estimated.)") +
              `\n`,
          );
        }

        // Reported per step because it is the one number that says whether the
        // heartbeat load this row describes is still the configured one. A
        // non-zero count here beside a non-zero `reconnects` is the expected
        // pairing — a reconnect boots again and `BootNotification.conf`
        // reinstalls the CSMS interval, which this puts back. Failures are
        // called out separately: those charge points may now be heartbeating at
        // the CSMS's interval, which is a load this row does not describe.
        // Cumulative, for the same reason as `hbArmFailures`: a reapplication
        // that failed leaves that charge point on the CSMS's interval until
        // some later boot happens to re-arm it, and nothing guarantees one. The
        // per-step delta this used to be read 0 — and so `set` — on every row
        // after the failure.
        const hbFailures = heartbeatOverride.failures();
        const hbFailuresThisStep = Math.max(
          0,
          hbFailures - hbOverrideFailuresBefore,
        );
        const hbRpcs = heartbeatOverride.rpcsIssued() - hbRpcsBefore;
        const hbBoots = heartbeatOverride.bootsObserved() - hbBootsBefore;
        if (hbRpcs > 0) {
          // Both numbers, not just the RPC count: their ratio is the run's own
          // statement of how much control-plane traffic the instrument spent
          // to keep the load honest. `boot_notification` fires once per boot,
          // so 1:1 is expected; fewer RPCs than boots means boots were merged
          // inside one coalescing window.
          process.stderr.write(
            `[bench] N=${n}: reapplied --heartbeat-interval ` +
              `${opts.heartbeatIntervalSec}s with ${hbRpcs} start_heartbeat RPC(s) ` +
              `for ${hbBoots} observed accepted-boot event(s)\n`,
          );
        }
        // **Since the socket was lost, not since this window opened.** The
        // window delta was the defect: a charge point that reconnects during
        // creation, settling or the warmup has already reconnected by the time
        // the `before` scrape is taken, so the delta is zero and the warning
        // was suppressed — while `BootNotification.conf` had in fact replaced
        // the configured interval and no watcher was left to put it back. The
        // row then measured a different load and said nothing.
        const reconnectsSinceOverrideLoss =
          reconnectsAtOverrideLoss === null
            ? null
            : Math.max(0, reconnectsAfter - reconnectsAtOverrideLoss);
        // Evaluated here, per row, rather than read from `overrideLostAtN` when
        // the `--out` file is written: a loss at N=500 must not retro-mark the
        // rows at N=100 and N=250, which were measured while the reapplier was
        // alive.
        //
        // A row counts as affected once the disconnect has been **observed**,
        // which is not the same as once it happened, and the gap is not small.
        // A server-side close is seen at once, but a network partition is only
        // detected by socket.io's ping timeout — `SOCKET_IO_PING_INTERVAL_MS +
        // SOCKET_IO_PING_TIMEOUT_MS` = 45s on this daemon. On a 60s window the
        // socket can therefore be dead for most of a step whose row still reads
        // `set`, with the *next* row reading `drift`. The visible symptom is an
        // `--out` file whose `eventSocketLostAtN` is `k` while row `k` has
        // `heartbeatOverrideLost: false`; that inconsistency is the honest
        // record of when the loss was learned, not a bug in this line. Nothing
        // here can close it — the run has no earlier evidence of the partition
        // than the transport does.
        //
        // Verified by reading, not by test. Hardcoding this to `false` — the
        // mutation was run — passes the whole smoke suite: nothing there loses
        // the event socket during a measured step and then keeps going. The
        // same holds for the arm-failure counter and for making these two
        // counts cumulative. All four were confirmed vacuous rather than
        // assumed so.
        const heartbeatOverrideLost = overrideLostAtN !== null;
        if (heartbeatOverrideLost) {
          // Unconditional now, not gated on a non-zero reconnect count. The
          // gate was the second over-claim: an *initial* boot carries a
          // `BootNotification.conf` interval exactly like a reconnect's but
          // need not increment `ocppcp_ws_reconnects_total`, so a fleet grown
          // after the loss drifted while the counter — and therefore the
          // warning and the marker — read zero. The reconnect count stays as
          // the "how many", underneath a "whether" that no longer depends on
          // it.
          process.stderr.write(
            `[bench] N=${n}: WARNING: the event socket dropped at N=${overrideLostAtN}, ` +
              `so --heartbeat-interval is no longer being reapplied after any ` +
              `BootNotification. At most ${reconnectsSinceOverrideLoss} reconnect(s) ` +
              `have happened since then (an upper bound: the count at the moment of ` +
              `the drop is only known as of the last scrape before it), and charge ` +
              `points created after the drop booted for the first time with nothing ` +
              `left to arm them — that is not counted at all. This row's heartbeat ` +
              `load cannot be shown to be the configured one, so it is marked ` +
              `"drift" in the hb.load column.\n`,
          );
        }
        if (hbArmFailures > 0) {
          process.stderr.write(
            `[bench] N=${n}: WARNING: ${hbArmFailures} initial start_heartbeat ` +
              `call(s) have failed over this run, so that many charge point(s) are ` +
              `heartbeating at the CSMS's BootNotification interval rather than the ` +
              `${opts.heartbeatIntervalSec}s this row assumes. The row is marked ` +
              `"drift" in the hb.load column.\n`,
          );
        }
        if (hbFailuresThisStep > 0) {
          process.stderr.write(
            `[bench] N=${n}: WARNING: ${hbFailuresThisStep} heartbeat reapplication(s) ` +
              `failed, so that many charge point(s) may be heartbeating at the ` +
              `CSMS's BootNotification interval rather than the ` +
              `${opts.heartbeatIntervalSec}s this row assumes.\n`,
          );
        }
        hbOverrideFailuresBefore = hbFailures;
        hbRpcsBefore = heartbeatOverride.rpcsIssued();
        hbBootsBefore = heartbeatOverride.bootsObserved();

        results.push({
          requested: n,
          fleet: allCpIds.length,
          connectedAtSettle: settleAttribution.connected,
          connectedAtEnd: endAttribution.connected,
          // One flag for both readings: a row whose settle count is an
          // estimate and whose end count is exact is still a row whose
          // `dropped` is an estimate.
          connectivityAttributable:
            settleAttribution.attributable && endAttribution.attributable,
          notSettled,
          aggregate,
          heartbeat,
          // Only the OCPP-1.6J handler has the watchdog that feeds this counter,
          // so on any other version it is structurally zero — and printing 0
          // would read as "no calls were abandoned" rather than "not measured".
          timeouts:
            opts.ocppVersion === OCPP_1_6
              ? Math.max(0, timeoutsAfter - timeoutsBefore)
              : null,
          evictions,
          errors: Math.max(0, errorsAfter - errorsBefore),
          reconnects: Math.max(0, reconnectsAfter - reconnectsBefore),
          reconnectsSinceOverrideLoss,
          heartbeatOverrideLost,
          heartbeatArmFailures: hbArmFailures,
          heartbeatOverrideFailures: hbFailures,
          unconfirmedStarts: unconfirmedStarts - unconfirmedStartsBefore,
          lateHolds: lateHolds - lateHoldsBefore,
          retired: retired - retiredBefore,
        });
        unconfirmedStartsBefore = unconfirmedStarts;
        lateHoldsBefore = lateHolds;
        retiredBefore = retired;
        lastReconnectsSeen = Math.max(lastReconnectsSeen, reconnectsAfter);
      }
    })();
    sweepSettled = sweep;
    await sweep;
  } finally {
    await cleanup();
  }

  const table = formatTable([...STEP_COLUMNS], results.map(row));
  process.stdout.write("\n" + table + "\n");

  if (opts.outFile) {
    const json = JSON.stringify(
      {
        // Redacted: a result file is meant to be kept, attached to an issue
        // and pasted into a doc, so the daemon's Basic Auth password and any
        // userinfo embedded in a URL must not travel with it.
        options: redactOptions(opts),
        // Recorded so a leftover fleet can be traced back to the run that made
        // it, and so two result files are never confused.
        runId,
        preExistingChargePoints: baseline.total,
        // How many times `--heartbeat-interval` had to be put back over the
        // interval `BootNotification.conf` installed, and how many of those
        // RPCs failed. Recorded because it is the record's own answer to "was
        // the heartbeat load in these rows the configured one?" — a non-zero
        // `failed` means some charge points were heartbeating at the CSMS's
        // cadence for part of the run.
        heartbeatOverride: {
          // `bootsObserved` beside `rpcsIssued` is the instrument reporting its
          // own cost: one `boot_notification` per accepted boot goes in, one RPC
          // per charge point per coalescing window comes out. A collected result therefore
          // states how much control-plane traffic the reapplication added,
          // rather than leaving a reader to infer it from the fleet size.
          bootsObserved: heartbeatOverride.bootsObserved(),
          rpcsIssued: heartbeatOverride.rpcsIssued(),
          reapplied: heartbeatOverride.reapplied(),
          failed: heartbeatOverride.failures(),
          // Non-null on the idle axis when the event socket dropped and the run
          // carried on without it: rows at or after this N whose `reconnects`
          // is non-zero do not carry the configured heartbeat load.
          eventSocketLostAtN: overrideLostAtN,
        },
        // Says whose hardware it is; `daemonHostIsRunner` makes that
        // machine-readable, so a collected result can be filtered rather than
        // read hopefully.
        machine: machineInfo(opts.daemonUrl, daemonVersion),
        daemonHostIsRunner: daemonIsLocal(opts.daemonUrl),
        results: results.map((r) => ({
          // `n` is the fleet the row's numbers actually describe.
          // `requested` is the `--counts` entry it was aiming for; they differ
          // whenever `cp.create_many` only partly succeeded.
          n: r.fleet,
          requested: r.requested,
          notCreated: r.requested - r.fleet,
          // Both ends of the step, explicitly: `connected` is what generated
          // the histogram, `connectedAtSettle` is what the window opened with.
          connected: r.connectedAtEnd,
          connectedAtSettle: r.connectedAtSettle,
          droppedDuringWindow: droppedDuringWindow(r),
          notSettled: r.notSettled,
          // Whether the four connectivity numbers above count this run's own
          // charge points or are a daemon-wide gauge with the preflight
          // baseline subtracted from it. `false` under `--allow-existing`,
          // always — see `attributeConnectivity`. A collected result therefore
          // carries its own caveat instead of being read as fact later.
          connectivityAttributable: r.connectivityAttributable,
          calls: r.aggregate.count,
          p50Seconds: valueOrNull(histogramQuantile(r.aggregate, 0.5)),
          p95Seconds: valueOrNull(histogramQuantile(r.aggregate, 0.95)),
          heartbeatP50Seconds: r.heartbeat
            ? valueOrNull(histogramQuantile(r.heartbeat, 0.5))
            : null,
          heartbeatP95Seconds: r.heartbeat
            ? valueOrNull(histogramQuantile(r.heartbeat, 0.95))
            : null,
          timeouts: r.timeouts,
          correlationCacheEvictions: r.evictions,
          answeredAfterWatchdog: answeredAfterWatchdog(r),
          errors: r.errors,
          reconnects: r.reconnects,
          // Since the event socket was lost, not since this window opened —
          // `null` while it is still up. An upper bound; see StepResult.
          reconnectsSinceOverrideLoss: r.reconnectsSinceOverrideLoss,
          // Whether the reapplier was gone as of this row. Per row, captured
          // when the row was measured — an early row is not retro-marked by a
          // loss that happened later in the sweep.
          heartbeatOverrideLost: r.heartbeatOverrideLost,
          // Both cumulative over the run, not per-window: a charge point whose
          // arm or reapplication failed stays on the CSMS's cadence, so the
          // condition is standing and every later row inherits it.
          heartbeatArmFailures: r.heartbeatArmFailures,
          heartbeatOverrideFailures: r.heartbeatOverrideFailures,
          // The `hb.load` column, machine-readable: `false` means this row
          // cannot be shown to have heartbeated at `--heartbeat-interval`
          // throughout — either a charge point demonstrably did not, or the
          // mechanism that would have kept it there was gone. Not the same as
          // "a charge point demonstrably drifted": it deliberately over-warns.
          heartbeatLoadConfigured: heartbeatLoadIsConfigured(r),
          unconfirmedTransactionStarts: r.unconfirmedStarts,
          lateHolds: r.lateHolds,
          retiredChargePoints: r.retired,
        })),
      },
      null,
      2,
    );
    await Bun.write(opts.outFile, json);
    process.stderr.write(`[bench] wrote ${opts.outFile}\n`);
  }
}

function valueOrNull(q: ReturnType<typeof histogramQuantile>): number | null {
  return q.kind === "value" ? q.seconds : null;
}

/** Charge points per second of `--tx-interval` the full pool sustains — the
 *  ceiling `validateOptions` enforces, quoted in `--help` and the README. */
const MAX_SUSTAINABLE_PER_TX_SEC = maxSustainableFleet(2) / 2;

function printUsage(): void {
  process.stderr
    .write(`Usage: bun scripts/bench/fleet-bench.ts --csms-url <url> --daemon-url <url> [options]

Required:
  --csms-url <url>            CSMS the benchmarked fleet connects to (ws:// or wss://; OCPP-J only)
  --daemon-url <url>          This simulator's daemon control plane (http(s)://)

Options:
  --counts <n,n,...>          Ascending fleet sizes to sweep (default 10,50,100,200)
  --duration <seconds>        Measurement window per step (default 60)
  --heartbeat-interval <sec>  Heartbeat cadence applied to every CP (default 5)
  --tx-interval <seconds>     Start/stop transaction cycle period; 0 = idle/heartbeat-only (default 0)
                              The socket pool sustains ${MAX_SUSTAINABLE_PER_TX_SEC} charge points per second
                              of --tx-interval; a larger sweep is refused rather than
                              run at less load than configured
  --settle-timeout <seconds>  How long to wait for new CPs to connect per step (default 60)
  --warmup <seconds>          Hold the new N and its load this long before the first
                              scrape, so a step's timeouts are its own
                              (default ${CALL_WATCHDOG_SEC} + --tx-interval)
  --ocpp-version <version>    OCPP version every benchmarked CP is created with
                              (default OCPP-1.6J; one of ${BENCH_OCPP_VERSIONS.join(", ")})
  --health-path <path>        Daemon health path (default /v1/healthz)
  --daemon-basic-auth-user <u>
  --daemon-basic-auth-pass <p>  Basic Auth for a protected daemon (both or neither)
  --allow-existing            Run even though the daemon already holds charge points
                              (their traffic is inside every measurement window)
  --out <path>                Also write full results as JSON to this path
                              (credentials redacted)

See scripts/bench/README.md for a worked example and what to record.
`);
}

// Guarded the way `apps/cli/src/main.ts` and `scripts/steve-verify/runner/main.ts`
// guard theirs, so importing this module — from a test, or from a tool that
// wants one of its helpers — does not start a benchmark run.
if (import.meta.main) {
  main().catch((err: unknown) => {
    // Redacted at the sink as well as at each source: a socket.io connect
    // error can quote the daemon URL, and this is the last place every failure
    // path converges before it reaches stderr.
    const message = redactUrlsInText(
      err instanceof Error ? err.message : String(err),
    );
    // An abort is a run that stopped on purpose, not a crash — say so, because
    // the difference decides whether the operator looks for a bug or for a
    // daemon that went away.
    process.stderr.write(
      `${err instanceof BenchAbortError ? "Aborted" : "Error"}: ${message}\n`,
    );
    // `process.exit`, not `exitCode`, and for the same reason the SIGINT handler
    // uses it. `Promise.race` does not cancel the loser, so an abort that
    // interrupted the measurement sleep leaves that timer armed — up to
    // `--duration` or `--warmup`, an hour each at their caps — and an in-flight
    // `pool.rpc` leaves its own. The message would print at once and the process
    // would then sit there, which is not a stop. `main`'s `finally` has already
    // awaited `cleanup()` by the time this runs, so nothing is cut short.
    process.exit(1);
  });
}
