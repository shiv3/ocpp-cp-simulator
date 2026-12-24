import {
  benchIdTag,
  cycleBoundMs,
  cyclePeriodSec,
  dispositionAfterStart,
  firstCycleDelayMs,
  holdSec,
  redactUrlsInText,
  staggerOffsetsMs,
  type BenchOptions,
  type StartWaitBudget,
} from "../lib.ts";
import { OCPP_1_6 } from "../../../packages/core/src/cp/domain/types/OcppVersion.ts";
import { RPC_TIMEOUT_MS, TEST_TIMINGS } from "./context.ts";
import type { FleetWatcher, SocketPool } from "./pool.ts";

/** Arm each given CP's heartbeat at the configured cadence and, in active
 *  mode, kick off a staggered start/stop transaction cycle that runs until
 *  `stop()` is called. Called once per step with only that step's newly
 *  created CPs — earlier steps' CPs keep running under their own handle. */
export function armLoad(
  pool: SocketPool,
  cpIds: readonly string[],
  startIndex: number,
  epochMs: number,
  runId: string,
  opts: BenchOptions,
  watcher: FleetWatcher,
): {
  stop: () => void;
  ready: Promise<void>;
  unconfirmedStarts: () => number;
  lateHolds: () => number;
  retired: () => number;
  /** Initial `start_heartbeat` calls that failed for this cohort. Monotone: a
   *  charge point that never got its override stays on the CSMS's cadence, so
   *  the count is read as a standing total rather than a per-step delta. Feeds
   *  `hb.load` — a failure here used to be a stderr line and nothing more,
   *  while the row went on claiming the configured heartbeat load. */
  armFailures: () => number;
  /** Charge points believed to have a transaction open right now. Teardown
   *  closes these before deleting anything — see {@link closeOpenTransactions}.
   *  Includes every charge point retired for a missing transaction id: those
   *  deliberately keep their transaction open, and teardown's sweep is the
   *  only thing that will ever close it. */
  openTransactions: () => string[];
  /** Charge points whose stop was acked but not yet seen on the wire. */
  stopsAwaitingWire: () => string[];
  /** Stops this handle has had acked, for the wire comparison. */
  stopsAcked: () => number;
  /** The longest a single cycle of this handle may legitimately take. */
  cycleBoundMs: () => number;
  /** Wait, up to `budgetMs`, for cycles already in flight when `stop()` landed
   *  to finish what they were doing. Without it a start still travelling to
   *  the CSMS lands *after* teardown's closing stop, and that transaction is
   *  left open on a charge point that is about to be deleted. */
  settle: (budgetMs: number) => Promise<void>;
} {
  let stopped = false;
  let unconfirmedStarts = 0;
  let lateHolds = 0;
  let retired = 0;
  let armFailures = 0;
  /** Charge points whose transaction this handle has started and not yet
   *  stopped. Populated before the start RPC rather than after it: a start
   *  whose ack never came may still have opened a transaction at the CSMS, and
   *  a redundant stop is a no-op while a missing one is a dangling session. */
  const openTransactions = new Set<string>();
  /** Charge points whose `stop_transaction` was acked, so whose
   *  `StopTransaction` was queued but is not known to have reached the wire.
   *  Teardown re-stops them with the rest rather than assuming the ack
   *  settled them; nothing here can tell whether the frame left (see the
   *  comment above `CLOSE_TX_BUDGET_MS`), and a re-stop of one is a no-op at
   *  the daemon once the first stop has closed the connector's transaction. */
  const stopsAwaitingWire = new Set<string>();
  /** How many stops this handle has had acked. Exposed for diagnostics;
   *  teardown no longer compares it against anything. */
  let stopsAcked = 0;
  /** Global index per charge point, for its idTag. */
  const idTagOf = new Map<string, string>(
    cpIds.map((cpId, i) => [cpId, benchIdTag(runId, startIndex + i)]),
  );
  /** Cycle bodies currently running, so teardown can wait for them. */
  const inFlight = new Set<Promise<unknown>>();
  function track(work: Promise<unknown>): void {
    inFlight.add(work);
    void work.finally(() => inFlight.delete(work));
  }
  // Only OCPP 1.6 assigns a numeric transaction id — 2.x never sets one, so
  // waiting for it there would time out every cycle and stretch the cadence
  // for an id that is not coming.
  const awaitAssignedId = opts.ocppVersion === OCPP_1_6;
  // Two clocks, not one. The first has to contain the `start_transaction`
  // RPC's admission because it starts before that RPC is offered; the second
  // is restarted by the local-start event, so what the first overspends does
  // not come out of the second. See `LOCAL_START_TIMEOUT_MS`.
  const startBudget: StartWaitBudget = {
    localStartMs: TEST_TIMINGS.timings.localStartTimeoutMs,
    assignedIdMs: awaitAssignedId
      ? TEST_TIMINGS.timings.assignedIdTimeoutMs
      : null,
  };
  // Only *live* timers, and each one removes itself as it fires. A plain
  // array that every cycle appended to grew by two handles per transaction
  // per charge point and never shrank, so a long 2000-CP run retained
  // millions of dead handles for a `stop()` that would only ever clear them.
  const live = new Set<ReturnType<typeof setTimeout>>();

  /** `setTimeout` whose handle leaves {@link live} the moment it fires, and
   *  which does not run its body at all once `stop()` has been called. */
  function schedule(fn: () => void, ms: number): void {
    if (stopped) return;
    const timer = setTimeout(() => {
      live.delete(timer);
      if (stopped) return;
      fn();
    }, ms);
    live.add(timer);
  }

  const holdMs = holdSec(opts.txIntervalSec) * 1000;
  const periodMs = cyclePeriodSec(opts.txIntervalSec) * 1000;

  const ready = (async () => {
    for (const cpId of cpIds) {
      if (stopped) return;
      try {
        await pool.rpc(
          "start_heartbeat",
          { interval: opts.heartbeatIntervalSec },
          cpId,
        );
      } catch (err) {
        // Counted, not just printed. `ready` still resolves — one charge point
        // failing to arm is not a reason to abandon the run — but that charge
        // point is now heartbeating at whatever interval its
        // `BootNotification.conf` carried, so every row from here on has to say
        // so. See `heartbeatLoadIsConfigured`.
        armFailures++;
        process.stderr.write(
          `[bench] start_heartbeat failed for ${cpId}: ${redactUrlsInText(String(err))}\n`,
        );
      }
    }
    // Re-checked after the arming loop's awaits, the way `AutoTrafficRunner`
    // re-checks after every await (#300): `stop()` landing mid-loop would
    // otherwise be followed by one fresh timer per charge point.
    if (stopped) return;
    if (opts.txIntervalSec <= 0) return;
    // Phased off each charge point's **global** index, never its index within
    // this cohort. The fleet grows in place, so a per-cohort stagger restarted
    // the phase at 0 for every step — with `--counts 1,2,3` all three landed
    // in nearly the same phase, a burst rather than a stagger, and a knee that
    // would belong to this script rather than to the daemon. Deterministic, so
    // two runs with the same flags issue the same traffic (see
    // `staggerOffsetsMs`).
    const offsets = staggerOffsetsMs(
      startIndex,
      cpIds.length,
      opts.txIntervalSec,
    );
    // Measured from the run-wide epoch, not from whenever this cohort finished
    // arming. Global indices fix *which* fraction of the period a charge point
    // gets; they say nothing about what it is measured from, and creation,
    // settling and heartbeat arming all take variable time — so without this
    // every cohort was rotated by an arbitrary amount and two well-separated
    // indices could still collide in wall-clock phase. The offsets are read
    // once, after the arming awaits, so every charge point in the cohort is
    // rebased against the same instant.
    const elapsedMs = Date.now() - epochMs;
    cpIds.forEach((cpId, i) => {
      schedule(
        () => track(cycle(cpId)),
        firstCycleDelayMs(offsets[i]!, elapsedMs, periodMs),
      );
    });
  })();

  async function cycle(cpId: string): Promise<void> {
    if (stopped) return;
    const cycleStartedAtMs = Date.now();
    // Armed before the RPC is emitted, never after its ack: the
    // `transaction_started` event arrives on the watcher's socket while the
    // ack arrives on a pool socket, and nothing orders those two.
    const started = watcher.arm(cpId, startBudget);
    // Marked open before the call, not after its ack: a start whose ack never
    // arrived may still have opened a transaction at the CSMS.
    openTransactions.add(cpId);
    try {
      await pool.rpc(
        "start_transaction",
        // A distinct tag per charge point. Sharing one made a CSMS that
        // enforces per-idTag concurrency answer ConcurrentTx to every
        // concurrent start after the first, so the run applied a fraction of
        // the load it reported.
        { connector: 1, tagId: idTagOf.get(cpId) },
        cpId,
      );
    } catch (err) {
      process.stderr.write(
        `[bench] start_transaction failed for ${cpId}: ${redactUrlsInText(String(err))}\n`,
      );
    }
    // Hold from the moment the transaction *started*, not from the moment the
    // daemon acknowledged the call. The ack returns while
    // `ChargePoint.startTransaction` is still awaiting `Authorize.conf`, so
    // timing the hold from it shortened every hold by the authorization
    // latency and made the stop a no-op that left the transaction running into
    // later cycles — the load changing as a function of the very latency being
    // measured.
    //
    // The wait is bounded by the *authorization* timeout, never by the hold.
    // At `--tx-interval 2` the hold is 1s while authorization may legitimately
    // take 10s, so a hold-length wait declared the start dead while it was
    // still pending, stopped a transaction that did not exist, and started the
    // next cycle straight into the arrival of the old one. Because
    // `authorizeAndWait` never rejects — it resolves "Accepted" on timeout —
    // a start still unconfirmed after this bound was genuinely denied, so this
    // is waiting for a definitive answer rather than giving up early. No
    // second cycle is scheduled until this one has been answered, held and
    // stopped.
    const outcome = await started;
    if (!outcome.started) unconfirmedStarts++;

    // Started, but the CSMS never assigned an id inside the bound. Its
    // `StartTransaction` has been abandoned by the daemon's own per-CALL
    // watchdog, so the conf may still arrive — and if it did, it would land
    // during a *later* cycle, after that cycle's own placeholder emission, and
    // be accepted as that cycle's id. The simulator would then apply a stale
    // id to the current connector transaction and both the next stop and the
    // cadence would use the wrong one.
    //
    // Correlating by generation is not possible: the event carries only the
    // charge point id and the transaction id, so a stale conf is
    // indistinguishable by content from a fresh one. So this charge point
    // stops cycling instead. Reaching this at all means the CSMS took longer
    // than the authorization wait plus a full CALL watchdog to answer, which
    // is past the ceiling the sweep is looking for; continuing would keep
    // generating load whose accounting cannot be trusted. The retirement is
    // reported per step, so the row shows the fleet's load falling rather than
    // hiding it.
    //
    // This is also what makes the stale-conf hazard impossible rather than
    // merely unlikely: a stale id can only exist after a confirmation timeout,
    // and after one this charge point is never armed again.
    const disposition = dispositionAfterStart(outcome, awaitAssignedId);
    if (disposition.retire) {
      retired++;
      // **The transaction is left open on purpose.** Issuing the stop here
      // would send the placeholder: `OCPPMessageHandler.sendStopTransaction`
      // snapshots `transaction.id` — still unassigned — and
      // `ChargePoint.stopTransaction` then clears the connector's transaction
      // synchronously, so the `StartTransaction.conf` that is still perfectly
      // able to arrive (`handleSerialTimeout` releases the serialization slot
      // but never evicts the `RequestHistory` entry, so the result handler
      // still runs) finds `Connector.transactionId`'s setter with nothing to
      // write to and returns. The CSMS session would then be unclosable for
      // the rest of the run and through teardown — the placeholder stop
      // destroys the only handle that could ever close it.
      //
      // Preserving it costs a trickle, not a stream — see
      // `dispositionAfterStart`. This charge point never cycles again and runs
      // no auto-meter scheduler, but its running 1.x transaction is sampled
      // every `MeterValueSampleInterval` seconds (#722); it also emits the
      // `StatusNotification` that the late conf's transition to `Charging`
      // produces. Teardown's `closeOpenTransactions` sweep issues the stop
      // instead — outside every measurement window, and late enough that the
      // conf has usually landed and the stop carries the real id.
      process.stderr.write(
        `[bench] ${cpId}: transaction started but no id was assigned within ` +
          `${(startBudget.assignedIdMs ?? 0) / 1000}s of the local start. ` +
          `Retiring this charge point from the transaction cycle and leaving ` +
          `its transaction open for teardown to close — stopping it now would ` +
          `send the placeholder id and discard the transaction a later conf ` +
          `still needs.\n`,
      );
    }
    // Returning here is what preserves the transaction: no stop is sent, the
    // charge point stays in `openTransactions`, and teardown closes it. That is
    // the point — see `dispositionAfterStart`.
    //
    // Pinned by `fleetBench.slowpath.test-bun.ts` (#330), which shortens the
    // assigned-id budget through the test-only
    // `FLEET_BENCH_TEST_ASSIGNED_ID_TIMEOUT_MS` and holds StartTransaction.conf
    // past it: a mutation that sends the stop here anyway leaves the CSMS's
    // session open and fails that test.
    if (!disposition.stop) return;

    // The awaits above can span a `stop()`; without this check the callback
    // installs a timer after cleanup already cleared the set, keeping the
    // process alive for up to half a --tx-interval.
    if (stopped) return;

    // The hold runs from when the transaction actually began, never from when
    // its id was confirmed. Waiting for the assigned id and *then* starting
    // the timer added the whole `StartTransaction.conf` latency to every
    // transaction's on-time — near the knee, seconds on top of a configured
    // one-second hold — so the duty cycle silently stopped matching the
    // configuration.
    const heldForMs =
      outcome.localStartAtMs === null ? 0 : Date.now() - outcome.localStartAtMs;
    const holdRemainingMs = holdMs - heldForMs;
    if (holdRemainingMs <= 0) {
      // The confirmation alone outlasted the hold, so this transaction has
      // already been on longer than configured. Stop now and record it; the
      // alternative is to hold anyway and report a duty cycle the run did not
      // have.
      lateHolds++;
    }

    const stopAndContinue = async (): Promise<void> => {
      // Sent even when the start was never confirmed: a start that was only
      // slow still has to be cleared, or the connector stays occupied and
      // every later cycle for this charge point is refused as a duplicate.
      try {
        await pool.rpc("stop_transaction", { connector: 1 }, cpId);
        // Moved, not dropped. The ack says the local service *queued*
        // `StopTransaction`, not that it reached the CSMS, so the charge
        // point stays on teardown's re-stop list. That re-stop sends nothing
        // more once this stop has closed the connector's transaction, and
        // teardown does not wait for the queued frame to leave: under the
        // backlog this tool exists to create, deleting the charge point can
        // still discard it with its serialized queue. See "Known
        // limitations" in the README.
        openTransactions.delete(cpId);
        stopsAwaitingWire.add(cpId);
        stopsAcked++;
      } catch (err) {
        // Left in `openTransactions` on purpose: a stop that failed is a
        // transaction still open, and teardown must try again.
        process.stderr.write(
          `[bench] stop_transaction failed for ${cpId}: ${redactUrlsInText(String(err))}\n`,
        );
      }
      if (stopped) return;
      // Next start one full period after this one *started*, not one hold
      // after this one stopped: the cycle period stays exactly --tx-interval
      // while the CSMS keeps up, and stretches only when it genuinely cannot.
      schedule(
        () => track(cycle(cpId)),
        Math.max(0, cycleStartedAtMs + periodMs - Date.now()),
      );
    };

    if (holdRemainingMs <= 0) {
      track(stopAndContinue());
      return;
    }
    schedule(() => track(stopAndContinue()), holdRemainingMs);
  }

  return {
    ready,
    unconfirmedStarts: () => unconfirmedStarts,
    lateHolds: () => lateHolds,
    retired: () => retired,
    armFailures: () => armFailures,
    openTransactions: () => [...openTransactions],
    stopsAwaitingWire: () => [...stopsAwaitingWire],
    stopsAcked: () => stopsAcked,
    /** The bound this handle's cycles work to, enumerated stage by stage in
     *  `cycleBoundMs`. Teardown asks for it rather than choosing a number, so
     *  the bound cannot drift from the operation it describes. */
    cycleBoundMs: () => cycleBoundMs(startBudget, holdMs, RPC_TIMEOUT_MS),
    settle: async (budgetMs: number): Promise<void> => {
      if (inFlight.size === 0) return;
      // Bounded: a cycle blocked on a confirmation that will never arrive must
      // not hold teardown open. Anything still running past the budget is
      // reported by `closeOpenTransactions` as a transaction that may be left.
      //
      // The timer is *cleared* when the wait wins, not left to fire.
      // `Promise.race` does not cancel its loser, and an uncancelled
      // `sleep(budgetMs)` here is a 46-second timer holding the event loop
      // open long after teardown has finished — the same never-exits shape as
      // the abort race, arriving through the bound this round introduced.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const expired = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, budgetMs);
      });
      try {
        await Promise.race([
          (async () => {
            // Re-read the set each pass: a cycle settling may still be
            // mid-await when the first pass reads it.
            for (let pass = 0; pass < 3 && inFlight.size > 0; pass++) {
              await Promise.allSettled([...inFlight]);
            }
          })(),
          expired,
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    stop: () => {
      stopped = true;
      for (const t of live) clearTimeout(t);
      live.clear();
    },
  };
}
