import { afterEach, describe, expect, it } from "bun:test";
import { OCPPStatus } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import {
  AutoTrafficPlanner,
  defaultAutoTrafficConfig,
  type AutoTrafficConfig,
  type AutoTrafficVehicle,
} from "@ocpp-cp-simulator/core/cp/domain/connector/AutoTraffic";
import { CLIChargePointService } from "../service";
import type { ChargePointInitOptions } from "../types";

/**
 * #603: AutoTraffic draws its idTags from the charge point's pool, starts a
 * cycle only on an Accepted charge point and an Available connector without a
 * transaction, and counts the cycles it skips.
 */

const INIT: ChargePointInitOptions = {
  cpId: "cp-traffic",
  wsUrl: "ws://127.0.0.1:65534/never",
  connectors: 1,
  vendor: "v",
  model: "m",
  basicAuth: null,
  idTags: ["TAG-A", "TAG-B", "TAG-C"],
  idTagDistribution: "round-robin",
};

const CONFIG: AutoTrafficConfig = {
  ...defaultAutoTrafficConfig,
  enabled: true,
  seed: 5,
  minGapSec: 0,
  maxGapSec: 0,
  minDurationSec: 1,
  maxDurationSec: 1,
  requireAuthorize: true,
  cpIndex: 0,
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const services: CLIChargePointService[] = [];

/** A service whose charge point records what traffic does, with no network. */
function station(init: ChargePointInitOptions = INIT) {
  const svc = new CLIChargePointService({ ...init });
  services.push(svc);
  const cp = (svc as unknown as { _chargePoint: Record<string, unknown> })
    ._chargePoint;
  (
    cp as unknown as {
      getConnector(id: number): { status: OCPPStatus } | undefined;
    }
  ).getConnector(1)!.status = OCPPStatus.Available;
  const calls: string[] = [];
  let booted = true;
  Object.defineProperty(cp, "bootAccepted", { get: () => booted });
  cp.authorizeAndWait = async (tag: string) => {
    calls.push(`authorize:${tag}`);
    return "Accepted";
  };
  cp.startTransaction = async (tag: string) => {
    calls.push(`start:${tag}`);
    return { started: true };
  };
  cp.stopTransaction = () => {
    calls.push("stop");
  };
  return {
    svc,
    calls,
    setBooted: (value: boolean) => {
      booted = value;
    },
  };
}

afterEach(() => {
  for (const svc of services.splice(0)) svc.cleanup(true);
});

describe("AutoTraffic on a charge point (#603)", () => {
  it("presents the pool's tags, one per session, for Authorize and the start", async () => {
    const { svc, calls } = station();
    svc.setAutoTrafficConfig(1, CONFIG);
    await wait(2_400);
    // Read before turning the traffic off: disabling drops the runner and
    // its counters.
    const counters = { ...svc.getAutoTrafficCounters(1) };
    svc.setAutoTrafficConfig(1, { ...CONFIG, enabled: false });
    expect(calls.slice(0, 5)).toEqual([
      "authorize:TAG-A",
      "start:TAG-A",
      "stop",
      "authorize:TAG-B",
      "start:TAG-B",
    ]);
    expect(counters.authorizeAccepted).toBeGreaterThan(1);
  });

  it("falls back to the fixed idTag without a pool", async () => {
    const { svc, calls } = station({
      ...INIT,
      idTags: undefined,
      idTagDistribution: undefined,
    });
    svc.setAutoTrafficConfig(1, CONFIG);
    await wait(300);
    svc.setAutoTrafficConfig(1, { ...CONFIG, enabled: false });
    expect(calls.slice(0, 2)).toEqual(["authorize:123456", "start:123456"]);
  });

  it("skips cycles while the charge point is not Accepted", async () => {
    const { svc, calls, setBooted } = station();
    setBooted(false);
    svc.setAutoTrafficConfig(1, CONFIG);
    await wait(300);
    const counters = svc.getAutoTrafficCounters(1);
    expect(calls).toEqual([]);
    expect(counters.skipped).toBeGreaterThan(0);
    expect(counters.consecutiveSkips).toBe(counters.skipped);
    expect(counters.started).toBe(0);
    svc.setAutoTrafficConfig(1, { ...CONFIG, enabled: false });
  });

  it("skips cycles while the connector is not Available", async () => {
    const { svc, calls } = station();
    const connector = (
      svc as unknown as {
        _chargePoint: {
          getConnector(id: number): { status: OCPPStatus } | undefined;
        };
      }
    )._chargePoint.getConnector(1)!;
    connector.status = OCPPStatus.Preparing;
    svc.setAutoTrafficConfig(1, CONFIG);
    await wait(300);
    expect(calls).toEqual([]);
    expect(svc.getAutoTrafficCounters(1).skipped).toBeGreaterThan(0);
    svc.setAutoTrafficConfig(1, { ...CONFIG, enabled: false });
  });

  it("counts only the refused start answer once, not a mid-session 2.x refusal", async () => {
    const { svc } = station();
    const cp = (
      svc as unknown as {
        _chargePoint: {
          notifyStartTransactionNotAccepted(
            connectorId: number,
            status: string,
            stopped: boolean,
            midSession?: boolean,
          ): void;
        };
      }
    )._chargePoint;
    svc.setAutoTrafficConfig(1, {
      ...CONFIG,
      minDurationSec: 60,
      maxDurationSec: 60,
    });
    await wait(300);
    try {
      expect(svc.getAutoTrafficCounters(1)).toMatchObject({
        startAccepted: 1,
        startRejected: 0,
      });
      // An Updated refused after the accepted start: not a start refusal.
      cp.notifyStartTransactionNotAccepted(1, "Blocked", false, true);
      expect(svc.getAutoTrafficCounters(1)).toMatchObject({
        startAccepted: 1,
        startRejected: 0,
      });
      // The refused start answer counts, and only once.
      cp.notifyStartTransactionNotAccepted(1, "Invalid", false);
      cp.notifyStartTransactionNotAccepted(1, "Invalid", false);
      expect(svc.getAutoTrafficCounters(1)).toMatchObject({
        startAccepted: 0,
        startRejected: 1,
      });
    } finally {
      svc.setAutoTrafficConfig(1, { ...CONFIG, enabled: false });
    }
  });

  // #846: the connector's target-SoC auto-stop reaches the runner, so an
  // intent session it ends counts completed; any other end does not.
  it.each([
    ["the target-SoC auto-stop", true, 1],
    ["any other station-side end", false, 0],
  ])(
    "routes the connector auto-stop to the runner: an intent session ended by %s",
    async (_label, autoStop, completed) => {
      const { svc } = station();
      const cp = (
        svc as unknown as {
          _chargePoint: {
            getConnector(id: number): {
              events: {
                emit(event: "autoStopRequested", data: object): void;
              };
            };
            startTransaction: () => Promise<{ started: boolean }>;
          };
        }
      )._chargePoint;
      const config: AutoTrafficConfig = {
        ...CONFIG,
        requireAuthorize: false,
        sessionModel: "intent",
        minDurationSec: 60,
        maxDurationSec: 60,
      };
      cp.startTransaction = async () => {
        // The stub opens no transaction, so the runner sees the session end
        // at its next check (1 s); the auto-stop fires once the session is
        // open and before that check.
        if (autoStop) {
          setTimeout(
            () =>
              cp.getConnector(1).events.emit("autoStopRequested", {
                reason: "targetSocReached",
              }),
            100,
          );
        }
        return { started: true };
      };
      svc.setAutoTrafficConfig(1, config);
      await wait(1_300);
      const counters = { ...svc.getAutoTrafficCounters(1) };
      svc.setAutoTrafficConfig(1, { ...config, enabled: false });
      expect(counters.started).toBeGreaterThan(0);
      expect(counters.completed).toBe(completed);
    },
  );

  it("rebuilds the idTag stream when the traffic is reconfigured", () => {
    const { svc } = station();
    const pickerOf = () =>
      (
        svc as unknown as {
          _autoTrafficPickers: Map<number, { next(): string } | null>;
        }
      )._autoTrafficPickers.get(1)!;
    svc.setAutoTrafficConfig(1, {
      ...CONFIG,
      minGapSec: 3600,
      maxGapSec: 3600,
    });
    expect([pickerOf().next(), pickerOf().next()]).toEqual(["TAG-A", "TAG-B"]);
    svc.setAutoTrafficConfig(1, {
      ...CONFIG,
      minGapSec: 3600,
      maxGapSec: 3600,
      idTagStrategy: "connector-affinity",
    });
    expect([pickerOf().next(), pickerOf().next()]).toEqual(["TAG-A", "TAG-A"]);
    svc.setAutoTrafficConfig(1, { ...CONFIG, enabled: false });
  });

  it("refuses a stop time that is not an ISO 8601 date-time with an offset", () => {
    const { svc } = station();
    for (const stopAt of ["Nov 9 2026", "2026-11-09", "2026-11-09T10:00:00"]) {
      expect(() => svc.setAutoTrafficConfig(1, { ...CONFIG, stopAt })).toThrow(
        /stopAt/,
      );
    }
    svc.setAutoTrafficConfig(1, {
      ...CONFIG,
      minGapSec: 3600,
      maxGapSec: 3600,
      stopAt: "2099-11-09T10:00:00+09:00",
    });
    svc.setAutoTrafficConfig(1, { ...CONFIG, enabled: false });
  });

  it("refuses an invalid stop time", () => {
    const { svc } = station();
    expect(() =>
      svc.setAutoTrafficConfig(1, { ...CONFIG, stopAt: "later" }),
    ).toThrow(/stopAt/);
  });
});

describe("AutoTraffic vehicle pool on a charge point (#627)", () => {
  const POOL: AutoTrafficVehicle[] = [
    {
      weight: 1,
      profileId: "city-ac",
      vehicle: {
        modelName: "City AC",
        batteryCapacityKwh: 35,
        maxChargingPowerKw: 7,
        currentType: "AC",
        phases: 1,
      },
    },
    {
      weight: 1,
      profileId: "fast-dc",
      vehicle: {
        modelName: "Fast DC",
        batteryCapacityKwh: 90,
        maxChargingPowerKw: 120,
        currentType: "DC",
        chargingCurve: [
          { socPercent: 0, powerFraction: 1 },
          { socPercent: 100, powerFraction: 0.2 },
        ],
      },
    },
  ];

  it("makes the connector the drawn vehicle before each start, in the seeded order", async () => {
    const { svc } = station();
    const cp = (
      svc as unknown as {
        _chargePoint: {
          getConnector(id: number): {
            evSettings: {
              modelName: string;
              batteryCapacityKwh: number;
              maxChargingPowerKw: number;
              currentType?: string;
              chargingCurve?: unknown[];
            };
          };
          startTransaction: (tag: string) => Promise<{ started: boolean }>;
        };
      }
    )._chargePoint;
    const atStart: string[] = [];
    cp.startTransaction = async () => {
      // What the meter model reads at the moment the session begins.
      const ev = cp.getConnector(1).evSettings;
      atStart.push(
        `${ev.modelName}/${ev.batteryCapacityKwh}/${ev.maxChargingPowerKw}/${ev.currentType}/${ev.chargingCurve?.length ?? 0}`,
      );
      return { started: true };
    };
    const config: AutoTrafficConfig = { ...CONFIG, vehiclePool: POOL };
    svc.setAutoTrafficConfig(1, config);
    await wait(3_500);
    const counters = { ...svc.getAutoTrafficCounters(1) };
    svc.setAutoTrafficConfig(1, { ...config, enabled: false });
    expect(atStart.length).toBeGreaterThan(1);

    const planner = new AutoTrafficPlanner(config, "cp-traffic", 1);
    const expected = atStart.map(() => {
      const entry = POOL[planner.next().vehicleIndex!]!.vehicle;
      return `${entry.modelName}/${entry.batteryCapacityKwh}/${entry.maxChargingPowerKw}/${entry.currentType}/${entry.chargingCurve?.length ?? 0}`;
    });
    expect(atStart).toEqual(expected);
    const total = Object.values(counters.vehicles ?? {}).reduce(
      (a, b) => a + b,
      0,
    );
    expect(total).toBe(counters.started);
  });

  // #846: a start that does not begin leaves the connector the vehicle it was,
  // and a later Default EV Settings propagation is not blocked by an override
  // the traffic claimed for a session that never was.
  it.each([
    ["is refused", async () => ({ started: false })],
    [
      "throws",
      async () => {
        throw new Error("boom");
      },
    ],
  ])(
    "restores the connector's vehicle when the start %s",
    async (_label, failingStart) => {
      const { svc } = station();
      const cp = (
        svc as unknown as {
          _chargePoint: {
            getConnector(id: number): {
              evSettings: { modelName: string; batteryCapacityKwh: number };
              applyDefaultEvSettings(settings: { modelName: string }): void;
            };
            startTransaction: () => Promise<{ started: boolean }>;
          };
        }
      )._chargePoint;
      const connector = cp.getConnector(1);
      const before = { ...connector.evSettings };
      let attempts = 0;
      cp.startTransaction = () => {
        attempts++;
        return failingStart();
      };
      const config: AutoTrafficConfig = {
        ...CONFIG,
        vehiclePool: [POOL[0]!],
      };
      svc.setAutoTrafficConfig(1, config);
      await wait(300);
      svc.setAutoTrafficConfig(1, { ...config, enabled: false });
      expect(attempts).toBeGreaterThan(0);
      expect(connector.evSettings).toEqual(before);
      connector.applyDefaultEvSettings({ modelName: "Default after" });
      expect(connector.evSettings.modelName).toBe("Default after");
    },
  );

  it("refuses an invalid pool", () => {
    const { svc } = station();
    expect(() =>
      svc.setAutoTrafficConfig(1, { ...CONFIG, vehiclePool: [] }),
    ).toThrow(/vehiclePool/);
  });
});

describe("auto-traffic vehicle behavior (#835)", () => {
  type Probe = {
    getConnector(id: number): {
      evSettings: { vehicleBehavior?: unknown };
      evConnection: string;
      vehicleSnapshot(): { phase: string; elapsedMs: number } | null;
    };
    startTransaction: (tag: string) => Promise<{ started: boolean }>;
  };
  const probe = (svc: CLIChargePointService) =>
    (svc as unknown as { _chargePoint: Probe })._chargePoint;

  it("each session is a new vehicle following the traffic's behavior", async () => {
    const { svc } = station();
    const cp = probe(svc);
    const seen: string[] = [];
    cp.startTransaction = async () => {
      // What the vehicle wants at the instant the session begins.
      const connector = cp.getConnector(1);
      const snapshot = connector.vehicleSnapshot();
      seen.push(
        `${JSON.stringify(connector.evSettings.vehicleBehavior)}|${connector.evConnection}|${snapshot?.phase}|${(snapshot?.elapsedMs ?? -1) < 100}`,
      );
      return { started: true };
    };
    const config: AutoTrafficConfig = {
      ...CONFIG,
      vehicleBehavior: { policy: { type: "delayed", delayMs: 60_000 } },
    };
    svc.setAutoTrafficConfig(1, config);
    await wait(2_500);
    svc.setAutoTrafficConfig(1, { ...config, enabled: false });
    expect(seen.length).toBeGreaterThan(1);
    // The delay counts from each session's start, not from the first one.
    expect(new Set(seen)).toEqual(
      new Set([
        '{"policy":{"type":"delayed","delayMs":60000}}|connected-not-ready|waiting|true',
      ]),
    );
  });

  it("a vehicle that asks at once starts ready", async () => {
    const { svc } = station();
    const cp = probe(svc);
    const seen: string[] = [];
    cp.startTransaction = async () => {
      seen.push(cp.getConnector(1).evConnection);
      return { started: true };
    };
    const config: AutoTrafficConfig = {
      ...CONFIG,
      vehicleBehavior: { preset: "immediate" },
    };
    svc.setAutoTrafficConfig(1, config);
    await wait(1_500);
    svc.setAutoTrafficConfig(1, { ...config, enabled: false });
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set(["connected-ready"]));
  });

  it("a pool vehicle's own behavior wins over the traffic's", async () => {
    const { svc } = station();
    const cp = probe(svc);
    const seen: unknown[] = [];
    cp.startTransaction = async () => {
      seen.push(cp.getConnector(1).evSettings.vehicleBehavior);
      return { started: true };
    };
    const config: AutoTrafficConfig = {
      ...CONFIG,
      vehicleBehavior: { preset: "target-soc" },
      vehiclePool: [
        {
          weight: 1,
          vehicle: {
            modelName: "Overnight car",
            batteryCapacityKwh: 60,
            maxChargingPowerKw: 11,
          },
          vehicleBehavior: { preset: "overnight" },
        },
      ],
    };
    svc.setAutoTrafficConfig(1, config);
    await wait(1_500);
    svc.setAutoTrafficConfig(1, { ...config, enabled: false });
    expect(seen.length).toBeGreaterThan(0);
    expect(
      seen.every((b) => JSON.stringify(b) === '{"preset":"overnight"}'),
    ).toBe(true);
  });

  it("a start that does not begin unplugs the vehicle it plugged in", async () => {
    const { svc } = station();
    const cp = probe(svc);
    let attempts = 0;
    cp.startTransaction = async () => {
      attempts++;
      return { started: false };
    };
    const config: AutoTrafficConfig = {
      ...CONFIG,
      vehicleBehavior: { preset: "immediate" },
    };
    svc.setAutoTrafficConfig(1, config);
    await wait(300);
    svc.setAutoTrafficConfig(1, { ...config, enabled: false });
    expect(attempts).toBeGreaterThan(0);
    const connector = cp.getConnector(1);
    expect(connector.evConnection).toBe("disconnected");
    expect(connector.evSettings.vehicleBehavior).toBeUndefined();
  });

  it("refuses a behavior that cannot run", () => {
    const { svc } = station();
    expect(() =>
      svc.setAutoTrafficConfig(1, {
        ...CONFIG,
        vehicleBehavior: { preset: "nope" } as never,
      }),
    ).toThrow(/vehicleBehavior/);
  });
});
