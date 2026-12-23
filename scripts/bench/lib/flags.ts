import {
  OCPP_1_6,
  SUPPORTED_OCPP_VERSIONS,
  isSoapVersion,
  type OcppVersion,
} from "../../../packages/core/src/cp/domain/types/OcppVersion.ts";
import type { TransactionStartOutcome } from "./txConfirmation.ts";

/** Fleet sizes above this are almost certainly a typo, not a plan — the
 *  daemon enforces no hard cap on registered charge points, but this script
 *  does, an order of magnitude past `CP_CREATE_MANY_MAX` (200) and far past
 *  anything a CI fleet asks for. Raise it deliberately, not by accident. */
export const MAX_FLEET_SIZE = 2000;

/** How many N values one sweep may cover. Each point costs a full settle +
 *  measurement window, so an unbounded list turns a typo into an hours-long
 *  run. */
export const MAX_SWEEP_POINTS = 20;

export const MIN_DURATION_SEC = 5;
export const MAX_DURATION_SEC = 3600;
export const MIN_INTERVAL_SEC = 1;
export const MAX_INTERVAL_SEC = 3600;
export const MIN_SETTLE_TIMEOUT_SEC = 1;
export const MAX_SETTLE_TIMEOUT_SEC = 600;
/** Bytes/characters, matching the caps `STR_64K`/`STR_1K`-shaped fields use
 *  elsewhere in the control plane (`packages/contracts/src/limits.ts`) — a URL is
 *  identifier-shaped, not a payload, so 2048 is generous. */
export const MAX_URL_LENGTH = 2048;

/** `OCPPMessageHandler.SERIAL_CALL_TIMEOUT_MS`, in seconds: how long after a
 *  CALL its watchdog fires and `ocppcp_ocpp_call_timeouts_total` increments.
 *  Every timeout in a scrape delta therefore belongs to a CALL sent one
 *  watchdog interval earlier, which is what {@link recommendedWarmupSec}
 *  exists to keep inside the step being measured. */
export const CALL_WATCHDOG_SEC = 30;

/** Upper bound on `--warmup`. One watchdog interval past the longest
 *  transaction period, so the computed default is always expressible. */
export const MAX_WARMUP_SEC = MAX_INTERVAL_SEC + CALL_WATCHDOG_SEC;

/** The OCPP versions this benchmark can drive.
 *
 *  OCPP-J only, and for the same reason `--csms-url` takes only `ws(s)://`:
 *  `ocppcp_ocpp_call_duration_seconds` is derived from the JSON frames the
 *  WebSocket transport logs, and a SOAP exchange carries no message id to
 *  correlate a response back with — a SOAP fleet would report an empty
 *  latency table. Derived from `SUPPORTED_OCPP_VERSIONS` rather than
 *  restated, so a version added to the simulator is not silently missing
 *  here. */
export const BENCH_OCPP_VERSIONS: readonly OcppVersion[] =
  SUPPORTED_OCPP_VERSIONS.filter((v) => !isSoapVersion(v));

/** Prefix shared by every charge point this tool has ever created. Used to
 *  recognise leftovers from an earlier run, which is the one thing a run id
 *  cannot do for itself. */
export const BENCH_ID_ROOT = "BENCH";

/**
 * A fresh run id: `<base36 ms>-<4 random base36>`.
 *
 * **This is the primary defence against deleting somebody else's charge
 * points**, and it is a stronger one than reasoning about acks correctly.
 * Every run creates its charge points under ids no other run can have offered,
 * so a pre-existing charge point *cannot* collide with an id this run offers,
 * and "the benchmark deleted something it did not create" stops being a case
 * that has to be got right and becomes one that cannot arise. The cleanup
 * bookkeeping in {@link cleanupIdsAfterBatch} stays honest as a second line,
 * not as the only one.
 *
 * Randomness here is *identity*, not behaviour: it names charge points and
 * never influences the traffic pattern, so the project's "seeded and
 * replayable" rule is untouched — the stagger, the cycle and every other
 * observable remain deterministic. The value is printed on stderr and recorded
 * in `--out` so a leftover fleet can always be traced back to the run that
 * made it. The timestamp keeps ids sorting in run order; the random tail
 * covers two runs starting in the same millisecond.
 */
export function newRunId(
  nowMs: number,
  random: () => number = Math.random,
): string {
  const stamp = Math.floor(nowMs).toString(36);
  let tail = "";
  for (let i = 0; i < 4; i++) {
    tail += Math.floor(random() * 36)
      .toString(36)
      .slice(-1);
  }
  return `${stamp}-${tail}`;
}

/** The `idPattern` a run creates its charge points under, e.g.
 *  `BENCH-m1a2b3c-9f2x-{n:06}`.
 *
 *  The run id sits in the pattern rather than being appended after the index
 *  so that the daemon's own `expandIdPattern` produces exactly what
 *  {@link benchCpId} predicts — the run must be able to name the ids of a
 *  batch whose `cp.create_many` never answered, since an RPC deadline can
 *  reject the call *after* the daemon created the charge points. */
export function benchIdPattern(runId: string): string {
  return `${BENCH_ID_ROOT}-${runId}-{n:06}`;
}

/** Expand {@link benchIdPattern} for one index.
 *
 *  A deliberate local copy of what `expandIdPattern` in
 *  `packages/contracts/src/methods.ts` does for this one pattern: importing that module
 *  would pull zod and the whole protocol graph into a bench project whose
 *  point is to be dependency-free. The authority is still the daemon, so
 *  `growFleet` compares every answered batch's real ids against the predicted
 *  ones and says so loudly if they ever diverge. */
export function benchCpId(runId: string, index: number): string {
  return `${BENCH_ID_ROOT}-${runId}-${String(index).padStart(6, "0")}`;
}

/**
 * The longest idTag this tool will mint. OCPP 1.6's `IdToken` is a
 * `CiString20Type`, so 20 characters is the wire limit, not a style choice.
 */
