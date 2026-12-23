// Unit tests for the pure logic in lib.ts — flag validation, the Prometheus
// exposition parser, and histogram diffing/quantile math. Runs under `bun
// test` (picked up by `bun.test` name filter, see package.json's `test:bun`).
import { describe, expect, it } from "bun:test";
import {
  ASSIGNED_ID_TIMEOUT_MS,
  AUTHORIZE_WAIT_SEC,
  BenchAbortError,
  BenchValidationError,
  CALL_WATCHDOG_SEC,
  DEFAULT_BENCH_TIMINGS,
  LOCAL_START_TIMEOUT_MS,
  RPC_DEADLINE_MS,
  SERIALIZED_AHEAD_CALLS,
  START_CONFIRM_MARGIN_SEC,
  START_CONFIRM_TIMEOUT_MS,
  type StartWaitBudget,
  TransactionStarts,
  benchCpId,
  cleanupIdsAfterBatch,
  createFailureHint,
  cycleBoundMs,
  daemonIsLocal,
  dispositionAfterStart,
  firstCycleDelayMs,
  holdSec,
  machineReport,
  parseTestTimingOverrides,
  sleep,
  staggerOffsetsMs,
  unpredictedCreatedIds,
} from "../lib.ts";

describe("transaction-start tracking (#302)", () => {
  it("resolves an armed waiter when its charge point confirms", async () => {
    const starts = new TransactionStarts();
    const armed = starts.arm("CP-A", {
      localStartMs: 5_000,
      assignedIdMs: null,
    });
    starts.confirm("CP-A", 0);
    expect(await armed).toMatchObject({ started: true, transactionId: 0 });
  });

  it("resolves unstarted when no confirmation arrives in time", async () => {
    const starts = new TransactionStarts();
    expect(
      await starts.arm("CP-A", { localStartMs: 10, assignedIdMs: null }),
    ).toMatchObject({
      started: false,
      transactionId: null,
    });
  });

  it("waits for the CSMS-assigned id before letting the cycle proceed", async () => {
    // The round-nine finding. Taking only the first emission kept a straggling
    // conf from confirming a newer cycle, but discarded the assigned id — so a
    // conf slower than the hold left `stop_transaction` carrying the
    // placeholder 0, which `sendStopTransaction` snapshots immediately and the
    // CSMS rejects. That happens near the latency knee, which is exactly where
    // the measurement matters.
    const starts = new TransactionStarts();
    const armed = starts.arm("CP-A", {
      localStartMs: 5_000,
      assignedIdMs: 5_000,
    });
    starts.confirm("CP-A", 0); // local start; not enough on its own
    let settled = false;
    void armed.then(() => {
      settled = true;
    });
    await sleep(20);
    expect(settled).toBe(false);
    starts.confirm("CP-A", 4242); // StartTransaction.conf
    expect(await armed).toMatchObject({ started: true, transactionId: 4242 });
  });

  it("takes the emissions in order, not by the value they carry", async () => {
    // Phases are explicit now. The first emission after arming is this cycle's
    // local start whatever id it carries, and the second is the assigned id
    // whatever id *it* carries. Nothing tests `transactionId === 0`, because
    // zero is a legal assignment.
    const starts = new TransactionStarts();
    const armed = starts.arm("CP-A", {
      localStartMs: 5_000,
      assignedIdMs: 5_000,
    });
    starts.confirm("CP-A", 0);
    let settled = false;
    void armed.then(() => {
      settled = true;
    });
    await sleep(20);
    expect(settled).toBe(false);
    starts.confirm("CP-A", 7);
    expect(await armed).toMatchObject({ started: true, transactionId: 7 });
  });

  it("recognises a CSMS that assigns transaction id zero", async () => {
    // OCPP 1.6's transactionId is schema-valid for any integer. Treating 0 as
    // "still the placeholder" meant such a CSMS was never recognised: the
    // cycle waited its full timeout and retired the charge point despite a
    // valid confirmation.
    const starts = new TransactionStarts();
    const armed = starts.arm("CP-A", {
      localStartMs: 5_000,
      assignedIdMs: 5_000,
    });
    starts.confirm("CP-A", 0); // local start
    starts.confirm("CP-A", 0); // and the CSMS really did assign 0
    const outcome = await armed;
    expect(outcome.started).toBe(true);
    // Zero, not null: an assignment happened. The caller retires only on null.
    expect(outcome.transactionId).toBe(0);
    expect(outcome.transactionId).not.toBe(null);
  });

  it("reports a start whose id never arrived, rather than calling it unstarted", async () => {
    // A CSMS that never assigns an id must not hang the cycle, and the caller
    // needs to tell "never started" from "started, no id" — the second still
    // has a transaction to stop. `null` is what says "no id", because 0 is a
    // legal assignment and could not carry that meaning.
    const starts = new TransactionStarts();
    const armed = starts.arm("CP-A", { localStartMs: 30, assignedIdMs: 30 });
    starts.confirm("CP-A", 0);
    const outcome = await armed;
    expect(outcome.started).toBe(true);
    expect(outcome.transactionId).toBe(null);
    expect(outcome.localStartAtMs).not.toBe(null);
  });

  it("does not wait for an id on a version that never assigns one", async () => {
    // OCPP 2.x never sets the numeric id, so waiting would time out every
    // cycle and stretch the cadence for an id that is not coming.
    const starts = new TransactionStarts();
    const armed = starts.arm("CP-A", {
      localStartMs: 5_000,
      assignedIdMs: null,
    });
    starts.confirm("CP-A", 0);
    expect(await armed).toMatchObject({ started: true, transactionId: 0 });
  });

  it("ignores a confirmation for a charge point nobody is waiting on", async () => {
    const starts = new TransactionStarts();
    const armed = starts.arm("CP-A", {
      localStartMs: 5_000,
      assignedIdMs: null,
    });
    starts.confirm("CP-A", 0);
    expect((await armed).started).toBe(true);
    starts.confirm("CP-A", 0);
    expect(starts.isAvailable).toBe(true);
  });

  it("stops waiting the moment the stream is lost, instead of burning a hold", async () => {
    // The finding: after a drop, every later arm waited its full hold for a
    // confirmation that could never arrive, then the cycle waited the real
    // hold on top — roughly doubling transaction occupancy and collapsing the
    // rest period, so later rows carried a load the row no longer described.
    const starts = new TransactionStarts();
    starts.lose("socket dropped");
    const startedAt = Date.now();
    expect(
      (await starts.arm("CP-A", { localStartMs: 3_000, assignedIdMs: 3_000 }))
        .started,
    ).toBe(false);
    expect(Date.now() - startedAt).toBeLessThan(250);
    expect(starts.isAvailable).toBe(false);
  });

  it("fails the waiters that were already armed when the stream was lost", async () => {
    const starts = new TransactionStarts();
    const armed = starts.arm("CP-A", {
      localStartMs: 5_000,
      assignedIdMs: 5_000,
    });
    starts.lose("socket dropped");
    expect((await armed).started).toBe(false);
  });

  it("budgets the assigned-id wait for the CALLs queued ahead of it", () => {
    // Not "one watchdog and done". At the instant `transaction_started` fires,
    // `StatusNotification(Preparing)` is already ahead of `StartTransaction.req`
    // in the §4.1.1 queue by design (#176) and the handler may still hold an
    // unrelated CALL in its in-flight slot — so the request this waits on has
    // up to SERIALIZED_AHEAD_CALLS watchdogs of queueing before its own.
    // Budgeting one watchdog is the same "healthy confirmation reported as a
    // failure" defect one stage further in.
    expect(ASSIGNED_ID_TIMEOUT_MS).toBe(
      ((SERIALIZED_AHEAD_CALLS + 1) * CALL_WATCHDOG_SEC +
        START_CONFIRM_MARGIN_SEC) *
        1000,
    );
    expect(ASSIGNED_ID_TIMEOUT_MS).toBeGreaterThan(
      (CALL_WATCHDOG_SEC + START_CONFIRM_MARGIN_SEC) * 1000,
    );
    // The authorization wait is *not* in it: the local start only fires once
    // `authorizeAndWait` has resolved, so charging it again would be the
    // double-count the phase split exists to remove.
    expect(ASSIGNED_ID_TIMEOUT_MS % 1000).toBe(
      (START_CONFIRM_MARGIN_SEC * 1000) % 1000,
    );
    expect(ASSIGNED_ID_TIMEOUT_MS).not.toBe(
      (AUTHORIZE_WAIT_SEC + CALL_WATCHDOG_SEC + START_CONFIRM_MARGIN_SEC) *
        1000,
    );
  });

  it("retires a start whose id never landed WITHOUT stopping it", async () => {
    // The finding. Issuing `stop_transaction` here sends the placeholder id
    // and, worse, makes `ChargePoint.stopTransaction` clear the connector's
    // transaction — so the `StartTransaction.conf` that is still able to
    // arrive finds nothing to assign its id to, and the CSMS session can never
    // be closed, not even by teardown. Preserving it is what keeps the handle
    // alive until an id exists.
    const starts = new TransactionStarts();
    const armed = starts.arm("CP-A", { localStartMs: 400, assignedIdMs: 30 });
    starts.confirm("CP-A", 0); // local start only; no conf ever comes
    const outcome = await armed;
    expect(outcome.started).toBe(true);
    expect(outcome.transactionId).toBe(null);

    const d = dispositionAfterStart(outcome, true);
    expect(d.retire).toBe(true);
    expect(d.stop).toBe(false); // the whole finding, in one assertion
  });

  it("stops and keeps cycling every start that did get an id", () => {
    // Including id 0, which is a legal assignment — retiring on it was the
    // earlier bug, and it must not come back as "0 means no stop".
    for (const transactionId of [0, 1, 4242]) {
      const d = dispositionAfterStart(
        { started: true, transactionId, localStartAtMs: 1_000 },
        true,
      );
      expect(d).toEqual({ stop: true, retire: false });
    }
  });

  it("stops a start that was never confirmed at all", () => {
    // A start that may still have opened a transaction at the CSMS. Unlike the
    // retirement case there is no id to wait for and no transaction the
    // simulator is holding open, so leaving the connector occupied would make
    // every later cycle for this charge point a duplicate.
    const d = dispositionAfterStart(
      { started: false, transactionId: null, localStartAtMs: null },
      true,
    );
    expect(d).toEqual({ stop: true, retire: false });
  });

  it("never retires on a version that assigns no id", () => {
    // 2.x sets no numeric id, so `transactionId: null` there is normal, not a
    // missing assignment.
    const d = dispositionAfterStart(
      { started: true, transactionId: null, localStartAtMs: 1_000 },
      false,
    );
    expect(d).toEqual({ stop: true, retire: false });
  });

  it("gives the local-start wait the whole RPC deadline on top of authorization", () => {
    // The finding: the waiter is armed *before* `SocketPool.rpc` queues for its
    // token, its in-flight slot and its ack, and that call may legitimately
    // spend RPC_DEADLINE_MS doing so under exactly the pressure this benchmark
    // exists to find. A budget of START_CONFIRM_TIMEOUT_MS alone therefore left
    // little or none of the documented authorization allowance for a
    // transaction that had not yet been asked for.
    expect(LOCAL_START_TIMEOUT_MS).toBe(
      RPC_DEADLINE_MS + START_CONFIRM_TIMEOUT_MS,
    );
    expect(LOCAL_START_TIMEOUT_MS - RPC_DEADLINE_MS).toBe(
      (AUTHORIZE_WAIT_SEC + START_CONFIRM_MARGIN_SEC) * 1000,
    );
  });

  it("gives the assigned-id phase its own clock, not the first phase's remainder", async () => {
    // THE finding. With one timer armed at `arm()`, an admission that consumed
    // nearly the whole budget left the confirmation nothing — so a start that
    // was confirmed well inside its own allowance was reported unconfirmed and
    // its charge point retired, silently reducing the offered load at the knee.
    //
    // Scaled down but shaped the same: the local start lands at half the
    // local-start budget, and the id half the assigned-id budget *after that*.
    // Both are comfortably inside their own phase; their sum is outside either.
    // The margins are 50% rather than tight, because these are real timers on a
    // shared CI runner and a flaky test here would be read as this fix failing.
    const localStartMs = 200;
    const assignedIdMs = 200;
    const starts = new TransactionStarts();
    const armed = starts.arm("CP-A", { localStartMs, assignedIdMs });
    await sleep(100);
    starts.confirm("CP-A", 0); // local start, inside phase one
    await sleep(100); // past `localStartMs` in absolute terms
    starts.confirm("CP-A", 4242); // conf, inside phase two's own budget
    const outcome = await armed;
    expect(outcome.started).toBe(true);
    // Not null: null is the retirement signal, and retiring here is the bug.
    expect(outcome.transactionId).toBe(4242);
  });

  it("does not let the assigned-id clock start before the local start", async () => {
    // The other half of the same property: the second phase's budget is spent
    // from the local-start emission, so a conf later than `assignedIdMs`
    // *after* that emission does time out. Without this the fix would just be
    // "make the number bigger".
    const starts = new TransactionStarts();
    const armed = starts.arm("CP-A", {
      localStartMs: 2_000,
      assignedIdMs: 40,
    });
    starts.confirm("CP-A", 0);
    await sleep(400);
    starts.confirm("CP-A", 4242); // far too late for phase two
    const outcome = await armed;
    expect(outcome.started).toBe(true);
    expect(outcome.transactionId).toBe(null);
  });

  it("aborts the waits raced against it, naming the reason", async () => {
    const starts = new TransactionStarts();
    const waiting = starts.lost(sleep(5_000));
    starts.lose("socket dropped mid-sweep");
    await expect(waiting).rejects.toThrow(BenchAbortError);
    await expect(waiting).rejects.toThrow(/socket dropped mid-sweep/);
    // And a wait started *after* the loss aborts too, rather than running on.
    await expect(starts.lost(sleep(5_000))).rejects.toThrow(BenchAbortError);
  });

  it("lets a wait through while the stream is healthy", async () => {
    const starts = new TransactionStarts();
    expect(await starts.lost(Promise.resolve("ok"))).toBe("ok");
  });

  it("does not turn a deliberate close into an abort", async () => {
    // The real sequence, not a hypothetical one: `FleetWatcher.close()`
    // closes the tracker and then disconnects the socket, and that disconnect
    // fires the same handler a genuine drop does. A run that finished must not
    // report a failure it did not have — nor abort whatever the SIGINT path is
    // still awaiting.
    const starts = new TransactionStarts();
    const armed = starts.arm("CP-A", {
      localStartMs: 5_000,
      assignedIdMs: null,
    });
    starts.close();
    starts.lose("the socket disconnected because we closed it");
    expect((await armed).started).toBe(false);
    expect(starts.isAvailable).toBe(false);
    const outcome = await Promise.race([
      starts.lost(sleep(30)).then(() => "resolved"),
      sleep(500).then(() => "still-waiting"),
    ]).catch(() => "aborted");
    expect(outcome).toBe("resolved");
  });

  it("keeps the first loss's reason when the socket reports more than one", async () => {
    // A drop can surface as a disconnect and then an error; the operator needs
    // the reason the run actually stopped for.
    const starts = new TransactionStarts();
    starts.lose("first");
    starts.lose("second");
    await expect(starts.lost(sleep(5_000))).rejects.toThrow(/first/);
    await expect(starts.lost(sleep(5_000))).rejects.not.toThrow(/second/);
  });
});

