// Runs under `bun test`: a real station with a fake CSMS on a real socket.
import { afterEach, describe, expect, it } from "bun:test";

import type { SmartChargingPolicy } from "../../cp/domain/charge-point/smartChargingPolicy";
import { externalLimitsOf } from "../../cp/domain/charge-point/ExternalLimitStore";
import { OCPPStatus } from "../../cp/domain/types/OcppTypes";
import { Rig } from "./rig";

/**
 * `chargerCapabilities.smartCharging`: what the station accepts of the
 * charging profiles a CSMS sends, whether a limit reaches the vehicle, and
 * when the profiles are forgotten.
 */
const rigs: Rig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const station = (
  smartCharging: SmartChargingPolicy | undefined,
  version: "1.6" | "2.0.1" = "1.6",
): Promise<Rig> =>
  Rig.create({
    version,
    transportOptions: {
      chargerCapabilities: {
        connectors: [],
        ...(smartCharging ? { smartCharging } : {}),
      },
    },
  }).then((rig) => {
    rigs.push(rig);
    return rig;
  });

const payloadOf = (frame: { payload: unknown }) =>
  frame.payload as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

interface Shape {
  id?: number;
  stackLevel?: number;
  purpose?: string;
  kind?: string;
  unit?: string;
  limit?: number;
}

const set16 = async (rig: Rig, s: Shape = {}) =>
  payloadOf(
    await rig.csms.call("SetChargingProfile", {
      connectorId: 1,
      csChargingProfiles: {
        chargingProfileId: s.id ?? 1,
        stackLevel: s.stackLevel ?? 1,
        chargingProfilePurpose: s.purpose ?? "TxDefaultProfile",
        chargingProfileKind: s.kind ?? "Absolute",
        chargingSchedule: {
          chargingRateUnit: s.unit ?? "A",
          chargingSchedulePeriod: [{ startPeriod: 0, limit: s.limit ?? 16 }],
        },
      },
    }),
  );

const set201 = async (rig: Rig, s: Shape = {}) =>
  payloadOf(
    await rig.csms.call("SetChargingProfile", {
      evseId: 1,
      chargingProfile: {
        id: s.id ?? 1,
        stackLevel: s.stackLevel ?? 1,
        chargingProfilePurpose: s.purpose ?? "TxDefaultProfile",
        chargingProfileKind: s.kind ?? "Absolute",
        chargingSchedule: [
          {
            id: 1,
            chargingRateUnit: s.unit ?? "A",
            chargingSchedulePeriod: [{ startPeriod: 0, limit: s.limit ?? 16 }],
          },
        ],
      },
    }),
  );

const MATRIX: SmartChargingPolicy = {
  acceptStackLevels: { min: 0, max: 3 },
  acceptPurposes: ["TxDefaultProfile"],
  acceptKinds: ["Absolute"],
  acceptRateUnits: ["A"],
};

describe("acceptance matrix", () => {
  it("OCPP 1.6: a profile outside the matrix is Rejected and not stored", async () => {
    const rig = await station(MATRIX);
    expect((await set16(rig)).status).toBe("Accepted");
    expect((await set16(rig, { id: 2, stackLevel: 4 })).status).toBe(
      "Rejected",
    );
    expect((await set16(rig, { id: 3, purpose: "TxProfile" })).status).toBe(
      "Rejected",
    );
    expect((await set16(rig, { id: 4, kind: "Relative" })).status).toBe(
      "Rejected",
    );
    expect((await set16(rig, { id: 5, unit: "W", limit: 7000 })).status).toBe(
      "Rejected",
    );
    expect(
      rig.cp.getConnector(1)?.chargingProfiles.map((p) => p.chargingProfileId),
    ).toEqual([1]);
  });

  it("OCPP 2.0.1: the reason codes name what is not accepted", async () => {
    const rig = await station(MATRIX, "2.0.1");
    expect((await set201(rig)).status).toBe("Accepted");
    const reason = async (s: Shape) => {
      const answer = await set201(rig, { id: 9, ...s });
      expect(answer.status).toBe("Rejected");
      return answer.statusInfo.reasonCode;
    };
    expect(await reason({ stackLevel: 4 })).toBe("InvalidStackLevel");
    expect(await reason({ purpose: "TxProfile" })).toBe("UnsupportedPurpose");
    expect(await reason({ kind: "Relative" })).toBe("UnsupportedKind");
    expect(await reason({ unit: "W", limit: 7000 })).toBe(
      "UnsupportedRateUnit",
    );
  });

  it("without the block everything the validation takes is accepted", async () => {
    const rig = await station(undefined);
    expect(
      (await set16(rig, { stackLevel: 5, unit: "W", limit: 7000 })).status,
    ).toBe("Accepted");
  });
});

