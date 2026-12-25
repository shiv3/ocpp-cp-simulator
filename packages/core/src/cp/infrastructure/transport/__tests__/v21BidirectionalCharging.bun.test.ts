import { describe, expect, it } from "bun:test";
import { answerTo, startMockCsms, type MockCsms } from "./mockCsms";
import { bootedChargePoint, callOf } from "./stationHarness";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { OCPPStatus } from "../../../domain/types/OcppTypes";

/**
 * #1159: the OCPP 2.1 messages of block Q (bidirectional power transfer) and
 * block R (DER control) against a station with a bidirectional connector,
 * and the same messages against a station without one.
 */

const MEASURANDS =
  "Power.Active.Import,Power.Active.Export,Power.Active.Setpoint,Power.Active.Residual";

async function call(
  csms: MockCsms,
  id: string,
  action: string,
  payload: unknown,
): Promise<unknown> {
  csms.send([2, id, action, payload]);
  return (await csms.waitForFrame(answerTo(id)))[2];
}

function v2xProfile(
  period: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
) {
  return {
    evseId: 1,
    chargingProfile: {
      id: 1159,
      stackLevel: 0,
      chargingProfilePurpose: "TxProfile",
      chargingProfileKind: "Relative",
      chargingSchedule: [
        {
          id: 1,
          chargingRateUnit: "W",
          chargingSchedulePeriod: [{ startPeriod: 0, ...period }],
        },
      ],
      ...overrides,
    },
  };
}

/** A booted 2.1 station charging on EVSE 1. */
async function charging(
  csms: MockCsms,
  id: string,
  options: { bidirectional?: boolean; vehicle?: boolean; der?: string[] } = {},
): Promise<ChargePoint> {
  const cp = await bootedChargePoint(csms, id, "OCPP-2.1", {
    chargerCapabilities: {
      connectors: [
        {
          connectorId: 1,
          maxDeliveryPowerW: 11_000,
          ...(options.bidirectional !== false && {
            bidirectional: {
              maxDischargePowerW: 5_000,
              ...(options.der && { derControls: options.der }),
            },
          }),
        },
      ],
    },
  });
  cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
  cp.configuration.applyChange("MeterValuesSampledData", MEASURANDS);
  cp.getConnector(1)!.applyEvSettingsOverride({
    batteryCapacityKwh: 60,
    maxChargingPowerKw: 11,
    initialSoc: 50,
    ...(options.vehicle !== false && {
      bidirectional: { maxDischargePowerKw: 4, minSocPercent: 20 },
    }),
  });
  cp.evPlugIn(1);
  cp.startTransaction("TAG-1159", 1);
  await csms.waitForFrame(
    (f) =>
      callOf("TransactionEvent")(f) &&
      (f[3] as { eventType?: string }).eventType === "Started",
  );
  cp.updateConnectorStatus(1, OCPPStatus.Charging);
  return cp;
}

/** The sampled values of the next meter reading the station sends. */
async function reading(
  cp: ChargePoint,
  csms: MockCsms,
): Promise<Record<string, string>> {
  const before = csms.received.length - 1;
  cp.sendMeterValue(1);
  const frame = await csms.waitForFrame(
    (f) =>
      f[0] === 2 &&
      csms.received.indexOf(f) > before &&
      Array.isArray((f[3] as { meterValue?: unknown }).meterValue),
  );
  const { meterValue } = frame[3] as {
    meterValue: { sampledValue: { measurand?: string; value: number }[] }[];
  };
  return Object.fromEntries(
    meterValue[0].sampledValue.map((s) => [s.measurand, String(s.value)]),
  );
}

