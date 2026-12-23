// ---------------------------------------------------------------------------
// Keeping the offered load the load that was configured.
// ---------------------------------------------------------------------------

/**
 * Reapplies `--heartbeat-interval` to a charge point after **every** accepted
 * boot, for as long as the run lasts.
 *
 * Why this exists. `cp.start_heartbeat` sets `HeartbeatService._intervalSeconds`
 * and nothing pins it there: `ChargePoint.onBootNotificationResult` calls
 * `startHeartbeat(BootNotification.conf.interval)` on every accepted boot, so
 * the CSMS's value replaces the flag's the moment a charge point reconnects.
 * Arming the heartbeat once per cohort was therefore only true until the first
 * reconnect — and reconnects are precisely what begins to happen as the sweep
 * approaches the knee. The offered load would change at the exact point the
 * benchmark exists to measure, every later step would inherit the drift, and
 * nothing in the table would say so. A benchmark that changes its own workload
 * as it nears the interesting region is not measuring that region.
 *
 * Three properties it has to get right. The first two are races; the third is
 * the cost of the mechanism itself, which on a benchmark is not a detail.
 *
 * 1. **An RPC is issued after every window, never merged into one already in
 *    flight.** A reconnect can land while an earlier reapplication is still
 *    travelling. Dropping that event because the first RPC has not come back
 *    would lose exactly the case that matters: the daemon may run that RPC's
 *    handler *before* the second boot's frame, and the second boot then
 *    clobbers it with the CSMS value for good. So a boot observed while an RPC
 *    is in flight sets a dirty flag and issues a fresh RPC when that one
 *    settles.
 * 2. **Only this run's charge points.** Membership is asked of the caller
 *    rather than tracked here, so it is the same set cleanup deletes: under
 *    `--allow-existing` someone else's charge point must not have its heartbeat
 *    rewritten by this script.
 * 3. **At most one RPC per boot.** Every RPC is control-plane load the
 *    benchmark offers without reporting, arriving at the N it exists to
 *    characterise. Observed boots are gathered for {@link BOOT_COALESCE_MS}
 *    and flushed to one RPC per charge point, with one timer for a whole
 *    reconnect wave. This is strictly a collapse of boots that are already
 *    covered, never a dropped one: see that constant. The counters
 *    {@link bootsObserved} and {@link rpcsIssued} report the residual, so the
 *    perturbation is stated rather than inferred.
 *
 * The ordering against the CSMS value needs no bookkeeping and cannot be
 * arranged the wrong way round: `onBootNotificationResult` emits the
 * `boot_notification` event and calls `startHeartbeat(csmsInterval)` in the
 * same synchronous frame, and this reapplication is issued from a different
 * process, so it can only ever land afterwards.
 */
/**
 * How long observed accepted boots are gathered before one `start_heartbeat`
 * is issued per charge point.
 *
 * `boot_notification` fires once per boot, so a single boot has nothing to
 * collapse; the window keeps any repeated event for one charge point from
 * becoming repeated RPCs, at the cost of one timer per reconnect wave.
 *
 * **Any window is correct, which is why one this coarse is safe.** Every
 * observed event is emitted in the same synchronous frame as the
 * `startHeartbeat(csmsInterval)` it announces, so that call has run on the
 * daemon before any RPC this process sends can be handled, and an RPC issued
 * strictly *after* the last event of a window overwrites every CSMS interval
 * that window saw. Collapsing therefore
 * cannot lose a boot; it can only merge boots that are already covered.
 *
 * The value is chosen to sit between two numbers that are four orders of
 * magnitude apart: events emitted in one synchronous frame are microseconds
 * apart, and the fastest a charge point can boot *again* is a socket close plus
 * `OCPPWebSocket`'s 1s first reconnect backoff plus a connect and a
 * BootNotification round trip. Anything from a microsecond to several hundred
 * milliseconds separates them equally well; 50ms is far enough above
 * scheduling jitter to be deterministic and far enough below 1s that a genuine
 * reconnect is never merged into the boot before it.
 */
export const BOOT_COALESCE_MS = 50;