export const MAX_ID_TAG_LENGTH = 20;

/**
 * A distinct, deterministic idTag for the charge point at global index
 * `index`.
 *
 * **Every charge point presenting the same tag is a load bug, not a cosmetic
 * one.** Without this they all fell back to `DEFAULT_ID_TAG` (`123456`), and a
 * CSMS that enforces per-idTag concurrency — which is conforming behaviour —
 * answers `ConcurrentTx` to every concurrent start after the first. The
 * benchmark would then apply a fraction of the transaction load it reports,
 * which is the same failure as the pool throttle and the stagger rotation
 * arriving from outside the harness for once.
 *
 * The run-id fragment keeps two runs against one CSMS from colliding with each
 * other; the index keeps the charge points within a run apart. Both are
 * deterministic, so the traffic stays replayable.
 */
export function benchIdTag(runId: string, index: number): string {
  const tail = runId.replace(/[^0-9a-z]/gi, "").slice(-6);
  return `BT${tail}${String(index).padStart(6, "0")}`.slice(
    0,
    MAX_ID_TAG_LENGTH,
  );
}

/** Control-plane RPC budget per pooled socket, per second.
 *
 *  Kept under the daemon's `RPC_RATE_PER_SEC` (100), which `socketServer`
 *  meters **per connection** (`SocketRpcState.tokens`), so the pool's total
 *  budget grows with the socket count rather than being shared. This script's
 *  own control-plane traffic must never get itself rate-limited or be mistaken
 *  for the thing being measured. */
export const RPC_RATE_PER_SOCKET = 80;

/** Hard cap on pooled control-plane sockets. Ten connections is already an
 *  unusual client; past it the bench is a load generator against the control
 *  plane rather than a measurement of the OCPP wire. */
export const MAX_SOCKETS = 10;

/** Charge points per socket, before the required RPC rate is taken into
 *  account. See {@link socketPoolSize}. */
export const CPS_PER_SOCKET = 200;

/** Fraction of the pool's nominal RPC budget the transaction load may claim.
 *
 *  Not a fudge factor: a token bucket driven at exactly its refill rate is a
 *  queue at utilisation 1, where every scheduling jitter is absorbed by a
 *  backlog that never drains — the cycle period would drift past
 *  `--tx-interval` and keep drifting, which is the same silent under-load this
 *  ceiling exists to prevent. The remaining fifth also covers the step's own
 *  `start_heartbeat` arming, the reapplication of that interval after each
 *  accepted boot (see {@link HeartbeatOverride}) and the end-of-run
 *  `cp.delete` sweep, which all share the same buckets.
 *
 *  That sharing is also the bound on how much the reapplication can perturb a
 *  measurement. The buckets cap *total* control-plane traffic at
 *  {@link sustainableRpcPerSec}, whatever else is happening, so a reconnect
 *  wave cannot make the benchmark offer more load than the ceiling the sweep
 *  was already validated against — at worst it spends this fifth, and on the
 *  idle axis (where {@link requiredRpcPerSec} is zero) there is nothing for it
 *  to compete with at all. */
export const RPC_HEADROOM = 0.8;

/** How long a transaction is held open, and how long the connector then rests
 *  before the next cycle — the `holdMs` in `fleet-bench.ts`'s `cycle`, in
 *  seconds. Floored at 1s so a 1s `--tx-interval` does not degenerate into a
 *  start and stop in the same tick. */
export function holdSec(txIntervalSec: number): number {
  return Math.max(1, txIntervalSec / 2);
}

/** One charge point's start-to-next-start period, in seconds: a hold plus a
 *  rest. Equal to `--tx-interval` for every interval of 2s or more, and 2s
 *  below that — which is why it, and not the raw flag, is what the required
 *  RPC rate is computed from. */
export function cyclePeriodSec(txIntervalSec: number): number {
  return 2 * holdSec(txIntervalSec);
}

/** Sustained control-plane RPC rate the active axis demands: two calls
 *  (`start_transaction`, `stop_transaction`) per charge point per cycle.
 *  Zero on the idle axis, where the daemon's own timers drive the heartbeats
 *  and the bench issues nothing after arming. */
export function requiredRpcPerSec(n: number, txIntervalSec: number): number {
  if (txIntervalSec <= 0 || n <= 0) return 0;
  return (2 * n) / cyclePeriodSec(txIntervalSec);
}

/** What a pool of `sockets` sockets may sustain, headroom applied. */
export function sustainableRpcPerSec(sockets: number): number {
  return sockets * RPC_RATE_PER_SOCKET * RPC_HEADROOM;
}

/** How many control-plane sockets a run needs: enough for the fleet size *and*
 *  enough for the transaction rate.
 *
 *  Sizing on the fleet alone is what let the pool throttle the load below what
 *  was asked for: 200 charge points fit on one socket, but at
 *  `--tx-interval 2` they demand 200 RPC/s and one socket allows 64, so the
 *  bench applied a third of the configured load and reported the latency of
 *  that smaller load instead. */
export function socketPoolSize(maxN: number, txIntervalSec: number): number {
  const forFleet = Math.ceil(maxN / CPS_PER_SOCKET);
  const forRate = Math.ceil(
    requiredRpcPerSec(maxN, txIntervalSec) / sustainableRpcPerSec(1),
  );
  return Math.min(MAX_SOCKETS, Math.max(1, forFleet, forRate));
}

/** The largest fleet the full socket pool can drive at this `--tx-interval`.
 *  Quoted in the rejection message and in the README's ceiling. */
export function maxSustainableFleet(txIntervalSec: number): number {
  return Math.floor(
    (sustainableRpcPerSec(MAX_SOCKETS) * cyclePeriodSec(txIntervalSec)) / 2,
  );
}

/** The smallest `--tx-interval` at which the full pool can drive `n` charge
 *  points. Integer, because the flag is one. */