const pauseTxProfile = (rig: Rig) =>
  set16(rig, { purpose: "TxProfile", unit: "W", limit: 0, stackLevel: 0 });

describe("a profile carried by a remote start", () => {
  const LEVELS: SmartChargingPolicy = { acceptStackLevels: { min: 0, max: 0 } };

  it("OCPP 1.6: the matrix refuses it like a SetChargingProfile, the start is Rejected", async () => {
    const rig = await station(LEVELS);
    const start = async (stackLevel: number) =>
      payloadOf(
        await rig.csms.call("RemoteStartTransaction", {
          idTag: "TAG-1",
          connectorId: 1,
          chargingProfile: {
            chargingProfileId: 5,
            stackLevel,
            chargingProfilePurpose: "TxProfile",
            chargingProfileKind: "Absolute",
            chargingSchedule: {
              chargingRateUnit: "A",
              chargingSchedulePeriod: [{ startPeriod: 0, limit: 10 }],
            },
          },
        }),
      );
    expect((await start(3)).status).toBe("Rejected");
    expect(rig.cp.getConnector(1)?.transaction).toBeFalsy();
    expect((await start(0)).status).toBe("Accepted");
  });

  it("OCPP 2.0.1: Rejected with the reason code SetChargingProfile gives", async () => {
    const rig = await station(LEVELS, "2.0.1");
    const start = async (stackLevel: number) =>
      payloadOf(
        await rig.csms.call("RequestStartTransaction", {
          remoteStartId: stackLevel + 1,
          evseId: 1,
          idToken: { idToken: "TAG-1", type: "Central" },
          chargingProfile: {
            id: 5,
            stackLevel,
            chargingProfilePurpose: "TxProfile",
            chargingProfileKind: "Absolute",
            chargingSchedule: [
              {
                id: 1,
                chargingRateUnit: "A",
                chargingSchedulePeriod: [{ startPeriod: 0, limit: 10 }],
              },
            ],
          },
        }),
      );
    const refused = await start(3);
    expect(refused.status).toBe("Rejected");
    expect(refused.statusInfo.reasonCode).toBe("InvalidStackLevel");
    expect((await start(0)).status).toBe("Accepted");
  });
});

describe("applyLimit", () => {
  const pauseTx = pauseTxProfile;

  it("applied (default): a zero limit suspends the charging connector", async () => {
    const rig = await station(undefined);
    rig.plugIn();
    await rig.startLocal();
    expect(rig.cp.getConnector(1)?.status).toBe(OCPPStatus.Charging);
    expect((await pauseTx(rig)).status).toBe("Accepted");
    await rig.until(
      () => rig.cp.getConnector(1)?.status === OCPPStatus.SuspendedEVSE,
      "suspended by the limit",
    );
  });

  it("acceptedNotApplied: accepted and stored, the vehicle keeps charging", async () => {
    const rig = await station({ applyLimit: "acceptedNotApplied" });
    rig.plugIn();
    await rig.startLocal();
    expect((await pauseTx(rig)).status).toBe("Accepted");
    await rig.csms.settle();
    expect(rig.cp.getConnector(1)?.status).toBe(OCPPStatus.Charging);
    expect(rig.cp.getConnector(1)?.chargingProfiles).toHaveLength(1);
    expect(rig.cp.getConnector(1)?.currentScheduleLimitWatts()).toBe(Infinity);
  });
});