export interface HeartbeatOverrideDeps {
  /** Whether `cpId` belongs to this run — usually `cleanupIds.has`. */
  readonly owns: (cpId: string) => boolean;
  /** Issue one `start_heartbeat` at the configured interval. */
  readonly apply: (cpId: string) => Promise<void>;
  /** Run `flush` once, after {@link BOOT_COALESCE_MS}. Injected so the
   *  collapse can be tested without a real clock; defaults to `setTimeout`.
   *  Must return a canceller, so a teardown does not leave a timer holding the
   *  process open. */
  readonly scheduleFlush?: (flush: () => void) => () => void;
}

export class HeartbeatOverride {
  private readonly inFlight = new Set<string>();
  /** Charge points that booted again while their reapplication was in flight
   *  and therefore still owe one. */
  private readonly dirty = new Set<string>();
  /** Charge points whose boot has been observed but whose RPC has not been
   *  issued yet — the coalescing window. */
  private readonly waiting = new Set<string>();
  private cancelFlush: (() => void) | null = null;
  private readonly pending = new Set<Promise<void>>();
  private observed = 0;
  private issued = 0;
  private applied = 0;
  private failed = 0;
  private closed = false;

  constructor(private readonly deps: HeartbeatOverrideDeps) {}

  private schedule(flush: () => void): () => void {
    if (this.deps.scheduleFlush) return this.deps.scheduleFlush(flush);
    const timer = setTimeout(flush, BOOT_COALESCE_MS);
    return () => clearTimeout(timer);
  }

  /** Called for every observed accepted boot. Cheap and idempotent-ish: a
   *  charge point that is not this run's, or a run that has closed, is
   *  ignored. */
  noteBootAccepted(cpId: string): void {
    if (this.closed) return;
    if (!this.deps.owns(cpId)) return;
    this.observed++;
    this.waiting.add(cpId);
    // One timer for the whole window, not one per charge point: a reconnect
    // wave is then a single flush issuing one RPC per charge point, rather
    // than a timer per charge point all firing at once.
    if (this.cancelFlush !== null) return;
    this.cancelFlush = this.schedule(() => this.flush());
  }

  private flush(): void {
    this.cancelFlush = null;
    const due = [...this.waiting];
    this.waiting.clear();
    if (this.closed) return;
    for (const cpId of due) {
      // An RPC already travelling for this charge point cannot be the answer
      // to a boot observed after it was issued — the daemon may run that RPC's
      // handler *before* the later boot's frame — so that one is owed, not
      // merged. Only boots inside one window collapse.
      if (this.inFlight.has(cpId)) this.dirty.add(cpId);
      else this.issue(cpId);
    }
  }

  private issue(cpId: string): void {
    this.inFlight.add(cpId);
    this.issued++;
    const work: Promise<void> = this.deps
      .apply(cpId)
      .then(
        () => {
          this.applied++;
        },
        () => {
          this.failed++;
        },
      )
      .finally(() => {
        this.pending.delete(work);
        this.inFlight.delete(cpId);
        // Re-issued rather than dropped: see property 1 above.
        if (this.dirty.delete(cpId) && !this.closed) this.issue(cpId);
      });
    this.pending.add(work);
  }

  /** Accepted-boot events observed for this run's charge points — one per
   *  accepted boot, before coalescing. Reported beside {@link rpcsIssued} so a
   *  result file states the perturbation this mechanism cost rather than
   *  leaving it to be inferred. */
  bootsObserved(): number {
    return this.observed;
  }

  /** `start_heartbeat` calls actually put on the control plane. */
  rpcsIssued(): number {
    return this.issued;
  }

  /** Reapplications that came back acked. */
  reapplied(): number {
    return this.applied;
  }

  /** Reapplications whose RPC failed. Non-zero means some charge point may be
   *  heartbeating at the CSMS's interval rather than the flag's. */
  failures(): number {
    return this.failed;
  }

  /** Reapplications still travelling. */
  inFlightCount(): number {
    return this.pending.size;
  }

  /** Resolve once nothing is in flight. Re-checked in a loop because settling
   *  one RPC can issue another (the dirty path). */
  async idle(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.all([...this.pending]).catch(() => undefined);
    }
  }

  /** Stop issuing. Teardown deletes these charge points next, and an RPC
   *  issued after that races the delete for no benefit. The coalescing timer
   *  is cancelled rather than left to fire: an armed `setTimeout` keeps the
   *  process alive, and "the process never exits" is the defect class this
   *  tool's smoke test exists for. */
  close(): void {
    this.closed = true;
    this.dirty.clear();
    this.waiting.clear();
    this.cancelFlush?.();
    this.cancelFlush = null;
  }
}