export function minSustainableTxIntervalSec(n: number): number {
  return Math.max(2, Math.ceil((2 * n) / sustainableRpcPerSec(MAX_SOCKETS)));
}

/** How long a step should hold the new fleet size and its load before the
 *  `before` scrape: the transaction stagger ramp (one `--tx-interval`, 0 on
 *  the idle axis) plus one CALL watchdog interval.
 *
 *  Without it a step's `timeouts` delta is not the step's: the watchdog fires
 *  {@link CALL_WATCHDOG_SEC} after the CALL, so the delta between the two
 *  scrapes bracketing a window counts expirations for calls issued before the
 *  window opened — during the previous step, or during this step's boot and
 *  ramp. That moved the first non-zero timeout to a larger N than the one
 *  that actually produced it, and finding that N is the whole point. */
export function recommendedWarmupSec(txIntervalSec: number): number {
  // The ramp is one *cycle period*, not one raw `--tx-interval`: they differ at
  // `--tx-interval 1`, where a hold is floored at 1s and the real period is 2s
  // — the same "the flag is not the period" slip that made the pool ceiling
  // overstate its requirement. The idle axis has no cycle and so no ramp,
  // which is why the period is asked for only when there is one: `holdSec`'s
  // 1s floor would otherwise invent a 2s ramp for a fleet that never starts a
  // transaction.
  const rampSec = txIntervalSec > 0 ? cyclePeriodSec(txIntervalSec) : 0;
  return Math.min(MAX_WARMUP_SEC, CALL_WATCHDOG_SEC + rampSec);
}

/**
 * The van der Corput sequence in base 2: `0, ½, ¼, ¾, ⅛, ⅝, ⅜, ⅞, …`.
 *
 * Its defining property is the one a fleet that **grows in place** needs:
 * *every prefix* is near-uniform over `[0, 1)`, not just the whole sequence.
 * A charge point's phase can therefore be fixed once, from its global index,
 * and stay correct as the fleet grows around it — no cohort has to be
 * re-phased, and no cohort has to know how large the fleet will end up.
 */
export function radicalInverseBase2(index: number): number {
  let remaining = Math.floor(Math.abs(index));
  let denominator = 1;
  let result = 0;
  while (remaining > 0) {
    denominator *= 2;
    result += (remaining % 2) / denominator;
    remaining = Math.floor(remaining / 2);
  }
  return result;
}

/**
 * Transaction-cycle start offsets for the charge points at global fleet
 * indices `startIndex .. startIndex + count - 1`, spread across one cycle
 * period. Deterministic, never random.
 *
 * **Global indices, not per-cohort ones.** The fleet is grown in place, so
 * `armLoad` is called once per sweep step with only that step's new charge
 * points. Spacing each cohort evenly across the period *by itself* restarted
 * the phase at 0 for every cohort: with `--counts 1,2,3` and step durations
 * that are multiples of the period, all three charge points ended up in
 * nearly the same phase — a burst, exactly what the stagger exists to prevent,
 * and a latency knee that would be an artefact of this script rather than a
 * property of the daemon. That is the worst failure available to a tool whose
 * entire output is a knee.
 *
 * Exact even spacing (`i/count`) cannot survive growth without re-phasing the
 * whole running fleet, which would mean tearing down in-flight transaction
 * timers and re-issuing `start_transaction` on connectors mid-session. The van
 * der Corput sequence buys the property that matters instead: every prefix is
 * near-uniform, so the fleet is well spread at *every* step of the sweep, with
 * a maximum gap of at most `2 / n` of a period at fleet size `n` — against the
 * `1 / n` of a perfectly even ring, and against the "all in one phase" the
 * per-cohort version produced.
 *
 * The span is the **cycle period**, not the raw `--tx-interval`: a hold is
 * floored at 1s, so at `--tx-interval 1` the period is 2s and spreading over
 * 1s would leave the fleet bunched in half the phase space.
 */
export function staggerOffsetsMs(
  startIndex: number,
  count: number,
  txIntervalSec: number,
): number[] {
  if (count <= 0) return [];
  const spanMs = txIntervalSec <= 0 ? 0 : cyclePeriodSec(txIntervalSec) * 1000;
  return Array.from(
    { length: count },
    (_, i) => radicalInverseBase2(startIndex + i) * spanMs,
  );
}

/**
 * How long `ChargePoint.authorizeAndWait` may take, in seconds — its
 * `timeoutMs` default in `packages/core/src/cp/domain/charge-point/ChargePoint.ts`.
 *
 * It **never rejects**: on timeout or disconnect it warns and resolves as
 * `"Accepted"`. So a local start is always definitively resolved within this
 * bound — either the transaction begins and `transaction_started` fires, or
 * authorization was denied and it never will.
 */
export const AUTHORIZE_WAIT_SEC = 10;

/** Slack over {@link AUTHORIZE_WAIT_SEC} for the control-plane hop, the
 *  daemon's own scheduling and the event's trip back. */
export const START_CONFIRM_MARGIN_SEC = 5;

/**
 * How long a cycle waits for its `transaction_started` before concluding the
 * start is not happening.
 *
 * Deliberately **not the hold**. `--tx-interval 2` gives a 1s hold while
 * authorization may legitimately take 10s, so a hold-length wait declared the
 * start dead while it was still pending: the stop then fired against a
 * transaction that did not exist, the next cycle began immediately, and the
 * original start landed *after* that ineffective stop — leaving a transaction
 * active, or letting its event confirm a newer cycle's waiter. The row
 * reported `unconf.tx` while the traffic had quietly stopped matching the
 * configured cadence.
 *
 * Because {@link AUTHORIZE_WAIT_SEC} bounds the domain's own resolution, a
 * start still unconfirmed after this really was denied — so a cycle that waits
 * this long has waited for a definitive answer, not merely given up early.
 */
export const START_CONFIRM_TIMEOUT_MS =
  (AUTHORIZE_WAIT_SEC + START_CONFIRM_MARGIN_SEC) * 1000;

