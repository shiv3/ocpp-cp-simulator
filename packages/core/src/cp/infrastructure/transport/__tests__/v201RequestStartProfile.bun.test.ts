import { afterEach, describe, expect, it } from "bun:test";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { ChargingProfilePurposeType } from "../../../domain/types/OcppTypes";
import { startMockCsms, type MockCsms, type OcppFrame } from "./mockCsms";
import {
  answerEverythingElse,
  bootedChargePoint,
  callOf,
} from "./stationHarness";

/**
 * F01.FR.10 / K05.FR.03: the chargingProfile of a RequestStartTransaction is
 * the TxProfile of the transaction it starts; K05.FR.05: an invalid one is
 * Rejected and starts nothing.
 */
const txProfile = (periods: Record<string, unknown>[]) => ({
  id: 41,
  stackLevel: 0,
  chargingProfilePurpose: "TxProfile",
  chargingProfileKind: "Relative",
  chargingSchedule: [
    { id: 1, chargingRateUnit: "W", chargingSchedulePeriod: periods },
  ],
});

let csms: MockCsms | undefined;
let cp: ChargePoint | undefined;
let stopAnswering: (() => void) | undefined;

afterEach(async () => {
  stopAnswering?.();
  cp?.disconnect();
  await csms?.stop();
  csms = cp = stopAnswering = undefined;
});

async function station(version: "OCPP-2.0.1" | "OCPP-2.1") {
  csms = startMockCsms();
  cp = await bootedChargePoint(csms, "CP-REMOTE-START-PROFILE", version);
  stopAnswering = answerEverythingElse(csms, []);
  let n = 0;
  const call = async (action: string, payload: unknown) => {
    const id = `rs-${n++}`;
    csms!.send([2, id, action, payload]);
    const answer = await csms!.waitForFrame(
      (f: OcppFrame) => (f[0] === 3 || f[0] === 4) && f[1] === id,
    );
    return answer[2];
  };
  return { cp, csms, call };
}

const start = (chargingProfile: unknown) => ({
  idToken: { idToken: "TAG-RS", type: "Central" },
  remoteStartId: 7,
  evseId: 1,
  chargingProfile,
});

describe.each(["OCPP-2.0.1", "OCPP-2.1"] as const)(
  "%s RequestStartTransaction with a chargingProfile",
  (version) => {
    it("installs the profile as the TxProfile of the new transaction (F01.FR.10, K05.FR.03)", async () => {
      const { cp, csms, call } = await station(version);
      expect(
        await call(
          "RequestStartTransaction",
          start(txProfile([{ startPeriod: 0, limit: 4000 }])),
        ),
      ).toEqual({ status: "Accepted" });
      await csms.waitForFrame(
        (f) =>
          callOf("TransactionEvent")(f) &&
          (f[3] as { eventType: string }).eventType === "Started",
      );
      const connector = cp.getConnector(1)!;
      const active = connector.getActiveChargingProfile();
      expect(active?.chargingProfileId).toBe(41);
      expect(active?.chargingProfilePurpose).toBe(
        ChargingProfilePurposeType.TxProfile,
      );
      expect(connector.currentScheduleLimitWatts()).toBe(4000);

      expect(
        await call("GetChargingProfiles", {
          requestId: 3,
          evseId: 1,
          chargingProfile: { chargingProfilePurpose: "TxProfile" },
        }),
      ).toEqual({ status: "Accepted" });
      const report = await csms.waitForFrame(callOf("ReportChargingProfiles"));
      expect(
        (report[3] as { chargingProfile: { id: number }[] }).chargingProfile,
      ).toMatchObject([{ id: 41, chargingProfilePurpose: "TxProfile" }]);

      // The TxProfile ends with its transaction (K01.FR.04 scope).
      const transactionId = connector.transaction!.cpTransactionId;
      expect(await call("RequestStopTransaction", { transactionId })).toEqual({
        status: "Accepted",
      });
      await csms.waitForFrame(
        (f) =>
          callOf("TransactionEvent")(f) &&
          (f[3] as { eventType: string }).eventType === "Ended",
      );
      expect(connector.chargingProfiles).toEqual([]);
    });

    it("rejects an invalid profile with InvalidSchedule and starts nothing (K05.FR.05)", async () => {
      const { cp, csms, call } = await station(version);
      expect(
        await call(
          "RequestStartTransaction",
          start(txProfile([{ startPeriod: 60, limit: 4000 }])),
        ),
      ).toEqual({
        status: "Rejected",
        statusInfo: expect.objectContaining({ reasonCode: "InvalidSchedule" }),
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(csms.received.filter(callOf("TransactionEvent"))).toEqual([]);
      expect(cp.getConnector(1)!.chargingProfiles).toEqual([]);
    });
  },
);
