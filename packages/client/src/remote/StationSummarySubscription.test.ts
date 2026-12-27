import { describe, expect, it, vi } from "vitest";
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
});
