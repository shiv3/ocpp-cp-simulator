import { describe, expect, it } from "vitest";
import { VirtualClock } from "../../../shared/clock";
import { StationTimers } from "../../services/StationTimers";
import {
  DEFAULT_TTL_MS,
  ExternalLimitError,
  ExternalLimitStore,
  externalLimitsOf,
  MAX_SOURCES_PER_CONNECTOR,
  MAX_TTL_MS,
  type ExternalLimitChangeReason,
} from "../ExternalLimitStore";
import { createChargePoint } from "../../../infrastructure/charge-point/createChargePoint";
import { DefaultBootNotification } from "../../types/OcppTypes";
import { OCPPStatus } from "../../types/OcppTypes";

const START = Date.UTC(2030, 0, 1);

function makeStore(connectors = [1, 2]) {
  const clock = new VirtualClock({ start: START });
  const timers = new StationTimers(clock);
  const store = new ExternalLimitStore(clock, timers, (id) =>
    connectors.includes(id),
  );
  const changes: Array<[number, ExternalLimitChangeReason]> = [];
  store.onChange((id, reason) => changes.push([id, reason]));
  return { clock, store, changes, timers };
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    if (e instanceof ExternalLimitError) return e.code;
    throw e;
  }
  return undefined;
}

describe("ExternalLimitStore (#931)", () => {
  it("leases are station state and their expiry a station timer", () => {
    const { store, timers } = makeStore();
    store.set({ connectorId: 1, source: "ems", maxPowerW: 1000, ttlMs: 5000 });
    expect(timers.armed()).toEqual(["externalLimit:1:ems"]);
    expect(Object.keys(timers.station.get("externalLimits")!.leases)).toEqual([
      "1:ems",
    ]);
    store.dispose();
    expect(timers.armed()).toEqual([]);
    expect(timers.station.get("externalLimits")).toBeUndefined();
  });

  it("a connector without limits has no term", () => {
    const { store } = makeStore();
    expect(store.term(1)).toBeUndefined();
    expect(store.list()).toEqual([]);
  });

  it("set stores a lease with the default TTL on the simulation clock", () => {
    const { store, changes } = makeStore();
    const lease = store.set({ connectorId: 1, source: "ems", maxPowerW: 6000 });
    expect(lease).toEqual({
      connectorId: 1,
      source: "ems",
      maxPowerW: 6000,
      side: "grid",
      setAt: START,
      validUntil: START + DEFAULT_TTL_MS,
    });
    expect(store.term(1)).toEqual({
      limits: [{ maxPowerW: 6000, maxCurrentA: undefined, side: "grid" }],
      until: START + DEFAULT_TTL_MS,
    });
    expect(store.term(2)).toBeUndefined();
    expect(changes).toEqual([[1, "set"]]);
  });

  it("the limit falls away when the lease runs out, and only then", async () => {
    const { clock, store, changes } = makeStore();
    store.set({ connectorId: 1, source: "ems", maxPowerW: 6000, ttlMs: 5000 });
    await clock.advanceBy(4999);
    expect(store.term(1)).toBeDefined();
    await clock.advanceBy(1);
    expect(store.term(1)).toBeUndefined();
    expect(store.list()).toEqual([]);
    expect(changes).toEqual([
      [1, "set"],
      [1, "expire"],
    ]);
  });

  it("renew extends the lease and keeps the limit", async () => {
    const { clock, store, changes } = makeStore();
    store.set({ connectorId: 1, source: "ems", maxCurrentA: 16, ttlMs: 5000 });
    await clock.advanceBy(4000);
    const renewed = store.renew(1, "ems", { ttlMs: 5000 });
    expect(renewed.maxCurrentA).toBe(16);
    expect(renewed.validUntil).toBe(START + 9000);
    await clock.advanceBy(4000); // t = 8 000: past the first lease
    expect(store.term(1)).toBeDefined();
    await clock.advanceBy(1000); // t = 9 000
    expect(store.term(1)).toBeUndefined();
    expect(changes.map(([, r]) => r)).toEqual(["set", "renew", "expire"]);
  });

  it("renew of an unknown limit is not_found", () => {
    const { store } = makeStore();
    expect(codeOf(() => store.renew(1, "ems"))).toBe("not_found");
  });

  it("validUntil is an absolute simulation-clock time", async () => {
    const { clock, store } = makeStore();
    store.set({
      connectorId: 2,
      source: "ems",
      maxPowerW: 1000,
      validUntil: START + 250,
    });
    await clock.advanceTo(START + 249);
    expect(store.list(2)).toHaveLength(1);
    await clock.advanceTo(START + 250);
    expect(store.list(2)).toHaveLength(0);
  });

  it("the same source replaces its own limit; other sources stay", () => {
    const { store } = makeStore();
    store.set({ connectorId: 1, source: "a", maxPowerW: 7000 });
    store.set({ connectorId: 1, source: "b", maxPowerW: 5000 });
    store.set({
      connectorId: 1,
      source: "a",
      maxPowerW: 9000,
      side: "vehicle",
    });
    expect(store.list(1).map((l) => [l.source, l.maxPowerW, l.side])).toEqual([
      ["a", 9000, "vehicle"],
      ["b", 5000, "grid"],
    ]);
  });

  it("a replaced lease's old timer does not drop the new limit", async () => {
    const { clock, store } = makeStore();
    store.set({ connectorId: 1, source: "a", maxPowerW: 7000, ttlMs: 1000 });
    store.set({ connectorId: 1, source: "a", maxPowerW: 7000, ttlMs: 5000 });
    await clock.advanceBy(2000);
    expect(store.term(1)).toBeDefined();
  });

  it("clear removes one source or all, and is idempotent", () => {
    const { store, changes } = makeStore();
    store.set({ connectorId: 1, source: "a", maxPowerW: 7000 });
    store.set({ connectorId: 1, source: "b", maxPowerW: 5000 });
    expect(store.clear(1, "a")).toBe(1);
    expect(store.list(1).map((l) => l.source)).toEqual(["b"]);
    expect(store.clear(1, "a")).toBe(0);
    expect(store.clear(1)).toBe(1);
    expect(store.term(1)).toBeUndefined();
    expect(changes.map(([, r]) => r)).toEqual(["set", "set", "clear", "clear"]);
  });

  it("rejects bad requests with invalid_params", () => {
    const { store } = makeStore();
    const bad = [
      () => store.set({ connectorId: 3, source: "a", maxPowerW: 1 }),
      () => store.set({ connectorId: 0, source: "a", maxPowerW: 1 }),
      () => store.set({ connectorId: 1, source: "A b", maxPowerW: 1 }),
      () => store.set({ connectorId: 1, source: "x".repeat(65), maxPowerW: 1 }),
      () => store.set({ connectorId: 1, source: "a" }),
      () => store.set({ connectorId: 1, source: "a", maxPowerW: -1 }),
      () => store.set({ connectorId: 1, source: "a", maxCurrentA: Infinity }),
      () => store.set({ connectorId: 1, source: "a", maxPowerW: NaN }),
      () =>
        store.set({
          connectorId: 1,
          source: "a",
          maxPowerW: 1,
          side: "dc" as "grid",
        }),
      () => store.set({ connectorId: 1, source: "a", maxPowerW: 1, ttlMs: 0 }),
      () =>
        store.set({
          connectorId: 1,
          source: "a",
          maxPowerW: 1,
          ttlMs: MAX_TTL_MS + 1,
        }),
      () =>
        store.set({
          connectorId: 1,
          source: "a",
          maxPowerW: 1,
          ttlMs: 10,
          validUntil: START + 10,
        }),
      () =>
        store.set({
          connectorId: 1,
          source: "a",
          maxPowerW: 1,
          validUntil: START,
        }),
    ];
    for (const fn of bad) expect(codeOf(fn)).toBe("invalid_params");
    expect(store.list()).toEqual([]);
  });

  it("caps the number of sources per connector", () => {
    const { store } = makeStore();
    for (let i = 0; i < MAX_SOURCES_PER_CONNECTOR; i++) {
      store.set({ connectorId: 1, source: `s${i}`, maxPowerW: 1000 });
    }
    expect(
      codeOf(() =>
        store.set({ connectorId: 1, source: "one-more", maxPowerW: 1 }),
      ),
    ).toBe("invalid_params");
    // Replacing an existing source is still allowed.
    store.set({ connectorId: 1, source: "s0", maxPowerW: 500 });
  });

  it("dispose drops limits and timers silently", async () => {
    const { clock, store, changes } = makeStore();
    store.set({ connectorId: 1, source: "a", maxPowerW: 1000, ttlMs: 10 });
    store.dispose();
    await clock.advanceBy(100);
    expect(store.term(1)).toBeUndefined();
    expect(changes).toEqual([[1, "set"]]);
  });
});