describe("applyLimit: acceptedNotApplied leaves the other limits alone", () => {
  it("the hardware cap and an external limit still bound the connector", async () => {
    const rig = await station({ applyLimit: "acceptedNotApplied" });
    const connector = rig.cp.getConnector(1)!;
    rig.plugIn();
    await rig.startLocal();
    expect((await pauseTxProfile(rig)).status).toBe("Accepted");
    expect(connector.operatingPoint().scheduleLimitW).toBe(Infinity);
    expect(connector.operatingPoint().boundW).toBe(Infinity);

    connector.setMaxDeliveryPowerW(5_000);
    expect(connector.operatingPoint().chargerCapW).toBe(5_000);
    expect(connector.operatingPoint().boundW).toBe(5_000);

    externalLimitsOf(rig.cp).set({
      connectorId: 1,
      source: "grid-test",
      maxPowerW: 3_000,
      side: "vehicle",
    });
    const point = connector.operatingPoint();
    expect(point.externalCapW).toBe(3_000);
    expect(point.boundW).toBe(3_000);
    expect(point.offeredW).toBeLessThanOrEqual(3_000);
  });
});

describe("profilesLostOn", () => {
  it("boot: a reboot drops every profile, silently", async () => {
    const rig = await station({ profilesLostOn: ["boot"] });
    await set16(rig);
    expect(rig.cp.getConnector(1)?.chargingProfiles).toHaveLength(1);
    const from = rig.csms.mark();
    rig.cp.reset("LocalReset");
    await rig.csms.waitForCall("BootNotification", { nth: 2 });
    expect(rig.cp.getConnector(1)?.chargingProfiles).toHaveLength(0);
    expect(
      rig.frames
        .slice(from)
        .filter((f) => f.dir === "CP>" && f.action === "ClearChargingProfile"),
    ).toHaveLength(0);
  });

  it("boot: a power loss followed by power-on drops them too", async () => {
    const rig = await station({ profilesLostOn: ["boot"] });
    await set16(rig);
    rig.cp.powerLoss();
    expect(rig.cp.getConnector(1)?.chargingProfiles).toHaveLength(1);
    rig.cp.restorePower();
    expect(rig.cp.getConnector(1)?.chargingProfiles).toHaveLength(0);
    await rig.csms.waitForCall("BootNotification", { nth: 2 });
  });

  it("without boot in the list a power loss keeps the profiles", async () => {
    const rig = await station({ profilesLostOn: ["transactionEnd"] });
    await set16(rig);
    rig.cp.powerLoss();
    rig.cp.restorePower();
    expect(rig.cp.getConnector(1)?.chargingProfiles).toHaveLength(1);
  });

  it("without boot in the list a reboot keeps the profiles", async () => {
    const rig = await station({ profilesLostOn: ["transactionEnd"] });
    await set16(rig);
    rig.cp.reset("LocalReset");
    await rig.csms.waitForCall("BootNotification", { nth: 2 });
    expect(rig.cp.getConnector(1)?.chargingProfiles).toHaveLength(1);
  });

  it("transactionEnd:all: the connector's TxDefaultProfile goes with the transaction", async () => {
    const rig = await station({ profilesLostOn: ["transactionEnd:all"] });
    rig.plugIn();
    await rig.startLocal();
    await set16(rig); // TxDefaultProfile
    expect(rig.cp.getConnector(1)?.chargingProfiles).toHaveLength(1);
    await rig.stopAndSettle();
    expect(rig.cp.getConnector(1)?.chargingProfiles).toHaveLength(0);
  });

  it("the standard behaviour keeps the TxDefaultProfile at the end of a transaction", async () => {
    const rig = await station(undefined);
    rig.plugIn();
    await rig.startLocal();
    await set16(rig);
    await rig.stopAndSettle();
    expect(rig.cp.getConnector(1)?.chargingProfiles).toHaveLength(1);
  });
});
