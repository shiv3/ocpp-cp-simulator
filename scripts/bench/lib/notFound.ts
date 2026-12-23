// ---------------------------------------------------------------------------
// Reconciling ids a delete pass reported as `not_found`.
// ---------------------------------------------------------------------------

/** How many further delete passes an id reported `not_found` is given before
 *  the run says it could not account for it. Each pass is preceded by one
 *  `RECONCILE_DELAY_MS` wait, which is itself the deadline the creation RPC
 *  carried — so the budget is "the bound the operation was given, times k",
 *  never a smaller number chosen locally. */
export const RECONCILE_MAX_PASSES = 3;

export interface ReconcileOutcome {
  /** Ids that were `not_found` on entry and are accounted for now. */
  readonly resolved: number;
  /** Ids still unaccounted for. **Never silently dropped**: the caller reports
   *  every one of them, because a charge point the daemon registers after this
   *  gives up survives the run and the next run's preflight refuses that
   *  daemon. */
  readonly unresolved: readonly string[];
  /** Delete passes actually made (excludes the pass that produced the input). */
  readonly passes: number;
  readonly stoppedBecause: "resolved" | "budget" | "disconnected";
}

/**
 * Re-sweep ids a delete pass answered `not_found`, within a bounded number of
 * passes, and report anything still unresolved.
 *
 * A `cp.create_many` whose *client* deadline expired does not stop the
 * daemon's handler, which keeps creating charge points sequentially. So
 * `not_found` is ambiguous — "already gone" and "not there yet" are the same
 * answer — and one further pass is not enough to disambiguate it: against a
 * slow state database or a loaded daemon the handler can still be working when
 * that pass runs. Treating the second `not_found` as final was a fail-open:
 * the ids stayed in a local variable that nothing read, the daemon registered
 * them after the pool closed, and the run said nothing.
 *
 * Keeps going while there is no progress, on purpose: no progress is what "the
 * handler is still creating" looks like from here. The bound is the pass count,
 * not progress.
 */
export async function reconcileMissingIds(
  missing: readonly string[],
  deps: {
    /** One `RECONCILE_DELAY_MS` wait before each pass. */
    readonly delay: () => Promise<void>;
    /** Delete these ids; returns the ones still answered `not_found`. */
    readonly deleteMissing: (
      ids: readonly string[],
    ) => Promise<readonly string[]>;
    /** Whether the control plane can still be reached. */
    readonly connected: () => boolean;
    readonly maxPasses?: number;
  },
): Promise<ReconcileOutcome> {
  const total = missing.length;
  let pending: readonly string[] = [...missing];
  const maxPasses = deps.maxPasses ?? RECONCILE_MAX_PASSES;
  let passes = 0;
  while (pending.length > 0 && passes < maxPasses) {
    if (!deps.connected()) {
      return {
        resolved: total - pending.length,
        unresolved: pending,
        passes,
        stoppedBecause: "disconnected",
      };
    }
    await deps.delay();
    if (!deps.connected()) {
      return {
        resolved: total - pending.length,
        unresolved: pending,
        passes,
        stoppedBecause: "disconnected",
      };
    }
    passes++;
    pending = [...(await deps.deleteMissing(pending))];
  }
  return {
    resolved: total - pending.length,
    unresolved: pending,
    passes,
    stoppedBecause: pending.length === 0 ? "resolved" : "budget",
  };
}

/**
 * What one `cp.delete` sweep could establish about the ids it was given.
 *
 * Two lists rather than one, because "the daemon says it does not have it" and
 * "the delete did not happen" need opposite handling. The first is ambiguous —
 * a `cp.create_many` that outlived its client deadline keeps registering, so
 * an id absent now can exist a moment later — and is re-swept. The second is
 * not ambiguous at all: those charge points are still there, and the run must
 * exit non-zero rather than report a clean teardown.
 */
export interface DeleteSweepOutcome {
  /** Ids the daemon answered `not_found` for. Re-swept by
   *  {@link reconcileMissingIds}. */
  readonly notFound: readonly string[];
  /** Ids this sweep could not account for at all: the delete failed with
   *  something other than `not_found`, or the daemon stopped answering before
   *  the id was even attempted. Still registered, as far as this process can
   *  tell. */
  readonly undeleted: readonly string[];
  /** Whether a `cp.delete` timed out, which is what makes the sweep abandon
   *  its remaining ids. Carried out of the sweep rather than re-derived from
   *  `pool.anyConnected()` at the report site: a daemon can stop *answering*
   *  while socket.io still considers the transport connected, and that is
   *  exactly the case an operator needs named. */
  readonly daemonUnresponsive: boolean;
}

/**
 * The teardown line for charge points a sweep could not delete, or `null` when
 * there were none.
 *
 * A sibling of {@link unresolvedIdsReport}, deliberately: the two say
 * different things and the caller pairs both with a non-zero exit code. This
 * one is the stronger claim — `cp.delete` answered `disconnected`, `internal`
 * or `rate_limited`, or never got to run because the daemon had stopped
 * answering — so these charge points are *known* to be left behind rather than
 * merely unaccounted for.
 *
 * The gap this closes: these ids used to be counted into a local `left`
 * variable, printed in a WARNING, and then dropped. Nothing reconciled them
 * and nothing set an exit code, so a run that leaked its whole fleet exited 0.
 */
export function undeletedIdsReport(
  ids: readonly string[],
  runId: string,
  daemonUnresponsive: boolean,
): string | null {
  if (ids.length === 0) return null;
  return (
    `[bench] ERROR: ${ids.length} charge point(s) from run ${runId} were NOT ` +
    `deleted${daemonUnresponsive ? " (the daemon stopped answering)" : ""}. ` +
    `They are still registered on the daemon, so the next run's preflight ` +
    `will refuse it until they are gone. Delete them by hand: ` +
    `${ids.join(", ")}\n`
  );
}

/**
 * The teardown line for a reconciliation that could not account for every id,
 * or `null` when it could.
 *
 * A pure function rather than a `process.stderr.write` buried in `cleanup`,
 * because "does the run say anything at all, and does it name the ids" is the
 * whole content of the fix: the previous version left the unaccounted ids in a
 * local variable nothing read. The caller pairs this with a non-zero exit code
 * — a WARNING inside a sweep's worth of stderr is not a report.
 */
export function unresolvedIdsReport(
  outcome: ReconcileOutcome,
  runId: string,
): string | null {
  if (outcome.unresolved.length === 0) return null;
  const why =
    outcome.stoppedBecause === "disconnected"
      ? "the control plane went away"
      : `the ${RECONCILE_MAX_PASSES}-pass reconciliation budget ran out`;
  return (
    `[bench] ERROR: ${outcome.unresolved.length} charge point id(s) from run ` +
    `${runId} could not be accounted for after ${outcome.passes} ` +
    `reconciliation pass(es) (${why}). The daemon answered not_found for each, ` +
    `which means either it never created them or it has not created them ` +
    `*yet* — and if the latter they will be registered after this process ` +
    `exits, and the next run's preflight will refuse this daemon. Delete them ` +
    `by hand if they appear: ${outcome.unresolved.join(", ")}\n`
  );
}
