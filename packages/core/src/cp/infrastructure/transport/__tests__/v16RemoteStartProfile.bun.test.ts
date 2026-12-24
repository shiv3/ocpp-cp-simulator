import { afterEach, describe, expect, it } from "bun:test";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { ChargingProfilePurposeType } from "../../../domain/types/OcppTypes";
import { answerTo, startMockCsms, type MockCsms } from "./mockCsms";
import {
  answerEverythingElse,
  bootedChargePoint,
  callOf,
} from "./stationHarness";

// OCPP 1.6 §5.11: "If accepted, the Charge Point SHALL use this
// ChargingProfile for the transaction." Errata 3.42: "The Charge Point SHALL
// apply the given profile to the newly started transaction." Errata 3.41:
// the purpose is TxProfile and the transactionId is not set.
const txProfile = (extra: Record<string, unknown> = {}) => ({
  chargingProfileId: 12,
  stackLevel: 0,
  chargingProfilePurpose: "TxProfile",
  chargingProfileKind: "Relative",
  chargingSchedule: {
    chargingRateUnit: "W",
    chargingSchedulePeriod: [{ startPeriod: 0, limit: 7000 }],
  },
  ...extra,
});

describe("OCPP 1.6 RemoteStartTransaction with a chargingProfile", () => {
  let csms: MockCsms | null = null;
  let cp: ChargePoint | null = null;
  let stop: (() => void) | null = null;

  afterEach(async () => {
    stop?.();
    stop = null;
    cp?.disconnect();
    cp = null;
    await csms?.stop();
    csms = null;
  });

  async function station(): Promise<{ m: MockCsms; station: ChargePoint }> {
    csms = startMockCsms();
    cp = await bootedChargePoint(csms, "CP-RSP", "OCPP-1.6J");
    stop = answerEverythingElse(csms, ["StartTransaction"]);
    return { m: csms, station: cp };
  }

  async function remoteStart(m: MockCsms, id: string, payload: object) {
    m.send([2, id, "RemoteStartTransaction", payload]);
    const answer = await m.waitForFrame(answerTo(id));
    return answer[2] as { status: string };
  }

  it("installs the TxProfile on the connector of the started transaction", async () => {
    const { m, station: s } = await station();
    const answer = await remoteStart(m, "rs-1", {
      idTag: "TAG-1",
      connectorId: 1,
      chargingProfile: txProfile(),
    });
    expect(answer.status).toBe("Accepted");
    const start = await m.waitForFrame(callOf("StartTransaction"));
    m.replyCallResult(start[1] as string, {
      transactionId: 77,
      idTagInfo: { status: "Accepted" },
    });
    const profiles = s.getConnector(1)!.chargingProfiles;
    expect(profiles.map((p) => p.chargingProfileId)).toEqual([12]);
    expect(profiles[0].chargingProfilePurpose).toBe(
      ChargingProfilePurposeType.TxProfile,
    );
    expect(profiles[0].chargingSchedulePeriods[0].limit).toBe(7000);
  });

  it("drops the profile when the transaction ends (TxProfile)", async () => {
    const { m, station: s } = await station();
    await remoteStart(m, "rs-2", {
      idTag: "TAG-2",
      connectorId: 1,
      chargingProfile: txProfile(),
    });
    const start = await m.waitForFrame(callOf("StartTransaction"));
    m.replyCallResult(start[1] as string, {
      transactionId: 78,
      idTagInfo: { status: "Accepted" },
    });
    await new Promise((r) => setTimeout(r, 20));
    s.stopTransaction(1, "Remote");
    expect(s.getConnector(1)!.chargingProfiles).toHaveLength(0);
  });

  it.each([
    [
      "a purpose other than TxProfile",
      { chargingProfilePurpose: "TxDefaultProfile" },
    ],
    ["a transactionId", { transactionId: 5 }],
  ])("rejects a profile with %s and starts nothing", async (_label, extra) => {
    const { m, station: s } = await station();
    const answer = await remoteStart(m, "rs-3", {
      idTag: "TAG-3",
      connectorId: 1,
      chargingProfile: txProfile(extra),
    });
    expect(answer.status).toBe("Rejected");
    await new Promise((r) => setTimeout(r, 50));
    expect(m.received.some(callOf("StartTransaction"))).toBe(false);
    expect(s.getConnector(1)!.chargingProfiles).toHaveLength(0);
  });

  it("ignores the profile when SmartCharging is not supported", async () => {
    const { m, station: s } = await station();
    s.configuration.setRuntimeValue("SupportedFeatureProfiles", ["Core"]);
    const answer = await remoteStart(m, "rs-4", {
      idTag: "TAG-4",
      connectorId: 1,
      chargingProfile: txProfile({
        chargingProfilePurpose: "TxDefaultProfile",
      }),
    });
    expect(answer.status).toBe("Accepted");
    const start = await m.waitForFrame(callOf("StartTransaction"));
    m.replyCallResult(start[1] as string, {
      transactionId: 79,
      idTagInfo: { status: "Accepted" },
    });
    expect(s.getConnector(1)!.chargingProfiles).toHaveLength(0);
  });

  it("does not carry a refused remote start's profile over to a later local start of the same idTag", async () => {
    const { m, station: s } = await station();
    s.configuration.setRuntimeValue("AuthorizeRemoteTxRequests", true);
    // The Authorize is not answered Accepted: no remote start happens.
    stop?.();
    stop = answerEverythingElse(csms!, ["StartTransaction", "Authorize"]);
    await remoteStart(m, "rs-5", {
      idTag: "TAG-5",
      connectorId: 1,
      chargingProfile: txProfile(),
    });
    const authorize = await m.waitForFrame(callOf("Authorize"));
    m.replyCallResult(authorize[1] as string, {
      idTagInfo: { status: "Invalid" },
    });
    await new Promise((r) => setTimeout(r, 50));
    s.configuration.setRuntimeValue("AuthorizeRemoteTxRequests", false);
    void s.startTransaction("TAG-5", 1);
    const second = await m
      .waitForFrame(
        (f) => callOf("Authorize")(f) && f[1] !== authorize[1],
        1000,
      )
      .catch(() => null);
    if (second) {
      m.replyCallResult(second[1] as string, {
        idTagInfo: { status: "Accepted" },
      });
    }
    await m.waitForFrame(callOf("StartTransaction"));
    expect(s.getConnector(1)!.chargingProfiles).toHaveLength(0);
  });
});
