// Per-station allocation budget (ARCH-13 step 1): the retained heap of one
// idle, never-connected headless station, measured over many stations so the
// per-station figure is stable. A ratchet: the ceiling is the measured value
// plus headroom, so a change that makes every station heavier fails here
// instead of only in a load test. Lower the ceiling when a change makes
// stations lighter; raise it only with the reason in the PR.
//
// What is measured: the JSC heap (heapSize + extraMemorySize, as
// scripts/bench/engineScale.ts reports it) after a full GC, before and after
// constructing N 1.6J stations with one connector, no database and the
// headless services, divided by N. Not measured: a connected socket, loaded
// behaviours, a database, the time it runs (the bench covers those).
import { heapStats } from "bun:jsc";
import { describe, expect, it } from "bun:test";

import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";
import { createChargePoint } from "../createChargePoint";
import { createHeadlessServices } from "../createHeadlessServices";

const STATIONS = 1_000;
/**
 * Retained heap per idle headless station, KiB: 59.8-59.9 measured on
 * 2026-12-24 (Bun 1.4.3, three runs), plus 25 % headroom for GC noise and
 * other runners.
 */
const CEILING_KIB_PER_STATION = 75;

function heapBytes(): number {
  Bun.gc(true);
  const s = heapStats();
  return s.heapSize + s.extraMemorySize;
}

function build(i: number): ChargePoint {
  return createChargePoint(
    `budget-${i}`,
    DefaultBootNotification,
    1,
    "ws://127.0.0.1:9/ocpp",
    null,
    null,
    null,
    {},
    [],
    "OCPP-1.6J",
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {},
    createHeadlessServices(),
  );
}

describe("station heap budget (ARCH-13)", () => {
  it(`keeps an idle headless station under ${CEILING_KIB_PER_STATION} KiB of retained heap`, () => {
    // Warm up: module-level tables and caches are not per-station cost.
    const warm = Array.from({ length: 20 }, (_, i) => build(-1 - i));
    const before = heapBytes();
    const stations: ChargePoint[] = [];
    for (let i = 0; i < STATIONS; i++) stations.push(build(i));
    const after = heapBytes();
    const perStationKiB = (after - before) / STATIONS / 1024;
    // Keep the stations reachable until after the measurement.
    expect(stations).toHaveLength(STATIONS);
    process.stderr.write(
      `[stationHeapBudget] ${perStationKiB.toFixed(1)} KiB per station (ceiling ${CEILING_KIB_PER_STATION})\n`,
    );
    for (const cp of [...warm, ...stations]) cp.dispose();
    // A measurement that sees no growth at all is broken, not a pass.
    expect(perStationKiB).toBeGreaterThan(1);
    expect(perStationKiB).toBeLessThan(CEILING_KIB_PER_STATION);
  }, 120_000);
});
