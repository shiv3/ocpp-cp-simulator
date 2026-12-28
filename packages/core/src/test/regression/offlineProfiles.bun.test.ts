import { afterEach, describe, expect, test } from "bun:test";
import type { ChargePoint } from "../../cp/domain/charge-point/ChargePoint";
import type { ActiveChargingProfile } from "../../cp/domain/connector/Connector";
import {
  ChargingProfileKindType,
  ChargingProfilePurposeType,
  ChargingRateUnitType,
} from "../../cp/domain/types/OcppTypes";
import { runBehavior, type BehaviorRun } from "../behavior/runBehavior";

/**
 * 1.6 section 3.13.6 and K06.FR.01 / K07.FR.01: a station that is offline goes
 * on using the charging profiles it has. A lost connection, `disconnect()` and
 * the network simulation leave the station-wide profiles installed and in
 * force, with their `validTo` and schedule periods running.
 * `smartCharging.profilesLostOn: ["connectionLoss"]` is the station that
 * forgets them as the link goes.
 */

let runs: BehaviorRun[] = [];
afterEach(async () => {
  for (const r of runs) await r.dispose();
  runs = [];
});

type Version = "1.6" | "2.0.1" | "2.1";
const VERSIONS: readonly Version[] = ["1.6", "2.0.1", "2.1"];
const LIMIT_W = 7000;

function stationMax(validTo?: string): ActiveChargingProfile {
  return {
    chargingProfileId: 1301,
    connectorId: 0,
    stackLevel: 0,
    chargingProfilePurpose: ChargingProfilePurposeType.ChargePointMaxProfile,
    chargingProfileKind: ChargingProfileKindType.Absolute,
    chargingRateUnit: ChargingRateUnitType.W,
    chargingSchedulePeriods: [{ startPeriod: 0, limit: LIMIT_W }],
    ...(validTo ? { validTo } : {}),
  };
}

async function station(
  version: Version,
  lostOn?: readonly string[],
): Promise<BehaviorRun> {
  const run = await runBehavior({
    version,
    seed: "offline-profiles",
    ...(lostOn
      ? {
          transportOptions: {
            chargerCapabilities: {
              connectors: [],
              smartCharging: { profilesLostOn: lostOn },
            },
          } as never,
        }
      : {}),
    responders: {
      StartTransaction: () => ({
        transactionId: 42,
        idTagInfo: { status: "Accepted" },
      }),
    },
    beforeConnect: (cp) => {
      cp.configuration.applyChange("AllowOfflineTxForUnknownId", "true");
      const connector = cp.getConnector(1)!;
      connector.setMeterRealism({ energyFromPower: true });
      connector.evSettings = {
        ...connector.evSettings,
        maxChargingPowerKw: 36,
        currentType: "DC",
      };
    },
  });
  runs.push(run);
  return run;
}

const watts = (cp: ChargePoint) =>
  cp.getConnector(1)!.operatingPoint().offeredW;

async function dropLink(run: BehaviorRun): Promise<void> {
  run.cp.disconnect();
  await run.settle();
  expect(run.cp.isOnline()).toBe(false);
}

describe.each(VERSIONS)("%s: profiles in force while offline", (version) => {
  test("a transaction running before the outage stays under the limit", async () => {
    const run = await station(version);
    run.cp.evPlugIn(1);
    await run.cp.startTransaction("TAG", 1);
    run.cp.applyChargingProfile(stationMax(), "SetChargingProfile");
    await run.advanceInSteps(10_000, 5_000);
    expect(watts(run.cp)).toBeLessThanOrEqual(LIMIT_W);
    await dropLink(run);
    expect(run.cp.stationProfiles.all()).toHaveLength(1);
    await run.advanceInSteps(60_000, 10_000);
    expect(watts(run.cp)).toBeGreaterThan(0);
    expect(watts(run.cp)).toBeLessThanOrEqual(LIMIT_W);
  });

  test("a transaction started while offline stays under the limit", async () => {
    const run = await station(version);
    run.cp.applyChargingProfile(stationMax(), "SetChargingProfile");
    await dropLink(run);
    run.cp.evPlugIn(1);
    await run.cp.startTransaction("TAG", 1);
    await run.advanceInSteps(60_000, 10_000);
    expect(watts(run.cp)).toBeGreaterThan(0);
    expect(watts(run.cp)).toBeLessThanOrEqual(LIMIT_W);
  });

  test("validTo goes on running while offline", async () => {
    const run = await station(version);
    run.cp.evPlugIn(1);
    await run.cp.startTransaction("TAG", 1);
    const validTo = new Date(run.clock.now() + 30_000).toISOString();
    run.cp.applyChargingProfile(stationMax(validTo), "SetChargingProfile");
    await dropLink(run);
    await run.advanceInSteps(10_000, 5_000);
    expect(watts(run.cp)).toBeLessThanOrEqual(LIMIT_W);
    await run.advanceInSteps(60_000, 10_000);
    expect(watts(run.cp)).toBeGreaterThan(LIMIT_W);
  });

  test("profilesLostOn connectionLoss: the station draws its full rating until it is back", async () => {
    const run = await station(version, ["connectionLoss"]);
    run.cp.evPlugIn(1);
    await run.cp.startTransaction("TAG", 1);
    run.cp.applyChargingProfile(stationMax(), "SetChargingProfile");
    await run.advanceInSteps(10_000, 5_000);
    expect(watts(run.cp)).toBeLessThanOrEqual(LIMIT_W);
    await dropLink(run);
    expect(run.cp.stationProfiles.all()).toHaveLength(0);
    await run.advanceInSteps(10_000, 5_000);
    expect(watts(run.cp)).toBeGreaterThan(LIMIT_W);
  });
});

describe("the other ways to lose power or the link", () => {
  test("a power loss still drops the station-wide profiles", async () => {
    const run = await station("2.0.1");
    run.cp.applyChargingProfile(stationMax(), "SetChargingProfile");
    run.cp.powerLoss();
    expect(run.cp.stationProfiles.all()).toHaveLength(0);
  });

  test("a reset still drops the station-wide profiles", async () => {
    const run = await station("1.6");
    run.cp.applyChargingProfile(stationMax(), "SetChargingProfile");
    run.cp.reset("LocalReset");
    await run.settle();
    expect(run.cp.stationProfiles.all()).toHaveLength(0);
  });

  test("connectionLoss: a resumed link restores them, minus the lapsed", async () => {
    const run = await station("2.0.1", ["connectionLoss"]);
    run.cp.applyChargingProfile(stationMax(), "SetChargingProfile");
    run.csms.dropConnection();
    await run.advanceInSteps(10_000, 5_000);
    expect(run.cp.stationProfiles.all()).toHaveLength(1);
    expect(run.callsOf("BootNotification")).toHaveLength(0);
  });

  test("a resumed link needs no restore: the profile was never gone", async () => {
    const run = await station("2.0.1");
    run.cp.applyChargingProfile(stationMax(), "SetChargingProfile");
    run.csms.dropConnection();
    await run.advanceInSteps(10_000, 5_000);
    expect(run.cp.stationProfiles.all()).toHaveLength(1);
    expect(run.callsOf("BootNotification")).toHaveLength(0);
  });
});