/** The pool's whole-call RPC deadline, covering admission and acknowledgement.
 *  Mirrors `RPC_TIMEOUT_MS` in `fleet-bench.ts`, which is where the pool that
 *  enforces it lives. */
export const RPC_DEADLINE_MS = 35_000;

/**
 * How long a cycle waits for the **local start** emission, measured from the
 * moment the waiter is armed.
 *
 * **Includes the RPC's own admission, which is the whole point.** The waiter is
 * armed before `SocketPool.rpc("start_transaction", …)` is even offered a
 * token, and under the daemon and control-plane pressure this benchmark exists
 * to find that call can legitimately spend the full {@link RPC_DEADLINE_MS}
 * queueing for its token, its in-flight slot and its acknowledgement. A budget
 * of {@link START_CONFIRM_TIMEOUT_MS} alone therefore left little or none of
 * the documented authorization allowance for the transaction that had not yet
 * been asked for — so at the knee healthy starts were reported `unconf.tx`,
 * their charge points were retired, and the offered load fell for a reason
 * invisible in every column of the row. The clock has to start before the RPC
 * because the event can arrive before the ack does; so the budget has to
 * contain the RPC.
 *
 * Not re-armed from the RPC's acknowledgement, which would be the tighter
 * bound: the ack lands on a pool socket while `transaction_started` lands on
 * the watcher's socket and nothing orders those two, so an ack-triggered
 * re-arm can only ever start a clock that the event has already beaten. This
 * one is monotone instead — a larger budget can only ever *reduce* false
 * retirements, and its only cost is that a genuinely denied start is reported
 * this much later.
 */
export const LOCAL_START_TIMEOUT_MS =
  RPC_DEADLINE_MS + START_CONFIRM_TIMEOUT_MS;

/**
 * CALLs the domain is known to place ahead of `StartTransaction.req` in the
 * §4.1.1 serialization queue at the instant `transaction_started` fires.
 *
 * Two, enumerated rather than guessed: `ChargePoint.startTransaction` enqueues
 * `StatusNotification(Preparing)` *before* the transaction event by design
 * (#176), and `OCPPMessageHandler` may already hold one unrelated CALL — a
 * Heartbeat, most often — in its in-flight slot with a full watchdog left to
 * run. Both are ahead of `StartTransaction.req`, and neither exists yet as far
 * as the benchmark can see.
 *
 * **A bound in the regime where the number matters, and the right signal
 * outside it.** The queue is FIFO and unbounded, so a CSMS stalled long enough
 * to pile several heartbeats in front of `StatusNotification` can outlast the
 * budget below. But that is the regime past the knee: while CSMS latency stays
 * under `--heartbeat-interval` the serial queue does not grow, so at most one
 * heartbeat-class CALL is ahead of `Preparing` and two is a real bound. Once
 * the queue does grow, retirement *is* the correct answer — the offered load
 * genuinely fell, the `retired` column says so, and that is the knee the sweep
 * exists to find.
 */
export const SERIALIZED_AHEAD_CALLS = 2;

/**
 * How long a cycle waits for the **CSMS-assigned** transaction id, measured
 * from the local-start emission rather than from arming.
 *
 * From the local start, because that is the first instant at which the
 * `StartTransaction.req` this waits on has been enqueued at all. Timing it
 * from arming shared one budget with the admission of an RPC that had not been
 * accepted yet — the same defect as {@link LOCAL_START_TIMEOUT_MS}, one stage
 * later.
 *
 * Sized as the CALLs known to be queued ahead of it
 * ({@link SERIALIZED_AHEAD_CALLS}, each able to burn a full
 * {@link CALL_WATCHDOG_SEC}), plus `StartTransaction`'s own watchdog, plus
 * slack. The authorization wait is deliberately *not* in it: the local start
 * only fires once `authorizeAndWait` has resolved, so that stage is already
 * spent.
 *
 * Note what this bound does **not** mean. It used to be documented as "past
 * here no id is ever coming"; that is false. `handleSerialTimeout` releases
 * the serialization slot but never touches `RequestHistory`, so a
 * `StartTransaction.conf` that arrives after the watchdog is still routed to
 * `StartTransactionResultHandler` and still assigns the id. What expires here
 * is this cycle's *accounting*, not the transaction — which is why a charge
 * point retired at this bound keeps its transaction open instead of stopping
 * it with a placeholder id.
 */
export const ASSIGNED_ID_TIMEOUT_MS =
  ((SERIALIZED_AHEAD_CALLS + 1) * CALL_WATCHDOG_SEC +
    START_CONFIRM_MARGIN_SEC) *
  1000;

/**
 * What a cycle does once its start has been answered — or has run out of
 * budget without one.
 *
 * A record rather than a branch inside `cycle`, because the interesting field
 * is `stop`, and the reason it is sometimes `false` is not obvious from the
 * call site.
 */
export interface StartDisposition {
  /** Issue `stop_transaction` for what this cycle started, and go on to
   *  schedule the next cycle. The two are one decision: a charge point whose
   *  transaction is preserved is exactly the one that stops cycling, so a
   *  separate `cycle` flag would be a branch nothing could ever take. */
  readonly stop: boolean;
  /** Count this charge point as withdrawn from the offered load. */
  readonly retire: boolean;
}