describe("ChargePoint external limits (#931)", () => {
  function station() {
    const clock = new VirtualClock({ start: START });
    const cp = createChargePoint(
      "cp-ext",
      DefaultBootNotification,
      2,
      "ws://localhost:8080",
      null,
      null,
      null,
      {},
      [],
      "OCPP-1.6J",
      {},
      undefined,
      undefined,
      undefined,
      undefined,
      { clock },
    );
    return { clock, cp };
  }

  it("a lease caps the connector's operating point and recovers on expiry", async () => {
    const { clock, cp } = station();
    const connector = cp.getConnector(1)!;
    connector.status = OCPPStatus.Charging;
    const before = connector.operatingPoint();
    expect(before.externalCapW).toBe(Infinity);

    externalLimitsOf(cp).set({
      connectorId: 1,
      source: "site",
      maxPowerW: 3000,
      ttlMs: 10_000,
    });
    const capped = connector.operatingPoint();
    expect(capped.boundW).toBe(Math.min(before.boundW, 3000));
    expect(capped.externalCapW).toBe(3000);
    // The other connector is not affected.
    expect(cp.getConnector(2)!.operatingPoint().externalCapW).toBe(Infinity);

    await clock.advanceBy(10_000);
    const recovered = connector.operatingPoint();
    expect(recovered.externalCapW).toBe(Infinity);
    expect(recovered.boundW).toBe(before.boundW);
    expect(externalLimitsOf(cp)).toBe(externalLimitsOf(cp));
    cp.dispose();
  });
});

