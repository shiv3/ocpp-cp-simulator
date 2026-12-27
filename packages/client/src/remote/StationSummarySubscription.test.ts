import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RpcFailure,
  type StationSummary,
} from "@ocpp-cp-simulator/contracts/index";
import { StationSummarySubscription } from "./StationSummarySubscription";

const station = (cpId: string, status = "Available"): StationSummary => ({
  cpId,
  status,
  connected: true,
  error: "",
  heartbeat: { intervalSeconds: 60, lastSentAt: null },
  connectors: [],
});

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function setup(summaries: StationSummary[] = [station("A"), station("B")]) {
  const scope = {
    join: vi.fn(async () => ({
      subscribed: ["summaries"],
      snapshot: { cps: [], perCp: {}, summaries },
    })),
    leave: vi.fn(async () => ({ ok: true })),
  };
  return { scope, subscription: new StationSummarySubscription(scope) };
}

function handler() {
  const seen: string[][] = [];
  return {
    seen,
    changed: (stations: readonly StationSummary[]) =>
      void seen.push(stations.map((s) => `${s.cpId} ${s.status}`)),
    unsupported: vi.fn(),
  };
}

describe("StationSummarySubscription", () => {
  it("joins once, hands on the changes and leaves with the last subscriber", async () => {
    const { scope, subscription } = setup();
    const a = handler();
    const b = handler();
    const offA = subscription.subscribe(a);
    await flush();
    subscription.apply([station("B", "Faulted")]);
    const offB = subscription.subscribe(b);
    await flush();
    expect(scope.join).toHaveBeenCalledTimes(1);
    expect(a.seen).toEqual([["A Available", "B Available"], ["B Faulted"]]);
    // Somebody who joins later gets the latest of each.
    expect(b.seen).toEqual([["A Available", "B Faulted"]]);
    offA();
    expect(scope.leave).not.toHaveBeenCalled();
    offB();
    expect(scope.leave).toHaveBeenCalledTimes(1);
  });

  it("applies a change that overtook the answer after it", async () => {
    const { subscription } = setup([station("A")]);
    const a = handler();
    subscription.subscribe(a);
    subscription.apply([station("A", "Faulted")]);
    expect(a.seen).toEqual([]);
    await flush();
    expect(a.seen).toEqual([["A Available", "A Faulted"]]);
  });

  it("tells every subscriber when the daemon does not know the scope", async () => {
    const { scope, subscription } = setup();
    scope.join.mockRejectedValue(new RpcFailure("invalid_params", ""));
    const a = handler();
    const b = handler();
    subscription.subscribe(a);
    await flush();
    subscription.subscribe(b);
    await flush();
    expect(a.unsupported).toHaveBeenCalledTimes(1);
    expect(b.unsupported).toHaveBeenCalledTimes(1);
  });

  describe("when the call fails", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });
    const timeout = () => new RpcFailure("timeout", "");

    it("tries again, and shows what changed in between once and in order", async () => {
      // The second answer has what the first join let through before it.
      const { scope, subscription } = setup([
        station("A", "Faulted"),
        station("B"),
      ]);
      scope.join.mockRejectedValueOnce(timeout());
      const a = handler();
      subscription.subscribe(a);
      subscription.apply([station("A", "Faulted")]);
      await flush();
      expect(a.seen).toEqual([]);
      expect(a.unsupported).not.toHaveBeenCalled();
      subscription.apply([station("A", "Preparing")]);
      subscription.apply([station("A", "Faulted")]);

      vi.advanceTimersByTime(1_000);
      expect(scope.join).toHaveBeenCalledTimes(2);
      subscription.apply([station("B", "Preparing"), station("A", "Charging")]);
      subscription.apply([station("B", "Charging")]);
      await flush();
      expect(a.seen).toEqual([
        ["A Faulted", "B Available", "A Charging", "B Charging"],
      ]);
      subscription.apply([station("A")]);
      expect(a.seen).toHaveLength(2);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("waits twice as long each time, at most 30 s, and starts over with a reconnect", async () => {
      const { scope, subscription } = setup();
      scope.join.mockImplementation(async () => Promise.reject(timeout()));
      subscription.subscribe(handler());
      await flush();
      let joins = 1;
      const nextAfter = async (ms: number) => {
        vi.advanceTimersByTime(ms - 1);
        expect(scope.join).toHaveBeenCalledTimes(joins);
        vi.advanceTimersByTime(1);
        expect(scope.join).toHaveBeenCalledTimes(++joins);
        await flush();
      };
      for (const s of [1, 2, 4, 8, 16, 30, 30]) await nextAfter(s * 1_000);
      await subscription.join();
      joins++;
      await nextAfter(1_000);
    });

    it("does not try again once nobody follows", async () => {
      for (const end of ["leave", "clear"] as const) {
        for (const during of ["the call", "the wait"] as const) {
          const { scope, subscription } = setup();
          scope.join.mockRejectedValueOnce(timeout());
          const off = subscription.subscribe(handler());
          if (during === "the wait") await flush();
          if (end === "leave") off();
          else subscription.clear();
          await flush();
          vi.advanceTimersByTime(60_000);
          expect(scope.join, `${end} during ${during}`).toHaveBeenCalledTimes(
            1,
          );
          expect(vi.getTimerCount()).toBe(0);
        }
      }
    });

    it("ignores the outcome of a join that a newer one replaced", async () => {
      for (const outcome of ["answer", "timeout", "unknown scope"] as const) {
        const { scope, subscription } = setup([station("A", "Charging")]);
        let settle: () => void = () => undefined;
        scope.join.mockImplementationOnce(
          () =>
            new Promise((resolve, reject) => {
              settle = () => {
                if (outcome === "answer") {
                  resolve({
                    subscribed: ["summaries"],
                    snapshot: { cps: [], perCp: {}, summaries: [station("A")] },
                  });
                } else {
                  reject(
                    outcome === "timeout"
                      ? timeout()
                      : new RpcFailure("invalid_params", ""),
                  );
                }
              };
            }),
        );
        const a = handler();
        subscription.subscribe(a);
        await subscription.join();
        settle();
        await flush();
        expect(a.seen, outcome).toEqual([["A Charging"]]);
        expect(a.unsupported).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
      }
    });
  });

  it("forgets a station that was removed", async () => {
    const { subscription } = setup();
    subscription.subscribe(handler());
    await flush();
    subscription.remove("A");
    const b = handler();
    subscription.subscribe(b);
    await flush();
    expect(b.seen).toEqual([["B Available"]]);
  });
});
