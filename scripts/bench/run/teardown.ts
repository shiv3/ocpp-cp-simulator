import { BENCH_ID_ROOT, type DeleteSweepOutcome } from "../lib.ts";
import {
  CLEANUP_BUDGET_MS,
  CLEANUP_CONCURRENCY,
  RPC_TIMEOUT_MS,
} from "./context.ts";
import type { SocketPool } from "./pool.ts";
import { RpcFailedError } from "./pool.ts";

// ---------------------------------------------------------------------------
// TEARDOWN ORDERING INVARIANT
//
/**
 * **Teardown may not consider an operation finished before the bound that
 * operation itself uses.**
 *
 * Every teardown bug in this tool has been one violation of this. An RPC ack
 * for `stop_transaction` says the daemon *queued* `StopTransaction`, not that
 * it reached the CSMS, so deleting on the ack discarded the queued CALL. A
 * `Promise.race` that rejects on abort leaves the losing creation running, so
 * treating the race as the sweep's completion deleted ids that were registered
 * afterwards. And teardown waited five seconds for a start that the run itself
 * allows forty-five, so it stopped transactions that did not exist yet.
 *
 * These are all on the *preventable* side of the invariant split recorded in
 * the wiki: nothing can detect the violation afterwards — a CSMS holds no
 * listing to reconcile against, and an id deleted before it was created leaves
 * no trace here — so only the ordering protects them. Whenever teardown waits
 * for something, the bound it waits for must be the one the operation was
 * given, never a smaller number chosen locally.
 */

/** How long to wait before re-sweeping ids the delete pass reported as
 *  `not_found`. Long enough for a `cp.create_many` whose client deadline has
 *  expired to finish server-side: the handler creates sequentially and its own
 *  per-charge-point work is short, so one further RPC deadline covers it. */
export const RECONCILE_DELAY_MS = RPC_TIMEOUT_MS;

/**
 * **Delivery of a closing stop is not verified, and cannot be from here.**
 *
 * Two mechanisms were tried and both were wrong, in ways worth recording so a
 * third is not invented:
 *
 *  - The fleet-wide `StopTransaction` message counter carries **no `cpId`
 *    label**, deliberately (#298 bounded its cardinality), so an unrelated
 *    frame could satisfy an aggregate inequality while *this* charge point's
 *    stop was still queued. An aggregate cannot establish a per-charge-point
 *    fact.
 *  - `connector.transactionId` going `null` looked per-charge-point and
 *    conclusive, but `ChargePoint.stopTransaction` calls
 *    `connector.stopTransaction()` synchronously, which clears
 *    `transactionValue` *before* the frame is queued — so the predicate is
 *    already true while nothing has been sent. It is cleared locally, not on
 *    the answer.
 *
 * The wire *is* observable in principle: `OCPPWebSocket.writeUpstreamPhysical`
 * logs `Sent: …` immediately after `this._ws.send(raw)`, per charge point. But
 * the only way to read that back is `logs.get`, and
 * `RegistryChargePointService.listStoredLogs` returns nothing unless the daemon
 * was started with a database (`--state-db`), which this benchmark does not
 * require. So there is no evidence available in the general case.
 *
 * Teardown therefore does the thing that needs no attribution: it re-stops
 * every charge point that might have a transaction, whether or not one was
 * already acked, and then says plainly that delivery is unverified. Under a
 * backed-up outbound queue a queued stop can still be discarded with the
 * charge point. That is a documented limitation rather than a check that
 * looks like proof — which is the worse of the two.
 */

/** Overall budget for closing transactions still open at teardown. Bounded
 *  like the delete sweep and for the same reason: a daemon that has stopped
 *  answering must not turn teardown into an unbounded wait. */
const CLOSE_TX_BUDGET_MS = 30_000;

/**
 * Close every transaction this run still has open, before anything is deleted.
 *
 * `stop()` only cancels timers. On the active axis roughly half the fleet is
 * inside its hold at any moment, and those pending callbacks are exactly the
 * ones that would have sent `stop_transaction` — so clearing them and then
 * deleting the charge points left the **CSMS** holding transactions that never
 * ended, contaminating every later run against it.
 *
 * The two invariants written down last round both concern the daemon: record
 * ids before creation, and delete only what this run created. Neither covers
 * this, because the resource is on a third-party system whose state the run
 * cannot enumerate — there is no CSMS equivalent of `cp.list` to reconcile
 * against. So it can only be satisfied by construction: close what you opened,
 * before the charge point that could close it is gone.
 */