describe("anchoring the stagger to a run-wide epoch (#302)", () => {
  const PERIOD = 60_000;

  it("puts a phase on the run-wide grid however late its cohort arrives", () => {
    // The finding: global indices fix *which* fraction of the period a charge
    // point gets, not what that fraction is measured from. A cohort armed
    // 25s into the run used to start its phase-0 charge point 25s off the
    // grid every other cohort was on.
    expect(firstCycleDelayMs(0, 0, PERIOD)).toBe(0);
    expect(firstCycleDelayMs(0, 25_000, PERIOD)).toBe(35_000);
    expect(firstCycleDelayMs(30_000, 25_000, PERIOD)).toBe(5_000);
    // Already past this period's slot: take the next one, never a negative
    // delay (which `setTimeout` would fire immediately, back into the burst).
    expect(firstCycleDelayMs(10_000, 25_000, PERIOD)).toBe(45_000);
  });

  it("lands every cohort on the same grid, whenever each was armed", () => {
    // Two charge points at the same index must fire at the same wall-clock
    // instants no matter which step created them, and two at different
    // indices must stay apart. Arming delays are arbitrary on purpose.
    for (const elapsed of [0, 137, 25_000, 60_000, 143_991]) {
      for (const index of [0, 1, 2, 5, 17]) {
        const phase = staggerOffsetsMs(index, 1, 60)[0]!;
        const fireAt =
          (elapsed + firstCycleDelayMs(phase, elapsed, PERIOD)) % PERIOD;
        // The absolute instant is the charge point's phase, every time.
        expect(fireAt).toBeCloseTo(phase % PERIOD, 6);
      }
    }
  });

  it("always returns a delay inside one period", () => {
    for (const elapsed of [0, 1, 59_999, 60_000, 1_000_000]) {
      for (const phase of [0, 1, 30_000, 59_999]) {
        const d = firstCycleDelayMs(phase, elapsed, PERIOD);
        expect(d).toBeGreaterThanOrEqual(0);
        expect(d).toBeLessThan(PERIOD);
      }
    }
  });

  it("degenerates safely when there is no cycle", () => {
    expect(firstCycleDelayMs(0, 1_234, 0)).toBe(0);
  });
});

