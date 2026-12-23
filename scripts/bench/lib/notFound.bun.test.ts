// Unit tests for the pure logic in lib.ts — flag validation, the Prometheus
// exposition parser, and histogram diffing/quantile math. Runs under `bun
// test` (picked up by `bun.test` name filter, see package.json's `test:bun`).
import { describe, expect, it } from "bun:test";
import {
  RECONCILE_MAX_PASSES,
  reconcileMissingIds,
  undeletedIdsReport,
  unresolvedIdsReport,
} from "../lib.ts";

describe("naming the charge points a sweep could not delete (#302)", () => {
  it("says nothing when everything was deleted", () => {
    expect(undeletedIdsReport([], "abc-1234", false)).toBe(null);
  });

  it("names every undeleted id, so the operator can remove them by hand", () => {
    // The finding: these ids reached a WARNING and were then dropped. Nothing
    // reconciled them and nothing set an exit code, so a run that leaked its
    // whole fleet exited 0 — and the *next* run's preflight refused the daemon
    // for reasons this run never reported.
    const report = undeletedIdsReport(["BENCH-a-1", "BENCH-a-2"], "abc", false);
    expect(report).not.toBe(null);
    expect(report).toContain("BENCH-a-1");
    expect(report).toContain("BENCH-a-2");
    expect(report).toContain("NOT");
    expect(report).toContain("abc");
  });

  it("says when the daemon stopped answering, because that is the leaking case", () => {
    // A timeout sets `daemonUnresponsive` and every remaining worker returns
    // before dequeuing, so most ids never reach a catch branch at all. They
    // are undeleted by subtraction, and the reason belongs in the report.
    const report = undeletedIdsReport(["BENCH-a-1"], "abc", true);
    expect(report).toContain("stopped answering");
  });
});

describe("reconcileMissingIds", () => {
  const never = async (): Promise<void> => undefined;

  it("keeps re-sweeping while the daemon is still registering the ids", async () => {
    // The P2. A `cp.create_many` whose client deadline expired leaves the
    // daemon creating sequentially, so `not_found` means "not yet" as often as
    // "already gone" — and one retry is not enough to tell them apart against a
    // slow state database.
    const answers = [["a", "b"], ["b"], []];
    let pass = 0;
    const seen: string[][] = [];
    const outcome = await reconcileMissingIds(["a", "b"], {
      delay: never,
      deleteMissing: async (ids) => {
        seen.push([...ids]);
        return answers[pass++]!;
      },
      connected: () => true,
    });
    expect(seen).toEqual([["a", "b"], ["a", "b"], ["b"]]);
    expect(outcome.unresolved).toEqual([]);
    expect(outcome.resolved).toBe(2);
    expect(outcome.passes).toBe(3);
    expect(outcome.stoppedBecause).toBe("resolved");
  });

  it("reports what is still missing when the pass budget runs out", async () => {
    // The fail-open this replaces: the second `not_found` was treated as final
    // and the ids were left in a local variable nothing read, so the daemon
    // registered them after the pool closed and the run said nothing.
    const outcome = await reconcileMissingIds(["a", "b"], {
      delay: never,
      deleteMissing: async (ids) => ids,
      connected: () => true,
    });
    expect(outcome.passes).toBe(RECONCILE_MAX_PASSES);
    expect(outcome.unresolved).toEqual(["a", "b"]);
    expect(outcome.resolved).toBe(0);
    expect(outcome.stoppedBecause).toBe("budget");
  });

  it("stops at once, and still names the ids, when the control plane is gone", async () => {
    // Bounded the other way too: a daemon that has gone away must not cost a
    // full budget of 35s waits to learn the same thing three times.
    let calls = 0;
    let delays = 0;
    const outcome = await reconcileMissingIds(["a"], {
      delay: async () => {
        delays++;
      },
      deleteMissing: async () => {
        calls++;
        return ["a"];
      },
      connected: () => false,
    });
    expect(calls).toBe(0);
    // Not even the wait: `delay` is a full `RECONCILE_DELAY_MS` in production,
    // so checking reachability only *after* it would cost 35s per pass to
    // learn what was already known.
    expect(delays).toBe(0);
    expect(outcome.passes).toBe(0);
    expect(outcome.unresolved).toEqual(["a"]);
    expect(outcome.stoppedBecause).toBe("disconnected");
  });

  it("does one delay per pass, before the delete", async () => {
    // The delay is the deadline the creation RPC itself carried, so waiting it
    // out is what gives the daemon's handler time to finish. A pass that
    // deleted first would be asking the same question at the same instant.
    const order: string[] = [];
    await reconcileMissingIds(["a"], {
      delay: async () => {
        order.push("delay");
      },
      deleteMissing: async () => {
        order.push("delete");
        return ["a"];
      },
      connected: () => true,
      maxPasses: 2,
    });
    expect(order).toEqual(["delay", "delete", "delay", "delete"]);
  });

  it("does nothing at all when nothing was missing", async () => {
    let calls = 0;
    const outcome = await reconcileMissingIds([], {
      delay: never,
      deleteMissing: async () => {
        calls++;
        return [];
      },
      connected: () => true,
    });
    expect(calls).toBe(0);
    expect(outcome.passes).toBe(0);
    expect(outcome.stoppedBecause).toBe("resolved");
  });
});

describe("unresolvedIdsReport", () => {
  it("names every id it could not account for", () => {
    // The fail-open in one sentence: these ids used to reach a local variable
    // and stop there. If they are not in the text, the operator cannot delete
    // them and the next run's preflight refuses the daemon for no stated
    // reason.
    const text = unresolvedIdsReport(
      {
        resolved: 1,
        unresolved: ["BENCH-abc-000004", "BENCH-abc-000005"],
        passes: RECONCILE_MAX_PASSES,
        stoppedBecause: "budget",
      },
      "abc",
    );
    expect(text).not.toBeNull();
    expect(text).toContain("BENCH-abc-000004");
    expect(text).toContain("BENCH-abc-000005");
    expect(text).toContain("abc");
    expect(text).toContain("not_found");
    expect(text).toContain(`${RECONCILE_MAX_PASSES}-pass`);
  });

  it("says which bound stopped it", () => {
    const gone = unresolvedIdsReport(
      {
        resolved: 0,
        unresolved: ["BENCH-abc-000001"],
        passes: 0,
        stoppedBecause: "disconnected",
      },
      "abc",
    );
    expect(gone).toContain("control plane went away");
    expect(gone).not.toContain("budget ran out");
  });

  it("is silent when everything was accounted for", () => {
    // The other half: a clean teardown must not print an ERROR or trip the
    // exit code the caller pairs with a non-null report.
    expect(
      unresolvedIdsReport(
        { resolved: 2, unresolved: [], passes: 2, stoppedBecause: "resolved" },
        "abc",
      ),
    ).toBeNull();
  });
});