describe("OCPP 2.1 bidirectional charging (#1159)", () => {
  it("discharges under a CentralSetpoint profile and follows UpdateDynamicSchedule", async () => {
    const csms = startMockCsms({ answerCalls: true });
    const cp = await charging(csms, "CP21-V2X-1");
    try {
      expect(await reading(cp, csms)).toEqual({
        "Power.Active.Import": "11000",
        "Power.Active.Export": "0",
        "Power.Active.Setpoint": "0",
        "Power.Active.Residual": "0",
      });

      expect(
        await call(
          csms,
          "set-1",
          "SetChargingProfile",
          v2xProfile(
            {
              operationMode: "CentralSetpoint",
              setpoint: -3000,
              dischargeLimit: -3500,
            },
            { chargingProfileKind: "Dynamic" },
          ),
        ),
      ).toEqual({ status: "Accepted" });
      expect(await reading(cp, csms)).toEqual({
        "Power.Active.Import": "0",
        "Power.Active.Export": "3000",
        "Power.Active.Setpoint": "-3000",
        "Power.Active.Residual": "0",
      });
      // Energy flows, the other way: the connector is still Charging.
      expect(cp.getConnector(1)!.status).toBe(OCPPStatus.Charging);

      // K28.FR.06: the update applies at once. The vehicle gives 4 kW at
      // most, the dischargeLimit of the period allows 3.5 kW.
      expect(
        await call(csms, "upd-1", "UpdateDynamicSchedule", {
          chargingProfileId: 1159,
          scheduleUpdate: { setpoint: -3500 },
        }),
      ).toEqual({ status: "Accepted" });
      expect(await reading(cp, csms)).toMatchObject({
        "Power.Active.Export": "3500",
        "Power.Active.Setpoint": "-3500",
      });
      // V2X.05: a setpoint under the dischargeLimit is refused.
      expect(
        await call(csms, "upd-2", "UpdateDynamicSchedule", {
          chargingProfileId: 1159,
          scheduleUpdate: { setpoint: -4000 },
        }),
      ).toEqual({
        status: "Rejected",
        statusInfo: { reasonCode: "InvalidSchedule" },
      });
      // A charging setpoint is an import cap.
      expect(
        await call(csms, "upd-3", "UpdateDynamicSchedule", {
          chargingProfileId: 1159,
          scheduleUpdate: { setpoint: 2000 },
        }),
      ).toEqual({ status: "Accepted" });
      expect(await reading(cp, csms)).toEqual({
        "Power.Active.Import": "2000",
        "Power.Active.Export": "0",
        "Power.Active.Setpoint": "2000",
        "Power.Active.Residual": "0",
      });

      // The profile reports as the CSMS sent it, with the time of its last
      // update (K28.FR.09).
      const before = csms.received.length - 1;
      expect(
        await call(csms, "get-1", "GetChargingProfiles", {
          requestId: 7,
          chargingProfile: { chargingProfileId: [1159] },
        }),
      ).toEqual({ status: "Accepted" });
      const report = await csms.waitForFrame(
        (f) =>
          callOf("ReportChargingProfiles")(f) &&
          csms.received.indexOf(f) > before,
      );
      const profile = (
        report[3] as { chargingProfile: Record<string, unknown>[] }
      ).chargingProfile[0];
      expect(profile.chargingProfileKind).toBe("Dynamic");
      expect(typeof profile.dynUpdateTime).toBe("string");
      expect(
        (profile.chargingSchedule as { chargingSchedulePeriod: unknown[] }[])[0]
          .chargingSchedulePeriod,
      ).toEqual([
        {
          startPeriod: 0,
          dischargeLimit: -3500,
          setpoint: 2000,
          operationMode: "CentralSetpoint",
        },
      ]);
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("refuses the V2X periods it cannot run, with the reason the specification names", async () => {
    const csms = startMockCsms({ answerCalls: true });
    const cp = await charging(csms, "CP21-V2X-2");
    const rejected = (reasonCode: string) =>
      expect.objectContaining({
        status: "Rejected",
        statusInfo: expect.objectContaining({ reasonCode }),
      });
    try {
      const cases: Array<[string, Record<string, unknown>, string]> = [
        // V2X.05
        [
          "setpoint above limit",
          { operationMode: "CentralSetpoint", setpoint: 5000, limit: 4000 },
          "InvalidSchedule",
        ],
        // Q10.FR.02
        [
          "Idle with a limit",
          { operationMode: "Idle", limit: 0 },
          "InvalidSchedule",
        ],
        // Q09.FR.01
        [
          "LocalLoadBalancing",
          { operationMode: "LocalLoadBalancing" },
          "UnsupportedParam",
        ],
        // K01.FR.115
        [
          "ExternalSetpoint",
          { operationMode: "ExternalSetpoint" },
          "InvalidOperationMode",
        ],
        // V2X.10
        [
          "per-phase setpoint",
          {
            operationMode: "CentralSetpoint",
            setpoint: -1000,
            setpoint_L2: -1000,
          },
          "PhaseConflict",
        ],
        // K01.FR.126
        [
          "evseSleep outside Idle",
          { operationMode: "CentralSetpoint", setpoint: 0, evseSleep: true },
          "InvalidSchedule",
        ],
      ];
      for (const [name, period, reasonCode] of cases) {
        expect(
          await call(
            csms,
            `bad-${name}`,
            "SetChargingProfile",
            v2xProfile(period),
          ),
        ).toEqual(rejected(reasonCode));
      }
      // K01.FR.114: a station profile carries ChargingOnly periods only.
      expect(
        await call(csms, "bad-purpose", "SetChargingProfile", {
          ...v2xProfile(
            { operationMode: "CentralSetpoint", setpoint: -1000 },
            { chargingProfilePurpose: "ChargingStationMaxProfile" },
          ),
          evseId: 0,
        }),
      ).toEqual(rejected("InvalidOperationMode"));
      // K28.FR.11
      expect(
        await call(
          csms,
          "set-relative",
          "SetChargingProfile",
          v2xProfile({ operationMode: "Idle" }),
        ),
      ).toEqual({ status: "Accepted" });
      expect(
        await call(csms, "upd-relative", "UpdateDynamicSchedule", {
          chargingProfileId: 1159,
          scheduleUpdate: { setpoint: 0 },
        }),
      ).toEqual(rejected("InvalidProfile"));
      // Q08.FR.11
      expect(
        await call(csms, "afrr", "AFRRSignal", {
          timestamp: "2026-12-24T00:00:00Z",
          signal: 1,
        }),
      ).toEqual(rejected("NoSignalWattCurve"));
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("refuses a discharge TxProfile for a vehicle that only charges (K01.FR.116)", async () => {
    const csms = startMockCsms({ answerCalls: true });
    const cp = await charging(csms, "CP21-V2X-3", { vehicle: false });
    try {
      expect(
        await call(
          csms,
          "set-1",
          "SetChargingProfile",
          v2xProfile({ operationMode: "CentralSetpoint", setpoint: -3000 }),
        ),
      ).toEqual({
        status: "Rejected",
        statusInfo: { reasonCode: "InvalidOperationMode" },
      });
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("accepts NotifyAllowedEnergyTransfer for a running transaction (Q02.FR.06)", async () => {
    const csms = startMockCsms({ answerCalls: true });
    const cp = await charging(csms, "CP21-V2X-4");
    try {
      const transactionId = String(
        cp.getConnector(1)!.transaction!.cpTransactionId,
      );
      expect(
        await call(csms, "naet-1", "NotifyAllowedEnergyTransfer", {
          transactionId,
          allowedEnergyTransfer: ["DC", "DC_BPT"],
        }),
      ).toEqual({ status: "Accepted" });
      expect(
        await call(csms, "naet-2", "NotifyAllowedEnergyTransfer", {
          transactionId: "no-such-transaction",
          allowedEnergyTransfer: ["DC"],
        }),
      ).toEqual({
        status: "Rejected",
        statusInfo: { reasonCode: "TxNotFound" },
      });
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("stores, reports and clears DER controls (R04)", async () => {
    const csms = startMockCsms({ answerCalls: true });
    const cp = await charging(csms, "CP21-DER-1", {
      der: ["LimitMaxDischarge", "VoltWatt"],
    });
    try {
      expect(
        await call(csms, "der-1", "SetDERControl", {
          isDefault: true,
          controlId: "limit-default",
          controlType: "LimitMaxDischarge",
          limitMaxDischarge: { priority: 1, pctMaxDischargePower: 50 },
        }),
      ).toEqual({ status: "Accepted" });
      // R04.FR.01
      expect(
        await call(csms, "der-2", "SetDERControl", {
          isDefault: true,
          controlId: "pf",
          controlType: "FixedPFAbsorb",
          fixedPFAbsorb: { priority: 1, displacement: 0.9, excitation: true },
        }),
      ).toEqual({ status: "NotSupported" });
      const before = csms.received.length - 1;
      expect(
        await call(csms, "der-3", "GetDERControl", { requestId: 42 }),
      ).toEqual({ status: "Accepted" });
      const report = await csms.waitForFrame(
        (f) =>
          callOf("ReportDERControl")(f) && csms.received.indexOf(f) > before,
      );
      expect(report[3]).toEqual({
        requestId: 42,
        limitMaxDischarge: [
          {
            id: "limit-default",
            isDefault: true,
            isSuperseded: false,
            limitMaxDischarge: { priority: 1, pctMaxDischargePower: 50 },
          },
        ],
      });
      expect(
        await call(csms, "der-4", "ClearDERControl", {
          isDefault: true,
          controlId: "limit-default",
        }),
      ).toEqual({ status: "Accepted" });
      // R04.FR.30
      expect(
        await call(csms, "der-5", "GetDERControl", { requestId: 43 }),
      ).toEqual({ status: "NotFound" });
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("answers as before on a station without a bidirectional connector", async () => {
    const csms = startMockCsms({ answerCalls: true });
    const cp = await charging(csms, "CP21-V2X-OFF", { bidirectional: false });
    try {
      expect(
        await call(
          csms,
          "set-1",
          "SetChargingProfile",
          v2xProfile({ operationMode: "CentralSetpoint", setpoint: -3000 }),
        ),
      ).toEqual({
        status: "Rejected",
        statusInfo: { reasonCode: "InvalidOperationMode" },
      });
      expect(
        await call(csms, "upd-1", "UpdateDynamicSchedule", {
          chargingProfileId: 1159,
          scheduleUpdate: { setpoint: -3500 },
        }),
      ).toEqual({ status: "Rejected" });
      expect(
        await call(csms, "naet-1", "NotifyAllowedEnergyTransfer", {
          transactionId: "x",
          allowedEnergyTransfer: ["DC"],
        }),
      ).toEqual({ status: "Rejected" });
      expect(
        await call(csms, "afrr", "AFRRSignal", {
          timestamp: "2026-12-24T00:00:00Z",
          signal: 1,
        }),
      ).toEqual({
        status: "Rejected",
        statusInfo: { reasonCode: "NoSignalWattCurve" },
      });
      for (const [id, action, payload, status] of [
        [
          "der-1",
          "SetDERControl",
          {
            isDefault: true,
            controlId: "c",
            controlType: "LimitMaxDischarge",
            limitMaxDischarge: { priority: 1, pctMaxDischargePower: 50 },
          },
        ],
        ["der-2", "GetDERControl", { requestId: 1 }, "NotFound"],
        ["der-3", "ClearDERControl", { isDefault: true }, "Accepted"],
      ] as const) {
        expect(await call(csms, id, action, payload)).toEqual({
          status: status ?? "NotSupported",
        });
      }
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });
});