describe("machine attribution (#302)", () => {
  const facts = {
    cpuModel: "Test CPU",
    cores: 8,
    memGb: "16.0",
    platform: "linux",
    arch: "x64",
    bunVersion: "1.4.0",
    daemonVersion: "9.9.9",
  };

  it("recognises a daemon on this machine", () => {
    for (const url of [
      "http://localhost:9700",
      "http://127.0.0.1:9700",
      "https://127.5.5.5:9700",
      "http://[::1]:9700",
    ]) {
      expect(daemonIsLocal(url)).toBe(true);
    }
  });

  it("treats anything else — including an unparseable URL — as remote", () => {
    // Over-claiming that this runner's hardware is the daemon's is the failure
    // worth avoiding, so anything not provably local is remote.
    for (const url of [
      "http://bench-host.internal:9700",
      "http://10.0.0.5:9700",
      "http://127x.evil.test:9700",
      "not a url",
    ]) {
      expect(daemonIsLocal(url)).toBe(false);
    }
  });

  it("claims the hardware as the daemon host only when the daemon is local", () => {
    const local = machineReport({
      ...facts,
      daemonUrl: "http://127.0.0.1:9700",
    });
    expect(local).toContain("machine (daemon host, and this runner): Test CPU");
    expect(local).not.toContain("UNKNOWN");
  });

  it("refuses to pass the runner off as the machine under test", () => {
    // The README's contract is that a published ceiling names the machine it
    // was measured on, so a wrong attribution is quotable and false — worse
    // than a missing one.
    const remote = machineReport({
      ...facts,
      daemonUrl: "http://bench-host.internal:9700",
    });
    expect(remote).toContain("NOT the daemon host");
    expect(remote).toContain("daemon host: UNKNOWN");
    expect(remote).toContain("bench-host.internal:9700");
    expect(remote).not.toContain("machine (daemon host");
  });
});