describe("ExternalLimitStore onExpiry fallback (#931 D5)", () => {
  it("a lease with onExpiry falls back to that cap, which holds until cleared", async () => {
    const { clock, store, changes } = makeStore();
    store.set({
      connectorId: 1,
      source: "ems",
      maxPowerW: 11000,
      ttlMs: 1000,
      onExpiry: { maxPowerW: 4000 },
    });
    expect(store.term(1)?.limits[0].maxPowerW).toBe(11000);
    await clock.advanceBy(1000);
    expect(store.term(1)).toEqual({
      limits: [{ maxPowerW: 4000, maxCurrentA: undefined, side: "grid" }],
    });
    expect(store.list(1)).toEqual([
      {
        connectorId: 1,
        source: "ems",
        maxPowerW: 4000,
        side: "grid",
        setAt: START + 1000,
        validUntil: null,
        fallback: true,
      },
    ]);
    // A day later it still holds; renew is refused, clear removes it.
    await clock.advanceBy(MAX_TTL_MS);
    expect(store.term(1)?.limits[0].maxPowerW).toBe(4000);
    expect(codeOf(() => store.renew(1, "ems"))).toBe("invalid_params");
    expect(store.clear(1, "ems")).toBe(1);
    expect(store.term(1)).toBeUndefined();
    expect(changes.map(([, r]) => r)).toEqual(["set", "expire", "clear"]);
  });

  it("setting the limit again replaces the fallback with a fresh lease", async () => {
    const { clock, store } = makeStore();
    store.set({
      connectorId: 1,
      source: "ems",
      maxPowerW: 9000,
      ttlMs: 10,
      onExpiry: { maxCurrentA: 6 },
    });
    await clock.advanceBy(10);
    expect(store.list(1)[0].fallback).toBe(true);
    store.set({ connectorId: 1, source: "ems", maxPowerW: 9000, ttlMs: 50 });
    expect(store.list(1)[0]).toMatchObject({ maxPowerW: 9000 });
    await clock.advanceBy(50);
    expect(store.term(1)).toBeUndefined();
  });

  it("refuses an empty or negative fallback", () => {
    const { store } = makeStore();
    const base = { connectorId: 1, source: "ems", maxPowerW: 1000 };
    expect(codeOf(() => store.set({ ...base, onExpiry: {} }))).toBe(
      "invalid_params",
    );
    expect(
      codeOf(() => store.set({ ...base, onExpiry: { maxPowerW: -1 } })),
    ).toBe("invalid_params");
  });
});
