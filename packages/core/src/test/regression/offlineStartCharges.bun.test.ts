import { afterEach, describe, expect, test } from "bun:test";
import type { ChargePoint } from "../../cp/domain/charge-point/ChargePoint";
import { runBehavior, type BehaviorRun } from "../behavior/runBehavior";

/**
 * #1693: an OCPP 1.6 transaction that the station authorized while it is
 * offline charges at once (Part 2 §3.5), not only after the
 * StartTransaction.conf that comes when the station is online again. An id
 * that the offline rules refuse (§3.5.4) gets no energy.
 */

let runs: BehaviorRun[] = [];
afterEach(async () => {
  for (const r of runs) await r.dispose();
  runs = [];
});

type Version = "1.6" | "2.0.1" | "2.1";
type Verdict = "Accepted" | "Invalid";

async function station(
  version: Version,
  keys: Record<string, string> = {},
  options: { verdict?: Verdict; silentStart?: boolean } = {},
): Promise<BehaviorRun> {
  const run = await runBehavior({
    version,
    seed: "offline-start",
    responders: {
      StartTransaction: () =>
        options.silentStart
          ? "silent"
          : {
              transactionId: 42,
              idTagInfo: { status: options.verdict ?? "Accepted" },
            },
    },
    beforeConnect: (cp) => {
      for (const [key, value] of Object.entries(keys))
        cp.configuration.applyChange(key, value);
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

/** Without a connection until `online`. */
async function offline(run: BehaviorRun): Promise<void> {
  run.cp.disconnect();
  await run.settle();
  expect(run.cp.isOnline()).toBe(false);
}

async function online(run: BehaviorRun): Promise<void> {
  run.cp.connect();
  await run.settle();
  await run.advanceInSteps(2_000, 1_000);
}

const watts = (cp: ChargePoint) =>
  cp.getConnector(1)!.operatingPoint().offeredW;

const cached = (status: string) => (cp: ChargePoint) =>
  void cp.authorization.seedCache([{ idToken: "TAG", status } as never]);
const listed = (status: string) => (cp: ChargePoint) =>
  void cp.localAuthListManager.applyFull(
    1,
    [{ idTag: "TAG", idTagInfo: { status } } as never],
    { localAuthListMaxLength: 10, sendLocalListMaxLength: 10 },
  );

describe("1.6: a start while the station is offline (#1693)", () => {
  const cases: ReadonlyArray<
    [string, Record<string, string>, (cp: ChargePoint) => void, string]
  > = [
    ["an unknown id", {}, () => {}, "Available"],
    [
      "an unknown id, AllowOfflineTxForUnknownId",
      { AllowOfflineTxForUnknownId: "true" },
      () => {},
      "Charging",
    ],
    [
      "an accepted id in the cache",
      { AuthorizationCacheEnabled: "true" },
      cached("Accepted"),
      "Charging",
    ],
    [
      "an accepted id in the cache, LocalAuthorizeOffline off",
      { AuthorizationCacheEnabled: "true", LocalAuthorizeOffline: "false" },
      cached("Accepted"),
      "Available",
    ],
    [
      "a blocked id in the cache, AllowOfflineTxForUnknownId",
      { AuthorizationCacheEnabled: "true", AllowOfflineTxForUnknownId: "true" },
      cached("Blocked"),
      "Available",
    ],
    ["an accepted id in the local list", {}, listed("Accepted"), "Charging"],
    [
      "a blocked id in the local list, AllowOfflineTxForUnknownId",
      { AllowOfflineTxForUnknownId: "true" },
      listed("Blocked"),
      "Available",
    ],
    [
      "an id nobody asked about (AuthorizeBeforeLocalStart off), unknown offline",
      { AuthorizeBeforeLocalStart: "false" },
      () => {},
      "Preparing",
    ],
    [
      "an id nobody asked about (AuthorizeBeforeLocalStart off), accepted offline",
      {
        AuthorizeBeforeLocalStart: "false",
        AllowOfflineTxForUnknownId: "true",
      },
      () => {},
      "Charging",
    ],
  ];
  test.each(cases)("%s", async (_name, keys, prepare, status) => {
    const run = await station("1.6", keys);
    prepare(run.cp);
    await offline(run);
    const connector = run.cp.getConnector(1)!;
    const before = connector.status;
    await run.cp.startTransaction("TAG", 1);
    await run.advanceInSteps(60_000, 10_000);
    const charges = status === "Charging";
    expect(connector.status as string).toBe(
      status === "Available" ? before : status,
    );
    expect(connector.hasRunningTransaction).toBe(status !== "Available");
    expect(watts(run.cp) > 0).toBe(charges);
    expect(connector.meterValue).toBe(charges ? 600 : 0);
  });
});

const ALLOW = { AllowOfflineTxForUnknownId: "true" };

test("1.6: the messages of the outage are delivered, and the accepted conf changes nothing", async () => {
  const run = await station("1.6", {
    ...ALLOW,
    MeterValueSampleInterval: "60",
  });
  await offline(run);
  await run.cp.startTransaction("TAG", 1);
  await run.advanceInSteps(120_000, 10_000);
  expect(run.callsOf("StartTransaction")).toHaveLength(0);
  await online(run);

  expect(run.callsOf("StartTransaction")).toHaveLength(1);
  const energy = run.callsOf("MeterValues").map(
    (f) =>
      (
        f.payload as {
          meterValue: [{ sampledValue: [{ value: string }] }];
        }
      ).meterValue[0].sampledValue[0].value,
  );
  expect(energy).toEqual(["600", "1200"]);
  const connector = run.cp.getConnector(1)!;
  expect(connector.status as string).toBe("Charging");
  expect(connector.transaction?.id).toBe(42);
});

test("1.6: an id refused in the conf ends the transaction as before", async () => {
  const run = await station("1.6", ALLOW, { verdict: "Invalid" });
  await offline(run);
  await run.cp.startTransaction("TAG", 1);
  await run.advanceInSteps(60_000, 10_000);
  await online(run);
  expect(run.cp.getConnector(1)!.hasRunningTransaction).toBe(false);
  expect(run.callsOf("StopTransaction")[0]?.payload).toMatchObject({
    transactionId: 42,
    reason: "DeAuthorized",
  });
});

test("1.6: an EV that is not ready is SuspendedEV", async () => {
  const run = await station("1.6", ALLOW);
  await offline(run);
  run.cp.evPlugIn(1);
  run.cp.evSetReady(1, false);
  await run.cp.startTransaction("TAG", 1);
  const connector = run.cp.getConnector(1)!;
  expect(connector.status as string).toBe("SuspendedEV");
  run.cp.evSetReady(1, true);
  expect(connector.status as string).toBe("Charging");
});

test("1.6: a limit of 0 still holds when the conf comes", async () => {
  const run = await station("1.6", ALLOW);
  await offline(run);
  run.cp.applyChargingProfile(
    {
      chargingProfileId: 1,
      connectorId: 1,
      stackLevel: 0,
      chargingProfilePurpose: "TxDefaultProfile",
      chargingProfileKind: "Relative",
      chargingRateUnit: "W",
      chargingSchedulePeriods: [{ startPeriod: 0, limit: 0 }],
    } as never,
    "SetChargingProfile",
  );
  await run.cp.startTransaction("TAG", 1);
  await run.advanceInSteps(60_000, 10_000);
  const connector = run.cp.getConnector(1)!;
  expect(connector.status as string).toBe("SuspendedEVSE");
  await online(run);
  expect(connector.transaction?.id).toBe(42);
  expect(connector.status as string).toBe("SuspendedEVSE");
});

test("1.6: the connection is lost before the conf: the transaction charges", async () => {
  const run = await station("1.6", {}, { silentStart: true });
  void run.cp.startTransaction("TAG", 1);
  await run.settle();
  const connector = run.cp.getConnector(1)!;
  expect(run.callsOf("StartTransaction")).toHaveLength(1);
  expect(connector.status as string).toBe("Preparing");
  await offline(run);
  expect(connector.status as string).toBe("Charging");
});

test("1.6 online: the conf decides, as before", async () => {
  const run = await station("1.6", {}, { silentStart: true });
  void run.cp.startTransaction("TAG", 1);
  await run.advanceInSteps(20_000, 10_000);
  const connector = run.cp.getConnector(1)!;
  expect(connector.status as string).toBe("Preparing");
  expect(connector.meterValue).toBe(0);
});

test.each(["2.0.1", "2.1"] as const)(
  "%s: a start while offline charges too",
  async (version) => {
    const run = await station(version, ALLOW);
    await offline(run);
    run.cp.evPlugIn(1);
    await run.cp.startTransaction("TAG", 1);
    await run.advanceInSteps(60_000, 10_000);
    expect(run.cp.getConnector(1)!.meterValue).toBe(600);
  },
);