describe("what teardown is allowed to delete (#302)", () => {
  const RUN = "test-run";
  const offered = [benchCpId(RUN, 1), benchCpId(RUN, 2), benchCpId(RUN, 3)];

  it("NEVER deletes a pre-existing charge point whose id collided", () => {
    // The destructive bug. Under --allow-existing, a charge point somebody
    // else created that already holds BENCH000001 makes `cp.create_many`
    // report that id as failed *because it already exists* — and teardown then
    // deleted it, destroying a fleet this run never created.
    const survivor = benchCpId(RUN, 1);
    const keep = cleanupIdsAfterBatch(offered, {
      created: [benchCpId(RUN, 2), benchCpId(RUN, 3)],
      failed: [{ cpId: survivor, reason: "charge point already exists" }],
    });
    expect(keep).not.toContain(survivor);
    expect(keep).toEqual([benchCpId(RUN, 2), benchCpId(RUN, 3)]);
  });

  it("drops every explicitly-failed id, whatever the reason given", () => {
    // The daemon does not register a charge point it reports as failed:
    // createOneCp throws before creating on a collision, and the
    // blueprint-defaults path rolls back with removeChargePoint first. So the
    // reason text is not what makes the id safe — the ack naming it is.
    const keep = cleanupIdsAfterBatch(offered, {
      created: [benchCpId(RUN, 3)],
      failed: [
        { cpId: benchCpId(RUN, 1), reason: "already exists" },
        { cpId: benchCpId(RUN, 2), reason: "some other failure" },
      ],
    });
    expect(keep).toEqual([benchCpId(RUN, 3)]);
  });

  it("keeps every offered id while the outcome is unknown", () => {
    // An RPC deadline or a dropped connection does not tell the daemon to
    // stop, so it may hold charge points whose ids never reached this
    // process. Over-listing is free: `cp.delete` answering `not_found`
    // already counts as success.
    expect(cleanupIdsAfterBatch(offered, null)).toEqual(offered);
  });

  it("still deletes everything the daemon says it created", () => {
    const keep = cleanupIdsAfterBatch(offered, {
      created: [...offered],
      failed: [],
    });
    expect(keep).toEqual(offered);
  });

  it("adopts a created id this run did not predict", () => {
    // benchCpId drifting from the daemon's expandIdPattern would otherwise
    // leave real charge points behind for the next run's preflight to refuse.
    const surprise = "SURPRISE-1";
    const keep = cleanupIdsAfterBatch(offered, {
      created: [...offered, surprise],
      failed: [],
    });
    expect(keep).toContain(surprise);
    expect(unpredictedCreatedIds(offered, [...offered, surprise])).toEqual([
      surprise,
    ]);
  });

  it("lets 'created' win over 'failed' for the same id", () => {
    // Contradictory acks should not be resolved in the deleting direction,
    // but an id the daemon says it created must still be cleaned up.
    const keep = cleanupIdsAfterBatch([], {
      created: ["ODD-1"],
      failed: [{ cpId: "ODD-1", reason: "contradictory" }],
    });
    expect(keep).toContain("ODD-1");
  });

  it("reports no unpredicted ids when the pattern matches", () => {
    expect(unpredictedCreatedIds(offered, [benchCpId(RUN, 1)])).toEqual([]);
  });
});

