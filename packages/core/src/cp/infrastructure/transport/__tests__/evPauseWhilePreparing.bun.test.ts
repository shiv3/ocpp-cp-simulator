import { describe, expect, it } from "bun:test";
import type { TransactionEventRequestV201 } from "@ocpp-cp-simulator/ocpp/index";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { OCPPStatus } from "../../../domain/types/OcppTypes";
import { answerTo, startMockCsms, type MockCsms } from "./mockCsms";
import {
  answerEverythingElse,
  bootedChargePoint,
  callOf,
  callsOf,
} from "./stationHarness";

/**
 * A 2.x session charges from its Started event on (`chargingState`
 * `Charging`), while its connector still shows `Preparing`: no
 * StartTransaction.conf moves it on. A vehicle that pauses then changes the
 * charging state, and 2.0.1 E02.FR.13 (E01.FR.18) wants a TransactionEvent for
 * it, whatever the connector shows (#1717).
 */

const VERSIONS = ["OCPP-2.0.1", "OCPP-2.1"] as const;

const statesOf = (csms: MockCsms) =>
  callsOf(csms, "TransactionEvent").map((frame) => {
    const event = frame[3] as TransactionEventRequestV201;
    return [
      event.eventType,
      event.triggerReason,
      event.transactionInfo.chargingState,
    ] as const;
  });

/** Everything queued so far is on the wire. */
async function settled(cp: ChargePoint, csms: MockCsms): Promise<void> {
  const from = csms.received.length;
  cp.sendHeartbeat();
  await csms.waitForFrame(
    (f) => callOf("Heartbeat")(f) && csms.received.indexOf(f) >= from,
  );
}

async function withStation(
  version: (typeof VERSIONS)[number],
  run: (cp: ChargePoint, csms: MockCsms) => Promise<void>,
): Promise<void> {
  const csms = startMockCsms();
  const cp = await bootedChargePoint(csms, "CP-PAUSE", version);
  cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
  const stopAnswering = answerEverythingElse(csms, []);
  try {
    cp.evPlugIn(1);
    await run(cp, csms);
  } finally {
    stopAnswering();
    cp.dispose();
    await csms.stop();
  }
}

/** One register tick a second of 10 Wh; the energy of `ms`. */
async function energyIn(cp: ChargePoint, ms: number): Promise<number> {
  const connector = cp.getConnector(1)!;
  const before = connector.meterValue;
  await Bun.sleep(ms);
  return connector.meterValue - before;
}

const PAUSED = ["Updated", "ChargingStateChanged", "SuspendedEV"] as const;
const RESUMED = ["Updated", "ChargingStateChanged", "Charging"] as const;

for (const version of VERSIONS) {
  describe(`the vehicle pauses while the connector shows Preparing, ${version}`, () => {
    it("reports the pause and the resume once each, and counts no energy between them", () =>
      withStation(version, async (cp, csms) => {
        const connector = cp.getConnector(1)!;
        connector.evSettings = {
          ...connector.evSettings,
          maxChargingPowerKw: 36_000,
        };
        await cp.startTransaction("TAG", 1);
        connector.startManualMeterStrategy({
          kind: "increment",
          intervalSeconds: 1,
          incrementValue: 10,
        });
        expect(connector.status).toBe(OCPPStatus.Preparing);
        expect(connector.operatingPoint().acceptedW).toBeGreaterThan(0);
        expect(await energyIn(cp, 1_100)).toBeGreaterThan(0);

        cp.evSetReady(1, false);
        cp.evSetReady(1, false);
        expect(connector.status).toBe(OCPPStatus.SuspendedEV);
        expect(connector.operatingPoint().acceptedW).toBe(0);
        expect(await energyIn(cp, 2_100)).toBe(0);

        cp.evSetReady(1, true);
        cp.evSetReady(1, true);
        expect(connector.operatingPoint().acceptedW).toBeGreaterThan(0);
        expect(await energyIn(cp, 1_100)).toBeGreaterThan(0);

        await settled(cp, csms);
        expect(statesOf(csms)).toEqual([
          ["Started", "Authorized", "Charging"],
          PAUSED,
          RESUMED,
        ]);
      }));

    it("a pause before the Started event is in it, and is not reported again", () =>
      withStation(version, async (cp, csms) => {
        const connector = cp.getConnector(1)!;
        const off = connector.events.on("transactionChange", () => {
          off();
          cp.evSetReady(1, false);
        });
        await cp.startTransaction("TAG", 1);
        await settled(cp, csms);
        expect(connector.status).toBe(OCPPStatus.SuspendedEV);
        expect(connector.operatingPoint().acceptedW).toBe(0);
        expect(statesOf(csms)).toEqual([
          ["Started", "Authorized", "SuspendedEV"],
        ]);

        cp.evSetReady(1, true);
        await settled(cp, csms);
        expect(statesOf(csms).slice(1)).toEqual([RESUMED]);
      }));

    it("a vehicle that asks again before the Started event starts Charging", () =>
      withStation(version, async (cp, csms) => {
        cp.evSetReady(1, false);
        const connector = cp.getConnector(1)!;
        const off = connector.events.on("transactionChange", () => {
          off();
          cp.evSetReady(1, true);
        });
        await cp.startTransaction("TAG", 1);
        await settled(cp, csms);
        expect(statesOf(csms)).toEqual([["Started", "Authorized", "Charging"]]);
        expect(connector.operatingPoint().acceptedW).toBeGreaterThan(0);
      }));

    it("a pause while the EVSE holds back stays SuspendedEVSE", () =>
      withStation(version, async (cp, csms) => {
        const limit = async (id: string, watts: number) => {
          csms.send([
            2,
            id,
            "SetChargingProfile",
            {
              evseId: 1,
              chargingProfile: {
                id: 1,
                stackLevel: 0,
                chargingProfilePurpose: "TxDefaultProfile",
                chargingProfileKind: "Relative",
                chargingSchedule: [
                  {
                    id: 1,
                    chargingRateUnit: "W",
                    chargingSchedulePeriod: [{ startPeriod: 0, limit: watts }],
                  },
                ],
              },
            },
          ]);
          await csms.waitForFrame(answerTo(id));
        };
        const connector = cp.getConnector(1)!;
        await cp.startTransaction("TAG", 1);
        cp.updateConnectorStatus(1, OCPPStatus.Charging);
        await limit("hold", 0);
        cp.evSetReady(1, false);
        expect(connector.status).toBe(OCPPStatus.SuspendedEVSE);
        expect(connector.operatingPoint().acceptedW).toBe(0);
        await limit("lift", 7_000);
        expect(connector.operatingPoint().acceptedW).toBe(0);
        cp.evSetReady(1, true);
        expect(connector.operatingPoint().acceptedW).toBeGreaterThan(0);
        await settled(cp, csms);
        expect(statesOf(csms).map(([, , state]) => state)).toEqual([
          "Charging",
          "SuspendedEVSE",
          "SuspendedEV",
          "Charging",
        ]);
      }));
  });
}
