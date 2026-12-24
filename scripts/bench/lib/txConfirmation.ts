import { type StartWaitBudget, redactUrlUserinfo } from "./flags.ts";

// ---------------------------------------------------------------------------
// Transaction-start confirmation, minus the socket.
//
// The socket wiring lives in fleet-bench.ts (this file stays dependency-free so
// it can be unit-tested without a daemon). What lives here is the part with the
// invariants: which cycle is waiting for which charge point, what happens when
// the event stream goes away, and how a run learns to stop.
// ---------------------------------------------------------------------------

/** Thrown when a run cannot go on. Distinct from `BenchValidationError`, which
 *  is a flag problem caught before anything is created. */
export class BenchAbortError extends Error {}

/**
 * Tracks which charge points are waiting for their transaction to start.
 *
 * Two things it must get right, both of them ways a benchmark can quietly stop
 * measuring what it says it measures:
 *
 * 1. A waiter is armed **before** the `start_transaction` RPC is emitted. The
 *    confirmation and the RPC ack travel on different sockets and nothing
 *    orders them, so arming afterwards would drop the event of every fast CSMS.
 * 2. Once the event stream is **lost** the tracker goes unavailable, and every
 *    later `arm` resolves `false` at once instead of burning its full timeout.
 *    Waiting it out doubled a transaction's occupancy — one hold spent waiting
 *    for a confirmation that could never arrive, then the real hold — and
 *    collapsed the rest period, so later rows carried roughly twice the
 *    intended load under the label of the configured one.
 *
 * {@link lost} is the run's own abort signal; a caller races its long waits
 * against it so the sweep stops and says why rather than printing rows whose
 * load is no longer the row's.
 */
export interface TransactionStartOutcome {
  /** Whether the transaction was observed to start at all. */
  readonly started: boolean;
  /** The CSMS-assigned transaction id, when one was waited for and arrived.
   *  `0` means the local start was seen but the id is still the placeholder;
   *  `null` means nothing was confirmed. */
  readonly transactionId: number | null;
  /** When the transaction began *locally*, from the placeholder emission.
   *
   *  The hold is measured from here, never from when the id was confirmed.
   *  Starting the hold timer after the assigned id arrived added the whole
   *  `StartTransaction.conf` latency to every transaction's on-time — near the
   *  knee, seconds on top of a configured one-second hold — so the duty cycle
   *  stopped matching the configuration and the active-axis numbers described
   *  a load nobody asked for. `null` when no local start was seen. */
  readonly localStartAtMs: number | null;
}

/**
 * Which emission this waiter is expecting next.
 *
 * **Explicit, rather than inferred from the id's value.** The daemon emits
 * `transaction_started` twice per 1.6 transaction — once locally, once when
 * `StartTransaction.conf` supplies the assigned id — and this used to tell
 * them apart by testing `transactionId === 0`. That is wrong on the protocol:
 * OCPP 1.6's `transactionId` is schema-valid for any integer, zero included,
 * so a CSMS that assigns 0 was never recognised and its charge point was
 * retired after the full timeout despite a valid confirmation. The phase is
 * the run's own state and owes nothing to the number on the wire.
 */
type StartPhase = "awaiting-local-start" | "awaiting-assigned-id";

interface StartWaiter {
  settle(outcome: TransactionStartOutcome): void;
  /** `Date.now()` at the local start emission, or `null` before it. */
  localStartAtMs: number | null;
  /** Which emission is expected next. Ordering, not value, separates them. */
  phase: StartPhase;
  /** The phase's own timer. Replaced — never merely re-read — when the local
   *  start moves the waiter into its second phase, so the assigned-id budget
   *  is spent from that instant rather than from whatever the first phase
   *  left over. */
  timer: ReturnType<typeof setTimeout>;
  /** What that timer runs. Held so the second phase can re-arm the same
   *  expiry rather than duplicate it. */
  expire: () => void;
  /** The two phases' deadlines. `assignedIdMs === null` means this cycle
   *  settles on the local start. */
  readonly budget: StartWaitBudget;
}

