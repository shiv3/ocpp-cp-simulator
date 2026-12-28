// Mixes of what the written cases do (cases.ts), drawn from a seed.
import type { EVSettings } from "../../cp/domain/connector/EVSettings";
import {
  arrival,
  build,
  clearProfiles,
  discharge,
  MEASURANDS,
  MINUTE,
  reset,
  setProfile,
  VERSIONS,
  type Action,
  type EquivalenceCase,
  type Script,
} from "./cases";

/** mulberry32: a small stream of numbers in [0, 1). */
function draws(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** A station with one to four connectors and an hour of anything. */
export function mixedCase(seed: number): EquivalenceCase {
  const next = draws(seed);
  const int = (lo: number, hi: number): number =>
    lo + Math.floor(next() * (hi - lo + 1));
  const pick = <T>(list: readonly T[]): T => list[int(0, list.length - 1)]!;
  const version = pick(VERSIONS);
  const connectors = int(1, 4);
  const minutes = 45;
  const vehicle = (): Partial<EVSettings> => ({
    batteryCapacityKwh: int(20, 90),
    maxChargingPowerKw: int(7, 120),
    initialSoc: int(5, 70),
    targetSoc: int(71, 100),
    currentType: "DC",
    bidirectional: { maxDischargePowerKw: 10, minSocPercent: int(0, 30) },
    chargingCurve: [
      { socPercent: 0, powerFraction: 1 },
      { socPercent: int(40, 80), powerFraction: 1 },
      { socPercent: 100, powerFraction: 0.1 + next() * 0.4 },
    ],
    vehicleBehavior: pick([
      undefined,
      { policy: { type: "immediate" as const } },
      { policy: { type: "target-soc" as const }, stopWhenDone: next() < 0.5 },
      {
        policy: { type: "target-soc" as const },
        intent: { requestedEnergyWh: int(500, 20_000) },
      },
      { policy: { type: "delayed" as const, delayMs: int(1, 400_000) } },
      {
        policy: {
          type: "manual-suspend" as const,
          pauses: [{ afterMs: int(1, 900_000), durationMs: int(1, 300_000) }],
        },
      },
      {
        policy: {
          type: "demand-steps" as const,
          steps: [
            { afterMs: int(1, 600) * 1_000, maxPowerW: int(0, 50_000) },
            { afterMs: int(1, 1_200_000), maxPowerW: null },
          ],
        },
      },
      {
        policy: {
          type: "scheduled-window" as const,
          // The run starts at 06:00.
          windows: [{ startMinute: int(355, 380), endMinute: int(381, 400) }],
        },
      },
      {
        policy: { type: "departure-planned" as const },
        intent: {
          requestedEnergyWh: int(500, 15_000),
          departureAfterMs: int(300_000, 1_500_000),
        },
        stopWhenDone: next() < 0.5,
      },
    ]),
  });
  const discharges = version === "2.1" && next() < 0.5;
  const script: Script = discharges
    ? [{ atMs: 100, action: discharge(-int(500, 9_000)) }]
    : [];
  for (let connector = 1; connector <= connectors; connector++) {
    script.push(...arrival(int(0, 6 * MINUTE), connector, vehicle()));
    // Some leave, and another vehicle comes.
    if (next() < 0.6) {
      const leaves = int(12 * MINUTE, 28 * MINUTE);
      script.push(
        { atMs: leaves, action: { do: "stop", connector } },
        { atMs: leaves + int(0, 5_000), action: { do: "unplug", connector } },
        ...arrival(leaves + int(6_000, 5 * MINUTE), connector, vehicle()),
      );
    }
  }
  for (let i = int(6, 16); i > 0; i--) {
    const connector = int(1, connectors);
    // Half of them on a full second, where they meet the timers.
    const atMs =
      next() < 0.5
        ? int(1, minutes * 60 - 1) * 1_000
        : int(1, minutes * MINUTE);
    const actions: Array<() => Action> = [
      () => ({ do: "look" }),
      () => ({ do: "sample", connector }),
      () => ({ do: "ready", connector, ready: next() < 0.5 }),
      () => ({
        do: "vehicle",
        connector,
        settings: { maxChargingPowerKw: int(5, 100) },
      }),
      () =>
        setProfile(version, connector, int(1, 20), [
          [0, int(0, 60_000)],
          [int(1, 400), int(0, 60_000)],
          [int(401, 900), int(0, 60_000)],
        ]),
      () => clearProfiles(),
      () => ({
        do: "externalLimit",
        connector,
        maxPowerW: int(0, 60_000),
        ttlMs: int(1_000, 500_000),
      }),
      () => ({ do: "status", connector, status: "Faulted" }),
      () => ({ do: "status", connector, status: "Charging" }),
      () => ({ do: "disconnect" }),
      () => ({ do: "connect" }),
      () => ({ do: "drop" }),
      () => reset(version, next() < 0.5),
      () => ({
        do: "configure",
        key: "MeterValueSampleInterval",
        value: String(int(5, 120)),
      }),
    ];
    script.push({ atMs, action: pick(actions)() });
  }
  return {
    ...build(`mix ${seed}`, version, script, {
      connectors,
      minutes,
      powerW: int(11_000, 100_000),
      ...(discharges ? { dischargeW: 10_000 } : {}),
      ...(next() < 0.6 ? { sharedW: int(20_000, 150_000) } : {}),
      ...(next() < 0.3 ? { strategySeconds: int(1, 30) } : {}),
      ...(next() < 0.2 ? { staysPreparing: true } : {}),
      ...(next() < 0.3
        ? {
            meter: {
              ...(next() < 0.2 ? { export: { powerW: int(500, 9_000) } } : {}),
              seed,
              fluctuation: { powerPct: int(1, 10) },
              rampUp: { shape: "linear" as const, durationSeconds: int(5, 90) },
            },
          }
        : {}),
      configuration:
        next() < 0.4
          ? [
              ["ClockAlignedDataInterval", String(pick([60, 300, 900]))],
              ["MeterValuesAlignedData", MEASURANDS],
            ]
          : [],
    }),
  };
}