/**
 * Decide what to do with a start whose outcome is now known.
 *
 * The one case that is not obvious: a 1.6 transaction that began locally but
 * whose CSMS-assigned id never arrived is **retired without being stopped**.
 * Stopping it would send the placeholder —
 * `OCPPMessageHandler.sendStopTransaction` snapshots `transaction.id`, still
 * unassigned — and `ChargePoint.stopTransaction` then clears the connector's
 * transaction synchronously. A `StartTransaction.conf` is still perfectly able
 * to arrive afterwards (`handleSerialTimeout` releases the serialization slot
 * but never evicts the `RequestHistory` entry, so the result handler still
 * runs), and it would find `Connector.transactionId`'s setter with no
 * transaction to write to and return. The placeholder stop therefore destroys
 * the only handle that could ever close the CSMS's session, and does it at
 * precisely the moment the session is most likely to be real.
 *
 * Preserving it costs a trickle, not a stream. The charge point never cycles
 * again and runs no auto-meter scheduler (`cp.create` accepts no field that
 * sets one, and the daemon constructs every charge point with
 * `autoMeterValueSetting = null`, `apps/cli/src/service.ts`). But the station
 * samples a running 1.x transaction itself every `MeterValueSampleInterval`
 * seconds (default 60, #722), so one MeterValues a minute goes out until
 * teardown. The late conf adds one `StatusNotification`: the connector moves
 * to `Charging`. All of it small, against the whole transaction cycle the
 * charge point no longer runs. Teardown's closing sweep
 * issues the stop — outside every measurement window, and late enough that the
 * conf has usually landed and the stop carries the real id.
 *
 * `transactionId === null` is what "no id was assigned" means here, and it has
 * to be: `0` is a legal OCPP 1.6 assignment and cannot carry that meaning.
 */
export function dispositionAfterStart(
  outcome: TransactionStartOutcome,
  awaitAssignedId: boolean,
): StartDisposition {
  const retire =
    awaitAssignedId && outcome.started && outcome.transactionId === null;
  return { stop: !retire, retire };
}

/**
 * The budget a single armed start works to, split by phase.
 *
 * Two independent deadlines rather than one, because the two phases wait on
 * different things and a single budget shared between them is how a healthy
 * confirmation came to be reported as a failure: whatever the first phase
 * overspent, the second no longer had.
 */
export interface StartWaitBudget {
  /** Deadline for the local-start emission, from arming. Must cover the
   *  `start_transaction` RPC's own admission — see
   *  {@link LOCAL_START_TIMEOUT_MS}. */
  readonly localStartMs: number;
  /** Deadline for the CSMS-assigned id, restarted **at** the local-start
   *  emission. `null` on the versions that assign no numeric id, where the
   *  local start is the whole answer. */
  readonly assignedIdMs: number | null;
}

/**
 * The longest a single transaction cycle may legitimately take.
 *
 * Enumerated stage by stage, because this bound has grown three times and the
 * next reader deserves to check the sum rather than trust it. A cycle awaits
 * in exactly four places:
 *
 *  1. the `start_transaction` RPC — {@link RPC_DEADLINE_MS};
 *  2. the local-start wait — `budget.localStartMs`, which *contains* stage 1
 *     because its clock starts before the RPC is offered;
 *  3. the assigned-id wait — `budget.assignedIdMs`, restarted at the local
 *     start, so it composes after stage 2 rather than sharing it;
 *  4. the hold — `holdMs`;
 *  5. the `stop_transaction` RPC — {@link RPC_DEADLINE_MS} again.
 *
 * Arming is synchronous and the next cycle is scheduled after the body
 * returns, so there is no sixth. Stage 1 is *not* added: it runs concurrently
 * with stage 2 and is bounded by it, which is exactly what
 * {@link LOCAL_START_TIMEOUT_MS} was defined to guarantee. Adding it again
 * would double-count the same 35s.
 *
 * A teardown bound that is too large only costs time when something is
 * genuinely stuck, while one that is too small loses transactions — so where
 * stages cannot be proven disjoint they are summed.
 */
export function cycleBoundMs(
  budget: StartWaitBudget,
  holdMs: number,
  rpcDeadlineMs: number = RPC_DEADLINE_MS,
): number {
  return (
    budget.localStartMs + (budget.assignedIdMs ?? 0) + holdMs + rpcDeadlineMs
  );
}

/**
 * The deadlines a run works to that the slow-path tests need to shorten.
 *
 * **Test-only, and not a flag.** Every value here is derived from the daemon's
 * own timers (the CALL watchdog, the authorization wait), so choosing a
 * different number in a real run only makes the benchmark disagree with the
 * system it measures. They exist because `fleetBench.slowpath.test-bun.ts`
 * has to drive a cycle past one stage of {@link cycleBoundMs} without waiting
 * the full 95s, and `fleet-bench.ts` runs as a subprocess, so the environment
 * is the only channel into it (#330).
 */
export interface BenchTimings {
  /** The pool's whole-call RPC deadline; {@link RPC_DEADLINE_MS} by default. */
  readonly rpcDeadlineMs: number;
  /** {@link LOCAL_START_TIMEOUT_MS} by default. */
  readonly localStartTimeoutMs: number;
  /** {@link ASSIGNED_ID_TIMEOUT_MS} by default. */
  readonly assignedIdTimeoutMs: number;
}

export const DEFAULT_BENCH_TIMINGS: BenchTimings = {
  rpcDeadlineMs: RPC_DEADLINE_MS,
  localStartTimeoutMs: LOCAL_START_TIMEOUT_MS,
  assignedIdTimeoutMs: ASSIGNED_ID_TIMEOUT_MS,
};

/** Prefix every test-only override carries. */
export const TEST_TIMING_ENV_PREFIX = "FLEET_BENCH_TEST_";

const TEST_TIMING_ENV: Readonly<Record<string, keyof BenchTimings>> = {
  [`${TEST_TIMING_ENV_PREFIX}RPC_DEADLINE_MS`]: "rpcDeadlineMs",
  [`${TEST_TIMING_ENV_PREFIX}LOCAL_START_TIMEOUT_MS`]: "localStartTimeoutMs",
  [`${TEST_TIMING_ENV_PREFIX}ASSIGNED_ID_TIMEOUT_MS`]: "assignedIdTimeoutMs",
};

