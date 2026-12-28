import { describe, expect, it } from "bun:test";
import type { TransactionEventRequest as TransactionEventRequestV201 } from "@open-ocpp-stack/ocpp-ts/model/v201";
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
 * StartTransaction.conf moves it on. A pause then, by the vehicle (#1717) or by
 * a limit of 0 W (#1721), changes the charging state, and 2.0.1 E02.FR.13 (E01.FR.18) wants a TransactionEvent for
 * it, whatever the connector shows.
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
  /** With `EVConnected` the cable starts the transaction; `run` plugs in. */
  txStartPoint?: "EVConnected",
): Promise<void> {
  const csms = startMockCsms();
  const cp = await bootedChargePoint(csms, "CP-PAUSE", version);
  cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
  const stopAnswering = answerEverythingElse(csms, []);
  try {
    if (txStartPoint) {
      cp.configuration.applyChange("TxStartPoint", txStartPoint);
    } else {
      cp.evPlugIn(1);
    }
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

/** SetChargingProfile with periods of [start in seconds, limit in watts],
 *  counted from now. */
async function limit(
  csms: MockCsms,
  id: string,
  periods: ReadonlyArray<readonly [number, number]>,
): Promise<void> {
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
        chargingProfileKind: "Absolute",
        chargingSchedule: [
          {
            id: 1,
            startSchedule: new Date().toISOString(),
            chargingRateUnit: "W",
            chargingSchedulePeriod: periods.map(([startPeriod, watts]) => ({
              startPeriod,
              limit: watts,
            })),
          },
        ],
      },
    },
  ]);
  await csms.waitForFrame(answerTo(id));
}

const PAUSED = ["Updated", "ChargingStateChanged", "SuspendedEV"] as const;
const RESUMED = ["Updated", "ChargingStateChanged", "Charging"] as const;
const HELD = ["Updated", "ChargingStateChanged", "SuspendedEVSE"] as const;
const STARTED = ["Started", "Authorized", "Charging"] as const;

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
        const connector = cp.getConnector(1)!;
        await cp.startTransaction("TAG", 1);
        cp.updateConnectorStatus(1, OCPPStatus.Charging);
        await limit(csms, "hold", [[0, 0]]);
        cp.evSetReady(1, false);
        expect(connector.status).toBe(OCPPStatus.SuspendedEVSE);
        expect(connector.operatingPoint().acceptedW).toBe(0);
        await limit(csms, "lift", [[0, 7_000]]);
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

for (const version of VERSIONS) {
  describe(`the limit is 0 W while the connector shows Preparing, ${version}`, () => {
    /** A session with a register tick of 10 Wh a second. */
    const started = async (cp: ChargePoint) => {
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
      return connector;
    };

    it("reports the hold and its end once each, and counts no energy between them", () =>
      withStation(version, async (cp, csms) => {
        const connector = await started(cp);
        expect(await energyIn(cp, 1_100)).toBeGreaterThan(0);

        await limit(csms, "hold", [[0, 0]]);
        await limit(csms, "hold-again", [[0, 0]]);
        expect(connector.status).toBe(OCPPStatus.SuspendedEVSE);
        expect(connector.operatingPoint().acceptedW).toBe(0);
        expect(await energyIn(cp, 2_100)).toBe(0);

        await limit(csms, "lift", [[0, 36_000_000]]);
        await limit(csms, "lift-again", [[0, 36_000_000]]);
        expect(connector.operatingPoint().acceptedW).toBeGreaterThan(0);
        expect(await energyIn(cp, 1_100)).toBeGreaterThan(0);

        await settled(cp, csms);
        expect(statesOf(csms)).toEqual([STARTED, HELD, RESUMED]);
      }));

    it("reports a schedule period of 0 W and the one after it", () =>
      withStation(version, async (cp, csms) => {
        const connector = await started(cp);
        await limit(csms, "periods", [
          [0, 36_000_000],
          [1, 0],
          [3, 36_000_000],
        ]);
        await csms.waitForFrame(
          () => statesOf(csms).at(-1)?.[2] === "SuspendedEVSE",
          6_000,
        );
        expect(connector.operatingPoint().acceptedW).toBe(0);
        await csms.waitForFrame(
          () =>
            statesOf(csms).length > 2 &&
            statesOf(csms).at(-1)?.[2] === "Charging",
          6_000,
        );
        expect(connector.operatingPoint().acceptedW).toBeGreaterThan(0);
        await settled(cp, csms);
        expect(statesOf(csms)).toEqual([STARTED, HELD, RESUMED]);
      }));

    it("is SuspendedEV after the hold when the vehicle stopped asking meanwhile", () =>
      withStation(version, async (cp, csms) => {
        const connector = await started(cp);
        await limit(csms, "hold", [[0, 0]]);
        cp.evSetReady(1, false);
        await settled(cp, csms);
        expect(statesOf(csms)).toEqual([STARTED, HELD]);

        await limit(csms, "lift", [[0, 36_000_000]]);
        expect(connector.status).toBe(OCPPStatus.SuspendedEV);
        expect(await energyIn(cp, 1_100)).toBe(0);
        cp.evSetReady(1, true);
        expect(await energyIn(cp, 1_100)).toBeGreaterThan(0);
        await settled(cp, csms);
        expect(statesOf(csms)).toEqual([STARTED, HELD, PAUSED, RESUMED]);
      }));

    it("a limit already there is in the Started event, and is not reported again", () =>
      withStation(version, async (cp, csms) => {
        await limit(csms, "hold", [[0, 0]]);
        await cp.startTransaction("TAG", 1);
        const connector = cp.getConnector(1)!;
        connector.startManualMeterStrategy({
          kind: "increment",
          intervalSeconds: 1,
          incrementValue: 10,
        });
        expect(connector.status).toBe(OCPPStatus.SuspendedEVSE);
        expect(await energyIn(cp, 2_100)).toBe(0);
        await settled(cp, csms);
        const held = ["Started", "Authorized", "SuspendedEVSE"] as const;
        expect(statesOf(csms)).toEqual([held]);

        await limit(csms, "lift", [[0, 36_000_000]]);
        expect(await energyIn(cp, 1_100)).toBeGreaterThan(0);
        await settled(cp, csms);
        expect(statesOf(csms)).toEqual([held, RESUMED]);
      }));

    it("a limit already there goes before a vehicle that is not ready", () =>
      withStation(version, async (cp, csms) => {
        cp.evSetReady(1, false);
        await limit(csms, "hold", [[0, 0]]);
        await cp.startTransaction("TAG", 1);
        await limit(csms, "lift", [[0, 7_000]]);
        expect(cp.getConnector(1)!.status).toBe(OCPPStatus.SuspendedEV);
        await settled(cp, csms);
        expect(statesOf(csms)).toEqual([
          ["Started", "Authorized", "SuspendedEVSE"],
          PAUSED,
        ]);
      }));

    it("an idToken for a session the cable started reports the limit", () =>
      withStation(
        version,
        async (cp, csms) => {
          await limit(csms, "hold", [[0, 0]]);
          cp.evPlugIn(1);
          await csms.waitForFrame(() => statesOf(csms).length === 1);
          await cp.startTransaction("TAG", 1);
          await settled(cp, csms);
          expect(statesOf(csms)).toEqual([
            ["Started", "CablePluggedIn", "EVConnected"],
            ["Updated", "Authorized", "SuspendedEVSE"],
          ]);
          expect(cp.getConnector(1)!.status).toBe(OCPPStatus.SuspendedEVSE);
        },
        "EVConnected",
      ));
  });
}