export async function closeOpenTransactions(
  pool: SocketPool,
  cpIds: readonly string[],
): Promise<void> {
  if (cpIds.length === 0) return;
  if (!pool.anyConnected()) {
    process.stderr.write(
      `[bench] cannot close ${cpIds.length} open transaction(s): no ` +
        `control-plane socket is connected. The CSMS may be left holding ` +
        `them.\n`,
    );
    return;
  }
  process.stderr.write(
    `[bench] closing ${cpIds.length} open transaction(s) before deleting\n`,
  );
  const deadline = Date.now() + CLOSE_TX_BUDGET_MS;
  let next = 0;
  let acked = 0;
  let unresponsive = false;

  const worker = async (): Promise<void> => {
    for (;;) {
      if (unresponsive) return;
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) return;
      const i = next++;
      if (i >= cpIds.length) return;
      try {
        await pool.rpc(
          "stop_transaction",
          { connector: 1 },
          cpIds[i]!,
          remainingMs,
        );
        acked++;
      } catch (err) {
        if (err instanceof RpcFailedError && err.code === "timeout") {
          unresponsive = true;
        }
        // Anything else: the connector may simply have had no transaction,
        // which is the outcome wanted.
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(CLEANUP_CONCURRENCY, cpIds.length) }, worker),
  );

  const notAcked = cpIds.length - acked;
  if (notAcked > 0) {
    process.stderr.write(
      `[bench] ${notAcked} closing stop(s) were not accepted` +
        `${unresponsive ? " (the daemon stopped answering)" : ""}; the CSMS may ` +
        `be left holding those transactions.\n`,
    );
  }
  if (acked > 0) {
    // Said plainly, because it cannot be checked — see the comment on
    // CLOSE_TX_BUDGET_MS for why nothing available establishes delivery.
    process.stderr.write(
      `[bench] ${acked} closing stop(s) were accepted by the daemon. Whether ` +
        `they reached the CSMS before deletion is NOT verified: under a ` +
        `backed-up outbound queue some may be discarded along with the charge ` +
        `point. See "Known limitations" in scripts/bench/README.md.\n`,
    );
  }
}

/** Best-effort teardown of everything this run created, bounded by
 *  {@link CLEANUP_BUDGET_MS} and run {@link CLEANUP_CONCURRENCY}-wide.
 *
 *  Bounded because it is best-effort: deleting sequentially with the full
 *  35s RPC timeout each meant a daemon that had died turned teardown of a
 *  2000-CP fleet into hours of blocked failure handling and an unresponsive
 *  Ctrl-C. Anything left is named in the output, because the next run's
 *  preflight will refuse this daemon over it (`assertDaemonEmpty`). */
export async function deleteFleet(
  pool: SocketPool,
  runId: string,
  cpIds: readonly string[],
): Promise<DeleteSweepOutcome> {
  if (cpIds.length === 0)
    return { notFound: [], undeleted: [], daemonUnresponsive: false };
  if (!pool.anyConnected()) {
    process.stderr.write(
      `[bench] skipping cleanup: no control-plane socket is connected, so ` +
        `${cpIds.length} charge point(s) named ${BENCH_ID_ROOT}-${runId}-* remain on ` +
        `the daemon. Restart it, or delete them before the next run — the ` +
        `preflight refuses a daemon that already holds charge points.\n`,
    );
    // Every one of them is still registered as far as this process knows, and
    // saying so is the point: this used to return "nothing to reconcile",
    // which the caller could not tell from "everything was deleted".
    return { notFound: [], undeleted: [...cpIds], daemonUnresponsive: false };
  }
  process.stderr.write(
    `[bench] cleaning up ${cpIds.length} charge point(s) (up to ${CLEANUP_BUDGET_MS / 1000}s)\n`,
  );
  const deadline = Date.now() + CLEANUP_BUDGET_MS;
  let next = 0;
  /** Ids this sweep has a definitive "it is gone" for — a successful
   *  `cp.delete`, or a `not_found`. Identity, not a count: the count could
   *  say *how many* were left behind but never *which*, and the caller needs
   *  the ids to reconcile them and to name them on stderr. */
  const accountedFor = new Set<string>();
  /** Ids the daemon said it did not have. Under a `cp.create_many` whose
   *  client deadline expired while the server kept creating, an id can be
   *  absent now and registered a moment later, so these are re-swept. */
  const notFound = new Set<string>();
  // One timeout means the daemon has stopped answering; the remaining ids
  // would each spend the rest of the budget learning the same thing.
  let daemonUnresponsive = false;
  const worker = async (): Promise<void> => {
    for (;;) {
      if (daemonUnresponsive) return;
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) return;
      const i = next++;
      if (i >= cpIds.length) return;
      try {
        await pool.rpc(
          "cp.delete",
          { cpId: cpIds[i]! },
          undefined,
          remainingMs,
        );
        accountedFor.add(cpIds[i]!);
      } catch (err) {
        if (err instanceof RpcFailedError && err.code === "timeout") {
          daemonUnresponsive = true;
        } else if (err instanceof RpcFailedError && err.code === "not_found") {
          // Recorded, because "not there yet" and "already gone" look the same
          // from here — see the reconciliation pass in `cleanup`.
          notFound.add(cpIds[i]!);
          // Already gone — the outcome cleanup wanted, so it counts as
          // accounted for rather than as still registered.
          accountedFor.add(cpIds[i]!);
        }
        // Anything else — `disconnected`, `internal`, `rate_limited` — leaves
        // the id out of `accountedFor` and therefore in `undeleted` below.
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(CLEANUP_CONCURRENCY, cpIds.length) }, worker),
  );
  // **Everything this sweep could not account for**, by subtraction rather
  // than by collecting the error branches. The two differ in the case that
  // matters most: after a timeout sets `daemonUnresponsive`, every remaining
  // worker returns *before dequeuing*, so those ids never reach a `catch` at
  // all. Collecting error branches would have reported none of them, and
  // "the daemon stopped answering" is precisely when a fleet is left behind.
  const undeleted = cpIds.filter((id) => !accountedFor.has(id));
  if (undeleted.length > 0) {
    process.stderr.write(
      `[bench] cleanup gave up with ${undeleted.length} charge point(s) still registered ` +
        `(they are the ones named ${BENCH_ID_ROOT}-${runId}-*)` +
        `${daemonUnresponsive ? " (the daemon stopped answering)" : ""}. The next ` +
        `run's preflight will refuse this daemon until they are gone.\n`,
    );
  }
  return { notFound: [...notFound], undeleted, daemonUnresponsive };
}