describe("credentials never reach stderr (#302)", () => {
  it("redacts userinfo from the hardware block's daemon host", () => {
    // stderr commonly ends up in a CI log; --out was already redacted.
    const facts = {
      cpuModel: "Test CPU",
      cores: 8,
      memGb: "16.0",
      platform: "linux",
      arch: "x64",
      bunVersion: "1.4.0",
      daemonVersion: "9.9.9",
    };
    // Unparseable, so the fallback path is what renders the host.
    const report = machineReport({
      ...facts,
      daemonUrl: "http://admin:hunter2@bad url:9700",
    });
    expect(report).not.toContain("hunter2");
    expect(report).toContain("***");
  });
});

describe("explaining a create failure (#302)", () => {
  it("names the candidate causes when the daemon gives only a code", () => {
    // `createFailureReason` answers `err.message || err.code`, and the
    // already-exists collision carries no message. After a line that also says
    // "this run did not create it", a bare `invalid_params` reads like a
    // collision even when it was a bad --csms-url.
    const hint = createFailureHint("invalid_params");
    expect(hint).toContain("already exists");
    expect(hint).toContain("--csms-url");
    expect(hint).toContain("--ocpp-version");
  });

  it("stays quiet when the daemon gave real text", () => {
    expect(createFailureHint("tlsCaPath does not exist: /etc/nope.pem")).toBe(
      "",
    );
    expect(createFailureHint("charge point already exists")).toBe("");
  });

  it("covers the other bare codes the control plane returns", () => {
    for (const code of ["not_found", "internal", "timeout"]) {
      expect(createFailureHint(code)).not.toBe("");
    }
  });
});