/** Nothing was observed: no local start, no id. */
const UNCONFIRMED: TransactionStartOutcome = {
  started: false,
  transactionId: null,
  localStartAtMs: null,
};

export class TransactionStarts {
  private readonly waiters = new Map<string, StartWaiter>();
  private available = true;
  private readonly lostSignal: Promise<never>;
  private failLost: (err: Error) => void = () => {};

  constructor() {
    this.lostSignal = new Promise<never>((_resolve, reject) => {
      this.failLost = reject;
    });
    // Nothing may be racing the signal at the instant it rejects — a drop
    // between two of the caller's waits — and an unobserved rejection is an
    // unhandled-rejection crash whose message is not the one the operator
    // needs to read.
    this.lostSignal.catch(() => {});
  }

  /** Whether confirmations can still arrive. */
  get isAvailable(): boolean {
    return this.available;
  }

  /**
   * Arm a waiter for `cpId`, to be settled by {@link confirm}.
   *
   * `budget.assignedIdMs` is what reconciles two requirements that pull
   * against each other. OCPP 1.6 emits `transaction_started` **twice**: once
   * when the transaction begins locally, carrying the placeholder id `0`, and
   * again when `StartTransaction.conf` supplies the CSMS-assigned id.
   *
   * - A late conf from the *previous* cycle must not confirm this one. Taking
   *   only the first emission satisfied that.
   * - But the stop must not fire while the id is still `0`.
   *   `OCPPMessageHandler.sendStopTransaction` snapshots the id immediately,
   *   so stopping early sends the placeholder and produces CALLERRORs and
   *   corrupted connector state — worst near the latency knee, where a conf
   *   routinely outlasts a hold.
   *
   * Binding the waiter to its own cycle satisfies both. A non-zero id is
   * accepted only once this waiter has seen its own local start, so a
   * straggling conf from an earlier cycle is ignored rather than mistaken for
   * this one's; and the wait then continues to the assigned id rather than
   * stopping at the placeholder.
   *
   * `budget.assignedIdMs` is `null` where no assigned id is coming — OCPP 2.x
   * never sets the numeric id, so waiting for one there would time out every
   * cycle and stretch the cadence for nothing.
   *
   * **Each phase gets its own clock.** `budget.localStartMs` runs from this
   * call, which is before the `start_transaction` RPC is offered, so it has to
   * cover that RPC's admission; `budget.assignedIdMs` is started fresh by
   * {@link confirm} when the local start lands. One shared budget meant an
   * admission that took its full deadline left nothing for the confirmation,
   * and the healthy confirmation that followed was reported as a failure.
   */
  arm(cpId: string, budget: StartWaitBudget): Promise<TransactionStartOutcome> {
    if (!this.available) {
      return Promise.resolve(UNCONFIRMED);
    }
    return new Promise<TransactionStartOutcome>((resolve) => {
      const expire = (): void => {
        if (this.waiters.get(cpId) === waiter) this.waiters.delete(cpId);
        // A local start seen but no id is still a start — report it, so the
        // caller can tell "never started" from "started, id never assigned".
        // The two need different handling: the second leaves a conf that may
        // still arrive, the first leaves nothing behind.
        resolve(
          waiter.phase === "awaiting-assigned-id"
            ? {
                started: true,
                // Started, but no assigned id arrived. `null` says exactly
                // that, where 0 could not: 0 is a legal assignment.
                transactionId: null,
                localStartAtMs: waiter.localStartAtMs,
              }
            : UNCONFIRMED,
        );
      };
      const waiter: StartWaiter = {
        phase: "awaiting-local-start",
        localStartAtMs: null,
        budget,
        expire,
        timer: setTimeout(expire, budget.localStartMs),
        settle: (outcome) => {
          clearTimeout(waiter.timer);
          resolve(outcome);
        },
      };
      // One connector per benchmarked charge point and one cycle at a time, so
      // a second armed waiter for the same id can only be a bug; drop the older
      // one rather than leaking it.
      this.waiters.get(cpId)?.settle(UNCONFIRMED);
      this.waiters.set(cpId, waiter);
    });
  }