/**
 * Read the test-only overrides out of an environment.
 *
 * Each value must be a positive integer number of milliseconds written in
 * plain decimal; anything else is refused rather than coerced, and so is an
 * unknown name under {@link TEST_TIMING_ENV_PREFIX} — a misspelt override
 * that was ignored would run a slow-path test at the defaults and make its
 * discriminating case vacuous. Overrides are independent: shortening the RPC
 * deadline does not re-derive the local-start timeout from it.
 *
 * `overridden` lists `NAME=value` for what was applied, so the run can say on
 * stderr that it is not running at its real deadlines.
 */
export function parseTestTimingOverrides(
  env: Readonly<Record<string, string | undefined>>,
): { timings: BenchTimings; overridden: string[] } {
  const timings: Record<keyof BenchTimings, number> = {
    ...DEFAULT_BENCH_TIMINGS,
  };
  const overridden: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith(TEST_TIMING_ENV_PREFIX) || value === undefined) {
      continue;
    }
    const field = TEST_TIMING_ENV[name];
    if (field === undefined) {
      throw new BenchValidationError(
        `unknown test-only override ${name}; expected one of ` +
          `${Object.keys(TEST_TIMING_ENV).join(", ")}`,
      );
    }
    const ms = /^[1-9][0-9]*$/.test(value) ? Number(value) : NaN;
    if (!Number.isSafeInteger(ms)) {
      throw new BenchValidationError(
        `${name} must be a positive integer number of milliseconds, got ` +
          `${JSON.stringify(value)}`,
      );
    }
    timings[field] = ms;
    overridden.push(`${name}=${ms}`);
  }
  return { timings, overridden };
}

export interface DaemonBasicAuth {
  readonly username: string;
  readonly password: string;
}

export interface BenchOptions {
  readonly csmsUrl: string;
  readonly daemonUrl: string;
  /** Ascending, de-duplicated fleet sizes to sweep, e.g. [10, 50, 100]. Each
   *  step creates only the delta since the previous step. */
  readonly counts: readonly number[];
  /** Measurement window per step, once the step's new CPs have settled. */
  readonly durationSec: number;
  /** Explicit heartbeat cadence applied to every CP via `start_heartbeat`,
   *  overriding whatever interval the CSMS's BootNotification.conf sent —
   *  so a run is comparable across CSMS peers. */
  readonly heartbeatIntervalSec: number;
  /** 0 = idle axis (heartbeat only). >0 = active axis: each CP cycles
   *  start_transaction/stop_transaction on connector 1 at roughly this
   *  period, staggered across CPs. */
  readonly txIntervalSec: number;
  /** How long to wait for a step's newly-created CPs to report connected
   *  before giving up on the stragglers and measuring anyway. */
  readonly settleTimeoutSec: number;
  /** How long a step holds the new fleet size and its load *before* the
   *  `before` scrape, so every timeout in the step's delta belongs to a CALL
   *  this step issued at this N. Defaults to
   *  {@link recommendedWarmupSec}. */
  readonly warmupSec: number;
  /** OCPP version every benchmarked charge point is created with. Passed to
   *  `cp.create_many`, which otherwise defaults to `OCPP-1.6J` — against a
   *  2.x-only CSMS that made every handshake fail and the run report an
   *  unsettled fleet and no data. One of {@link BENCH_OCPP_VERSIONS}. */
  readonly ocppVersion: OcppVersion;
  readonly healthPath: string;
  readonly daemonBasicAuth: DaemonBasicAuth | null;
  readonly outFile: string | null;
  /** Run even though the daemon already holds charge points this script did
   *  not create. `/metrics` carries no `cpId` label by design, so their
   *  traffic lands in the same histogram as the bench fleet's while `N`
   *  counts only the bench's own — the curve is then not what it says it is.
   *  Off by default; the pre-existing count is recorded when it is on. */
  readonly allowExisting: boolean;
}

export class BenchValidationError extends Error {}

export interface RawArgValue {
  readonly value: string;
}

/** Flags taking a value. A name absent from both sets is a typo, not a flag —
 *  `--duraton 5` used to parse fine, never be read, and run with the default. */
export const VALUE_FLAGS: ReadonlySet<string> = new Set([
  "csms-url",
  "daemon-url",
  "counts",
  "duration",
  "heartbeat-interval",
  "tx-interval",
  "settle-timeout",
  "warmup",
  "ocpp-version",
  "health-path",
  "daemon-basic-auth-user",
  "daemon-basic-auth-pass",
  "out",
]);

/** Flags that are present-or-absent and consume no following argument. */
export const BOOLEAN_FLAGS: ReadonlySet<string> = new Set(["allow-existing"]);

/** argv (already stripped of `bun`/script path) to a `--flag value` map.
 *  Boolean flags map to the empty string. Every name is checked against
 *  {@link VALUE_FLAGS}/{@link BOOLEAN_FLAGS} here, before any side effect:
 *  an unknown flag is a failed run, never a silently ignored one. */
export function parseArgv(argv: readonly string[]): Map<string, RawArgValue> {
  const out = new Map<string, RawArgValue>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg?.startsWith("--")) {
      throw new BenchValidationError(`unrecognized argument: ${arg}`);
    }
    const name = arg.slice(2);
    if (BOOLEAN_FLAGS.has(name)) {
      out.set(name, { value: "" });
      continue;
    }
    if (!VALUE_FLAGS.has(name)) {
      throw new BenchValidationError(`unknown flag: --${name}`);
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new BenchValidationError(`--${name} requires a value`);
    }
    out.set(name, { value });
    i++;
  }
  return out;
}

function requireInt(
  raw: Map<string, RawArgValue>,
  name: string,
  fallback: number | undefined,
  bounds: readonly [number, number],
): number {
  const entry = raw.get(name);
  if (!entry) {
    if (fallback === undefined) {
      throw new BenchValidationError(`--${name} is required`);
    }
    return fallback;
  }
  const n = Number(entry.value);
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    throw new BenchValidationError(`--${name} must be an integer`);
  }
  const [min, max] = bounds;
  if (n < min || n > max) {
    throw new BenchValidationError(
      `--${name} must be between ${min} and ${max}`,
    );
  }
  return n;
}