describe("the three interacting requirements on start confirmation (#302)", () => {
  // Three properties now constrain the same handful of lines, and each was a
  // separate review round. They are listed together because satisfying any two
  // of them is what produced the previous two findings.
  //
  //   R1 (round 3) a straggling conf from the PREVIOUS cycle must not confirm
  //                this one;
  //   R2 (round 9) the stop must not fire while the id is the placeholder;
  //   R3 (round 10) a conf that arrives after this cycle's timeout must not
  //                confirm a LATER cycle.

  it("R1/R3: a timeout reports null, which is what makes the caller retire", async () => {
    // R1 and R3 are no longer enforced by inspecting the id's value — they
    // cannot be, now that 0 is a legal assignment. They hold because a cycle
    // whose assigned id times out reports `transactionId: null`, and the
    // caller retires that charge point rather than arming it again. With no
    // later waiter, a straggling conf has nothing to confirm: it is the
    // absence of a waiter, not a test on the number, that protects both.
    const starts = new TransactionStarts();
    const armed = starts.arm("CP-A", { localStartMs: 30, assignedIdMs: 30 });
    starts.confirm("CP-A", 0);
    const outcome = await armed;
    expect(outcome.started).toBe(true);
    expect(outcome.transactionId).toBe(null); // the retirement signal

    // A straggler arriving now finds nothing armed, which is the state the
    // caller guarantees by not arming a retired charge point again.
    starts.confirm("CP-A", 4242);
    expect(starts.isAvailable).toBe(true);
  });

  it("R2: the wait runs to the assigned id, not the placeholder", async () => {
    const starts = new TransactionStarts();
    const armed = starts.arm("CP-A", {
      localStartMs: 5_000,
      assignedIdMs: 5_000,
    });
    starts.confirm("CP-A", 0);
    let settled = false;
    void armed.then(() => {
      settled = true;
    });
    await sleep(20);
    expect(settled).toBe(false);
    starts.confirm("CP-A", 55);
    expect((await armed).transactionId).toBe(55);
  });

  it("R3: the retirement signal is distinguishable from a real assignment", async () => {
    // The whole of R3 now rests on the caller being able to tell "no id
    // arrived" from "an id arrived and it was 0". If those two collapsed onto
    // one value the caller would either retire charge points that were fine
    // (the CSMS-assigns-zero bug) or keep cycling ones whose straggling conf
    // can still confuse a later cycle.
    const timedOut = new TransactionStarts();
    const a = timedOut.arm("CP-A", { localStartMs: 30, assignedIdMs: 30 });
    timedOut.confirm("CP-A", 0);
    expect((await a).transactionId).toBe(null);

    const assignedZero = new TransactionStarts();
    const b = assignedZero.arm("CP-B", {
      localStartMs: 5_000,
      assignedIdMs: 5_000,
    });
    assignedZero.confirm("CP-B", 0);
    assignedZero.confirm("CP-B", 0);
    expect((await b).transactionId).toBe(0);
  });

  it("reports when the transaction actually began, for the hold to run from", async () => {
    // The round-ten finding: starting the hold timer when the id was confirmed
    // added the whole StartTransaction.conf latency to every transaction's
    // on-time, so the duty cycle stopped matching the configuration.
    const starts = new TransactionStarts();
    const armed = starts.arm("CP-A", {
      localStartMs: 5_000,
      assignedIdMs: 5_000,
    });
    starts.confirm("CP-A", 0, 1_000);
    starts.confirm("CP-A", 77, 4_000);
    const outcome = await armed;
    expect(outcome.localStartAtMs).toBe(1_000);
    // Three seconds of conf latency, which a one-second hold has already
    // outlasted — the caller stops at once and records it rather than holding
    // a further second on top.
    expect(outcome.transactionId).toBe(77);
  });

  it("keeps the first local start's time when the placeholder repeats", async () => {
    const starts = new TransactionStarts();
    const armed = starts.arm("CP-A", {
      localStartMs: 5_000,
      assignedIdMs: 5_000,
    });
    starts.confirm("CP-A", 0, 1_000);
    starts.confirm("CP-A", 0, 2_500);
    starts.confirm("CP-A", 5, 3_000);
    expect((await armed).localStartAtMs).toBe(1_000);
  });

  it("reports no local-start time when nothing started", async () => {
    const starts = new TransactionStarts();
    expect(
      (await starts.arm("CP-A", { localStartMs: 20, assignedIdMs: 20 }))
        .localStartAtMs,
    ).toBe(null);
  });
});