  /**
   * One `transaction_started` event for `cpId`, carrying whatever id it had.
   *
   * `transactionId === 0` is the local start; anything else is the assigned id
   * arriving with `StartTransaction.conf`. An unknown charge point is ignored —
   * a confirmation with no waiter is a normal race, not an error.
   */
  confirm(cpId: string, transactionId: number, nowMs = Date.now()): void {
    const waiter = this.waiters.get(cpId);
    if (!waiter) return;

    if (waiter.phase === "awaiting-local-start") {
      // The first emission after arming is this cycle's local start, whatever
      // id it carries. A straggler from an earlier cycle cannot be it: a
      // second emission only exists after a confirmation timeout, and a cycle
      // that timed out retires its charge point, so no later waiter is ever
      // armed for it (see `TransactionStartOutcome` and the retirement path in
      // `fleet-bench.ts`).
      waiter.localStartAtMs = nowMs;
      if (waiter.budget.assignedIdMs === null) {
        this.waiters.delete(cpId);
        waiter.settle({
          started: true,
          transactionId,
          localStartAtMs: nowMs,
        });
        return;
      }
      waiter.phase = "awaiting-assigned-id";
      // Restart the clock here, rather than let the first phase's remainder
      // stand in for the second phase's budget. The first phase has to cover
      // the `start_transaction` RPC's admission, and under the pressure this
      // benchmark exists to find that can consume nearly all of it — leaving a
      // confirmation that arrives well inside its own documented allowance to
      // be reported as never having arrived, and its charge point retired.
      clearTimeout(waiter.timer);
      waiter.timer = setTimeout(waiter.expire, waiter.budget.assignedIdMs);
      return;
    }

    // The second emission is `StartTransaction.conf`'s assigned id. Accepted
    // whatever its value — zero is a legal assignment, and testing for it was
    // what made a CSMS assigning 0 unrecognisable.
    //
    // A CSMS that assigns `transactionId: 0` is recognised too. Until #328
    // the daemon suppressed this second emission for that one value, so the
    // wait timed out and the charge point was retired despite a valid
    // confirmation; `CLIChargePointService` now re-emits `transaction_started`
    // with whatever id the CSMS assigned, and this order-based reading needs
    // nothing further.
    this.waiters.delete(cpId);
    waiter.settle({
      started: true,
      transactionId,
      localStartAtMs: waiter.localStartAtMs,
    });
  }

  /** The event stream is gone and cannot come back. Idempotent. */
  lose(reason: string): void {
    if (!this.available) return;
    this.available = false;
    this.failAll();
    this.failLost(new BenchAbortError(reason));
  }

  /** Shut down deliberately, at the end of a run. Never signals {@link lost}:
   *  a run that finished is not a run that was aborted. */
  close(): void {
    this.available = false;
    this.failAll();
  }

  /** `promise`, but rejecting with {@link BenchAbortError} the moment the
   *  event stream is lost. */
  lost<T>(promise: Promise<T>): Promise<T> {
    return Promise.race([promise, this.lostSignal]);
  }

  private failAll(): void {
    for (const waiter of this.waiters.values()) waiter.settle(UNCONFIRMED);
    this.waiters.clear();
  }
}