function parseCounts(raw: string): number[] {
  const parts = raw.split(",").map((s) => s.trim());
  if (parts.length === 0 || parts.some((p) => p.length === 0)) {
    throw new BenchValidationError(
      "--counts must be a comma-separated list of integers",
    );
  }
  if (parts.length > MAX_SWEEP_POINTS) {
    throw new BenchValidationError(
      `--counts may name at most ${MAX_SWEEP_POINTS} points, got ${parts.length}`,
    );
  }
  const counts = parts.map((p) => {
    const n = Number(p);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1) {
      throw new BenchValidationError(
        `--counts entry "${p}" is not a positive integer`,
      );
    }
    if (n > MAX_FLEET_SIZE) {
      throw new BenchValidationError(
        `--counts entry ${n} exceeds this script's cap of ${MAX_FLEET_SIZE}`,
      );
    }
    return n;
  });
  for (let i = 1; i < counts.length; i++) {
    if (counts[i]! <= counts[i - 1]!) {
      throw new BenchValidationError(
        "--counts must be strictly ascending (each step grows the fleet)",
      );
    }
  }
  return counts;
}

function parseUrl(
  raw: string,
  flag: string,
  schemes: readonly string[],
): string {
  if (raw.length === 0 || raw.length > MAX_URL_LENGTH) {
    throw new BenchValidationError(
      `--${flag} must be 1..${MAX_URL_LENGTH} characters`,
    );
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    // Redacted even though the URL did not parse — especially then. A value
    // like `ws://user:secret@` is exactly what makes `new URL` throw, and this
    // message goes to stderr, which commonly ends up in a CI log. The
    // redaction is a regex over the raw text and needs no valid URL.
    throw new BenchValidationError(
      `--${flag} is not a valid URL: ${redactUrlUserinfo(raw)}`,
    );
  }
  const scheme = url.protocol.replace(/:$/, "");
  if (!schemes.includes(scheme)) {
    throw new BenchValidationError(
      `--${flag} must use ${schemes.join(" or ")}, got "${scheme}:"`,
    );
  }
  return raw;
}

/** Parse and bounds-check every flag. Throws {@link BenchValidationError}
 *  with a message meant to be printed directly — no side effect happens
 *  until every flag has been validated (standing lesson: no side effect
 *  before validation). */
export function validateOptions(raw: Map<string, RawArgValue>): BenchOptions {
  // OCPP-J only, on purpose. `ocppcp_ocpp_call_duration_seconds` has no SOAP
  // equivalent (a SOAP log line carries no message id to correlate a response
  // back with), so a SOAP fleet would report an empty latency table. Accepting
  // `http(s)://` used to silently produce a 1.6J WebSocket fleet against an
  // HTTP URL — the flag said SOAP and the run measured something else.
  const csmsUrl = parseUrl(requireString(raw, "csms-url"), "csms-url", [
    "ws",
    "wss",
  ]);
  const daemonUrlRaw = parseUrl(
    requireString(raw, "daemon-url"),
    "daemon-url",
    ["http", "https"],
  );
  const daemonUrl = daemonUrlRaw.replace(/\/+$/, "");

  const countsRaw = raw.get("counts")?.value ?? "10,50,100,200";
  const counts = parseCounts(countsRaw);

  const durationSec = requireInt(raw, "duration", 60, [
    MIN_DURATION_SEC,
    MAX_DURATION_SEC,
  ]);
  const heartbeatIntervalSec = requireInt(raw, "heartbeat-interval", 5, [
    MIN_INTERVAL_SEC,
    MAX_INTERVAL_SEC,
  ]);
  const txIntervalSec = requireInt(raw, "tx-interval", 0, [
    0,
    MAX_INTERVAL_SEC,
  ]);
  const settleTimeoutSec = requireInt(raw, "settle-timeout", 60, [
    MIN_SETTLE_TIMEOUT_SEC,
    MAX_SETTLE_TIMEOUT_SEC,
  ]);
  // Defaulted from `--tx-interval`, not fixed: on the active axis the stagger
  // ramp is one interval long, so a fixed 30s warmup would still open the
  // window while half the fleet had yet to issue its first StartTransaction.
  const warmupSec = requireInt(
    raw,
    "warmup",
    recommendedWarmupSec(txIntervalSec),
    [0, MAX_WARMUP_SEC],
  );

  // Rejected rather than defaulted, the same way `--csms-url` rejects an
  // `http(s)://` URL: a SOAP fleet produces no duration observations at all,
  // so the run would report an empty latency table and call it a result.
  const ocppVersionRaw = raw.get("ocpp-version")?.value ?? OCPP_1_6;
  if (!(BENCH_OCPP_VERSIONS as readonly string[]).includes(ocppVersionRaw)) {
    throw new BenchValidationError(
      `--ocpp-version must be one of ${BENCH_OCPP_VERSIONS.join(", ")}, got "${ocppVersionRaw}"` +
        (isSoapVersion(ocppVersionRaw)
          ? ": the SOAP versions carry no message id to correlate a response " +
            "with, so the CALL duration histogram would stay empty"
          : ""),
    );
  }
  const ocppVersion = ocppVersionRaw as OcppVersion;
  // Reject a rate the socket pool cannot sustain, rather than quietly
  // applying less OCPP load than was asked for and reporting the latency of
  // that smaller load. The pool paces every RPC through a per-socket token
  // bucket, and the transaction cycle awaits its RPC before scheduling the
  // next phase, so a required rate above the pool's ceiling does not queue —
  // it stretches the cycle, and the fleet silently runs at a longer interval
  // than the flag says.
  const maxN = counts.at(-1)!;
  const requiredRpc = requiredRpcPerSec(maxN, txIntervalSec);
  const ceilingRpc = sustainableRpcPerSec(MAX_SOCKETS);
  if (requiredRpc > ceilingRpc) {
    throw new BenchValidationError(
      `--counts up to ${maxN} at --tx-interval ${txIntervalSec}s needs ` +
        `${requiredRpc.toFixed(0)} control-plane RPC/s (2 per charge point per ` +
        `${cyclePeriodSec(txIntervalSec)}s cycle), but ${MAX_SOCKETS} sockets ` +
        `sustain ${ceilingRpc.toFixed(0)} RPC/s. The run would apply less load ` +
        `than configured and report the latency of that smaller load. Raise ` +
        `--tx-interval to ${minSustainableTxIntervalSec(maxN)} or more, or cap ` +
        `--counts at ${maxSustainableFleet(txIntervalSec)}`,
    );
  }

  if (durationSec < 2 * heartbeatIntervalSec) {
    throw new BenchValidationError(
      `--duration (${durationSec}s) must be at least twice --heartbeat-interval ` +
        `(${heartbeatIntervalSec}s), or most CPs will contribute at most one sample`,
    );
  }

  const healthPathRaw = raw.get("health-path")?.value ?? "/v1/healthz";
  if (!healthPathRaw.startsWith("/")) {
    throw new BenchValidationError("--health-path must start with '/'");
  }

  const user = raw.get("daemon-basic-auth-user")?.value;
  const pass = raw.get("daemon-basic-auth-pass")?.value;
  if ((user === undefined) !== (pass === undefined)) {
    throw new BenchValidationError(
      "--daemon-basic-auth-user and --daemon-basic-auth-pass must be given together",
    );
  }
  const daemonBasicAuth: DaemonBasicAuth | null =
    user !== undefined && pass !== undefined
      ? { username: user, password: pass }
      : null;

  const outFileRaw = raw.get("out")?.value;
  if (
    outFileRaw !== undefined &&
    (outFileRaw.length === 0 || outFileRaw.length > MAX_URL_LENGTH)
  ) {
    throw new BenchValidationError(
      `--out must be 1..${MAX_URL_LENGTH} characters`,
    );
  }
  const outFile = outFileRaw ?? null;

  return {
    csmsUrl,
    daemonUrl,
    counts,
    durationSec,
    heartbeatIntervalSec,
    txIntervalSec,
    settleTimeoutSec,
    warmupSec,
    ocppVersion,
    healthPath: healthPathRaw,
    daemonBasicAuth,
    outFile,
    allowExisting: raw.has("allow-existing"),
  };
}