describe("the complete cycle bound (#302)", () => {
  const v16: StartWaitBudget = {
    localStartMs: LOCAL_START_TIMEOUT_MS,
    assignedIdMs: ASSIGNED_ID_TIMEOUT_MS,
  };
  const v2: StartWaitBudget = {
    localStartMs: LOCAL_START_TIMEOUT_MS,
    assignedIdMs: null,
  };

  it("covers every stage a cycle can await in", () => {
    // The bound has grown three times, so the enumeration is asserted rather
    // than trusted: the local-start wait (which contains the start RPC), the
    // assigned-id wait, the hold, the stop RPC. Nothing else in `cycle`
    // awaits — arming is synchronous and the next cycle is scheduled after the
    // body returns.
    expect(cycleBoundMs(v16, holdSec(2) * 1000)).toBe(
      LOCAL_START_TIMEOUT_MS + ASSIGNED_ID_TIMEOUT_MS + 1_000 + RPC_DEADLINE_MS,
    );
    // The start RPC is *not* added on top: `LOCAL_START_TIMEOUT_MS` already
    // contains it, and adding it again would double-count the same 35s.
    expect(cycleBoundMs(v16, 0)).toBeLessThan(
      RPC_DEADLINE_MS +
        LOCAL_START_TIMEOUT_MS +
        ASSIGNED_ID_TIMEOUT_MS +
        RPC_DEADLINE_MS,
    );
    // Every stage is present, so dropping one fails here.
    for (const budget of [v2, v16]) {
      const holdMs = holdSec(60) * 1000;
      const bound = cycleBoundMs(budget, holdMs);
      const confirmMs = budget.localStartMs + (budget.assignedIdMs ?? 0);
      expect(bound).toBeGreaterThan(confirmMs + holdMs);
      expect(bound).toBe(confirmMs + holdMs + RPC_DEADLINE_MS);
    }
  });

  it("keeps 2.x at the bound it had before the phases were split", () => {
    // The split moved 35s from the sum into `localStartMs`; on 2.x, where
    // there is no second phase, the composed bound is therefore unchanged.
    // Stated because teardown waits this long per handle and a silent growth
    // here is a silently slower Ctrl-C.
    expect(cycleBoundMs(v2, holdSec(2) * 1000)).toBe(
      RPC_DEADLINE_MS + START_CONFIRM_TIMEOUT_MS + 1_000 + RPC_DEADLINE_MS,
    );
  });

  it("takes the RPC deadline the run actually uses, defaulting to the pool's", () => {
    // A test-only override shortens the pool's deadline (#330); the bound
    // must shrink with it, or teardown would wait for a stage the run no
    // longer allows.
    expect(cycleBoundMs(v16, 1_000)).toBe(
      cycleBoundMs(v16, 1_000, RPC_DEADLINE_MS),
    );
    expect(cycleBoundMs(v16, 1_000, 5_000)).toBe(
      LOCAL_START_TIMEOUT_MS + ASSIGNED_ID_TIMEOUT_MS + 1_000 + 5_000,
    );
  });
});