/**
 * Delay before a charge point's *first* transaction cycle, so that its phase
 * is measured from a **run-wide epoch** rather than from whenever its own
 * cohort finished arming.
 *
 * Global indices fixed *which* fraction of the period each charge point gets;
 * they did nothing about what that fraction is measured from. The load is
 * armed once per sweep step, and creation, settling and heartbeat arming all
 * take variable time, so each cohort's offsets used to be rotated by an
 * arbitrary amount relative to the cohorts already cycling. Two charge points
 * with well-separated indices could still collide in wall-clock phase, which
 * is the artificial-knee failure the stagger exists to prevent, reached by
 * another route.
 *
 * Rebasing modulo the period fixes the origin as well as the sequence: index
 * `i` means the same instant whichever step created it. The result is always
 * in `[0, periodMs)` — the next occurrence of that phase on the run-wide grid.
 */
export function firstCycleDelayMs(
  phaseMs: number,
  elapsedSinceEpochMs: number,
  periodMs: number,
): number {
  if (periodMs <= 0) return Math.max(0, phaseMs);
  const delay = (phaseMs - elapsedSinceEpochMs) % periodMs;
  return delay < 0 ? delay + periodMs : delay;
}

/** Hosts that mean "this machine". `URL.hostname` keeps IPv6 literals in
 *  brackets, hence both spellings of the loopback address. */
const LOOPBACK_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "[::1]",
  "0.0.0.0",
]);

/** Whether `--daemon-url` names a daemon on the machine running this script.
 *  A URL that will not parse is treated as remote: over-claiming that the
 *  hardware below belongs to the daemon is the failure worth avoiding. */
export function daemonIsLocal(daemonUrl: string): boolean {
  try {
    const host = new URL(daemonUrl).hostname.toLowerCase();
    return LOOPBACK_HOSTS.has(host) || host.startsWith("127.");
  } catch {
    return false;
  }
}

export interface MachineFacts {
  readonly daemonUrl: string;
  readonly cpuModel: string;
  readonly cores: number;
  readonly memGb: string;
  readonly platform: string;
  readonly arch: string;
  readonly bunVersion: string;
  readonly daemonVersion: string;
}

/**
 * The hardware block a run reports, honest about **whose** hardware it is.
 *
 * `os.cpus()`, `os.totalmem()` and `Bun.version` describe the process running
 * this script. With `--daemon-url` pointing at another host that is not the
 * machine under test, and labelling it `machine:` made a recorded ceiling
 * name the wrong hardware. Since the README's whole contract is that a
 * published number names the machine it was measured on, a wrong attribution
 * is worse than a missing one: it is quotable and false. So a remote run says
 * plainly that the daemon host is unknown rather than presenting the runner
 * as it.
 */
export function machineReport(facts: MachineFacts): string {
  const hardware = `${facts.cpuModel} (${facts.cores} cores), ${facts.memGb} GiB RAM, ${facts.platform}/${facts.arch}`;
  const versions = `bun: ${facts.bunVersion}, daemon: ${facts.daemonVersion}`;
  if (daemonIsLocal(facts.daemonUrl)) {
    return [
      `machine (daemon host, and this runner): ${hardware}`,
      versions,
    ].join("\n");
  }
  let host = redactUrlUserinfo(facts.daemonUrl);
  try {
    // `URL.host` already excludes userinfo; the redaction covers the fallback,
    // since this block is printed to stderr and stderr reaches CI logs.
    host = new URL(facts.daemonUrl).host;
  } catch {
    // Keep the (redacted) raw string; it is only quoted back at the operator.
  }
  return [
    `benchmark client, NOT the daemon host: ${hardware}`,
    versions,
    `daemon host: UNKNOWN — --daemon-url points at ${host}, so the hardware ` +
      `above is this runner's and says nothing about the machine under test. ` +
      `Record the daemon host's CPU/RAM/OS by hand before publishing a ceiling.`,
  ].join("\n");
}

/** What `cp.create_many` answers: a partial batch is a normal result, so both
 *  lists matter. */
export interface CreateManyAck {
  readonly created: readonly string[];
  readonly failed: readonly {
    readonly cpId: string;
    /** Carried for the operator's benefit only. The decision below turns on
     *  the ack naming the id at all, never on why. */
    readonly reason?: string;
  }[];
}