// ---------------------------------------------------------------------------
// Redaction. A `--out` file is meant to be kept, attached to an issue and
// pasted into a doc, so nothing in it may carry a credential.
// ---------------------------------------------------------------------------

/** `https://user:pass@host/x` to `https://user:***@host/x`. A URL with no
 *  password (or no userinfo at all) comes back unchanged — there is nothing
 *  secret in it, and mangling it would make the record harder to read.
 *
 *  The userinfo class excludes `/?#` but **not** `@`, so the greedy match
 *  backtracks to the LAST `@` before the path — which is the delimiter WHATWG
 *  URL parsing uses. Stopping at the first `@` would leave the tail of a
 *  password containing one (`user:p@ss@host`) in the output, and a partial
 *  leak is still a leak. */
/**
 * Redact userinfo from **every** URL occurring anywhere in `text`.
 *
 * {@link redactUrlUserinfo} is anchored to the start of its input, which is
 * right for a bare URL and wrong for a message that merely contains one. A
 * caught exception reads `TypeError: ... https://user:secret@host`, and
 * handing that to the anchored helper let the password straight through to
 * stderr — the fourth redaction finding on this work, and the first where the
 * helper was fine and the call site was not.
 *
 * Deliberately scheme-relative rather than a URL parse: the text is arbitrary,
 * a parse would fail on it, and a regex over the raw characters cannot be
 * defeated by a URL too malformed to construct.
 */
export function redactUrlsInText(text: string): string {
  return text.replace(
    /([A-Za-z][A-Za-z0-9+.-]*:\/\/)([^\s/?#]*)@/g,
    (_all, scheme: string, userinfo: string) => {
      const colon = userinfo.indexOf(":");
      if (colon < 0) return `${scheme}${userinfo}@`;
      return `${scheme}${userinfo.slice(0, colon)}:***@`;
    },
  );
}

/** Redact userinfo from a **bare** URL.
 *
 *  Anchored to the start of the input on purpose, so it cannot mangle text
 *  that merely looks URL-shaped. That anchoring makes it the wrong tool for a
 *  message that *contains* a URL — an exception, a log line — where the URL
 *  can sit anywhere; use {@link redactUrlsInText} for those. Handing a whole
 *  message to this function is how a password reached stderr once already. */
export function redactUrlUserinfo(raw: string): string {
  return raw.replace(
    /^([A-Za-z][A-Za-z0-9+.-]*:\/\/)([^/?#]*)@/,
    (_all, scheme: string, userinfo: string) => {
      const colon = userinfo.indexOf(":");
      if (colon < 0) return `${scheme}${userinfo}@`;
      return `${scheme}${userinfo.slice(0, colon)}:***@`;
    },
  );
}

/** The options block as it may be written to `--out`: the daemon Basic Auth
 *  password replaced, and userinfo stripped out of both URLs. The username is
 *  kept — it identifies the run, and it is not the secret. */
export function redactOptions(opts: BenchOptions): Record<string, unknown> {
  return {
    ...opts,
    csmsUrl: redactUrlUserinfo(opts.csmsUrl),
    daemonUrl: redactUrlUserinfo(opts.daemonUrl),
    daemonBasicAuth: opts.daemonBasicAuth
      ? { username: opts.daemonBasicAuth.username, password: "***" }
      : null,
  };
}

function requireString(raw: Map<string, RawArgValue>, name: string): string {
  const entry = raw.get(name);
  if (!entry) throw new BenchValidationError(`--${name} is required`);
  return entry.value;
}