describe("test-only timing overrides (#330)", () => {
  it("leaves every default untouched when nothing is set", () => {
    // Pinned as literals, not as the constants: the overrides exist so the
    // slow-path tests can shorten these, and a refactor that moved a default
    // while wiring them would otherwise pass unnoticed.
    const { timings, overridden } = parseTestTimingOverrides({});
    expect(timings).toEqual({
      rpcDeadlineMs: 35_000,
      localStartTimeoutMs: 50_000,
      assignedIdTimeoutMs: 95_000,
    });
    expect(timings).toEqual(DEFAULT_BENCH_TIMINGS);
    expect(overridden).toEqual([]);
  });

  it("ignores variables outside its prefix", () => {
    const { timings, overridden } = parseTestTimingOverrides({
      PATH: "/usr/bin",
      RPC_TIMEOUT_MS: "1",
      FLEET_BENCH_RPC_TIMEOUT_MS: "1",
    });
    expect(timings).toEqual(DEFAULT_BENCH_TIMINGS);
    expect(overridden).toEqual([]);
  });

  it("applies each override independently and names what it applied", () => {
    const { timings, overridden } = parseTestTimingOverrides({
      FLEET_BENCH_TEST_RPC_DEADLINE_MS: "5000",
      FLEET_BENCH_TEST_ASSIGNED_ID_TIMEOUT_MS: "3000",
    });
    expect(timings).toEqual({
      rpcDeadlineMs: 5_000,
      // Not re-derived from the shortened RPC deadline: each override is
      // exactly what it says, so a test controls every stage separately.
      localStartTimeoutMs: 50_000,
      assignedIdTimeoutMs: 3_000,
    });
    expect(overridden).toEqual([
      "FLEET_BENCH_TEST_RPC_DEADLINE_MS=5000",
      "FLEET_BENCH_TEST_ASSIGNED_ID_TIMEOUT_MS=3000",
    ]);
    expect(
      parseTestTimingOverrides({
        FLEET_BENCH_TEST_LOCAL_START_TIMEOUT_MS: "1",
      }).timings.localStartTimeoutMs,
    ).toBe(1);
  });

  it.each([
    ["zero", "0"],
    ["negative", "-1"],
    ["fractional", "1.5"],
    ["exponent", "1e3"],
    ["not a number", "abc"],
    ["empty", ""],
    ["padded", " 5"],
    ["hex", "0x10"],
    ["leading zero", "05"],
    ["past the safe integer range", "9007199254740993"],
  ])("refuses a %s value", (_label, value) => {
    expect(() =>
      parseTestTimingOverrides({ FLEET_BENCH_TEST_RPC_DEADLINE_MS: value }),
    ).toThrow(BenchValidationError);
    expect(() =>
      parseTestTimingOverrides({ FLEET_BENCH_TEST_RPC_DEADLINE_MS: value }),
    ).toThrow(/FLEET_BENCH_TEST_RPC_DEADLINE_MS must be a positive integer/);
  });

  it("refuses an unknown name under its prefix rather than ignoring a typo", () => {
    // The same rule `parseArgv` applies to flags: a misspelt override that
    // was silently ignored would run the slow-path test at the defaults and
    // turn its discriminating case into a vacuous one.
    expect(() =>
      parseTestTimingOverrides({ FLEET_BENCH_TEST_RPC_TIMEOUT_MS: "5000" }),
    ).toThrow(/unknown test-only override FLEET_BENCH_TEST_RPC_TIMEOUT_MS/);
  });
});