/**
 * Which of a batch's offered ids the run may still delete at teardown.
 *
 * The two cases are genuinely different and were wrongly treated alike:
 *
 * - **`ack === null` — indeterminate.** The RPC hit its deadline or lost its
 *   connection. The daemon was never told to stop, so it may hold charge
 *   points whose ids never reached this process. Every offered id stays: an
 *   id we did not create answers `not_found` on delete, which cleanup already
 *   counts as success, so over-listing costs nothing while under-listing
 *   leaves charge points the next run's preflight refuses.
 *
 * - **An ack naming failures — determinate.** Now we *know*. A `failed` entry
 *   means the daemon did not register that charge point: `createOneCp` throws
 *   before creating anything on an id collision, and the blueprint-defaults
 *   path rolls the charge point back with `removeChargePoint` before reporting
 *   it. Keeping such an id was **destructive**: under `--allow-existing`, a
 *   pre-existing charge point already holding an offered id like
 *   `BENCH000001` is reported as failed *because it already exists*, and
 *   deleting it at teardown destroys a fleet this run never created.
 *
 * The asymmetry is deliberate. Keeping an id we did not create risks a leak,
 * which is recoverable — the preflight refuses the daemon and an operator
 * deletes it. Deleting a charge point we did not create is not recoverable.
 * So an id leaves this set only on positive evidence that it was never ours,
 * and the one sliver where that evidence could be wrong (a rollback whose own
 * `removeChargePoint` failed) is left to leak rather than to delete.
 *
 * Ids the daemon reports as created but this run did not predict are added:
 * cleanup must cover them, and their appearance means `benchCpId` has drifted
 * from the daemon's own `expandIdPattern`.
 */
export function cleanupIdsAfterBatch(
  offered: readonly string[],
  ack: CreateManyAck | null,
): string[] {
  if (ack === null) return [...offered];
  const notOurs = new Set(ack.failed.map((f) => f.cpId));
  const keep = offered.filter((id) => !notOurs.has(id));
  const predicted = new Set(offered);
  for (const id of ack.created) {
    // A created id is ours whatever we predicted — and `notOurs` must never
    // veto it, since "created" is the stronger evidence.
    if (!predicted.has(id)) keep.push(id);
  }
  return keep;
}

/** Ids `cp.create_many` reported creating that this run never offered — proof
 *  that {@link benchCpId} and the daemon's `expandIdPattern` disagree. */
export function unpredictedCreatedIds(
  offered: readonly string[],
  created: readonly string[],
): string[] {
  const predicted = new Set(offered);
  return created.filter((id) => !predicted.has(id));
}

/** RPC error codes the daemon returns as a bare code, with no message behind
 *  them: `createFailureReason` falls back to `err.code` when the failure
 *  carries no text. */
const BARE_RPC_CODES = new Set([
  "invalid_params",
  "not_found",
  "internal",
  "timeout",
  "rate_limited",
  "unauthorized",
]);

/**
 * An extra sentence for a `cp.create_many` failure whose reason is a bare
 * error code.
 *
 * `createFailureReason` in `apps/cli/src/server/socketServer.ts` answers
 * `err.message || err.code`, and the already-exists collision carries no
 * message — so the operator sees `invalid_params` and nothing else. That code
 * covers several unrelated causes, and after a run that also printed "this run
 * did not create it" the bare code reads like a collision even when it was a
 * bad `--csms-url` or `--ocpp-version`. Naming the candidates is the
 * difference between a line that diagnoses and a line that misleads.
 *
 * Returns `""` when the daemon gave real text, which needs no help.
 */
export function createFailureHint(reason: string): string {
  if (!BARE_RPC_CODES.has(reason.trim())) return "";
  return (
    ` — the daemon gave no detail beyond "${reason.trim()}", which covers an id` +
    ` that already exists on it, a --csms-url it rejects, and an --ocpp-version` +
    ` it will not create; check the daemon's own log to tell them apart`
  );
}
