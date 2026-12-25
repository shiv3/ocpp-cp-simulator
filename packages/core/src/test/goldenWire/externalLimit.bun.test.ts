import { afterEach, describe, expect, it } from "bun:test";

import { OCPPStatus } from "../../cp/domain/types/OcppTypes";
import { externalLimitsOf } from "../../cp/domain/charge-point/ExternalLimitStore";
import type { WireFrame } from "./FakeCsms";
import { Rig } from "./rig";

/**
 * #931, the issue's POC steps 2-3 against the fake CSMS: a 9 kW CSMS profile,
 * a 6 kW external limit and a vehicle that would take 22 kW. The MeterValues
 * on the wire follow the tighter cap, the profile the CSMS reads back is not
 * changed, and clearing the external limit recovers the profile limit.
 * Real station, real socket, fake CSMS; not a golden fixture.
 */
const rigs: Rig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const sampled = "Power.Active.Import,Power.Offered";

function sample(frame: WireFrame, measurand: string): number | undefined {
  const p = frame.payload as {
    meterValue?: Array<{
      sampledValue: Array<{ measurand?: string; value: string | number }>;
    }>;
  };
  const value = p.meterValue
    ?.flatMap((mv) => mv.sampledValue)
    .find((sv) => sv.measurand === measurand)?.value;
  return value === undefined ? undefined : Number(value);
}

async function triggerMeterValues(rig: Rig): Promise<WireFrame> {
  const from = rig.csms.mark();
  await rig.csms.call(
    "TriggerMessage",
    rig.is16
      ? { requestedMessage: "MeterValues", connectorId: 1 }
      : { requestedMessage: "MeterValues", evse: { id: 1 } },
  );
  return rig.csms.waitForFrame(
    (f) => f.dir === "CP>" && f.action === "MeterValues",
    { from },
  );
}

for (const version of ["1.6", "2.0.1"] as const) {
  describe(`external electrical limit on the wire, OCPP ${version}`, () => {
    it("9 kW profile + 6 kW external: MeterValues read 6 kW; clearing recovers 9 kW", async () => {
      const rig = await Rig.create({ version });
      rigs.push(rig);
      const connector = rig.cp.getConnector(1)!;
      connector.evSettings = {
        ...connector.evSettings,
        maxChargingPowerKw: 22,
        currentType: "AC",
        voltageV: 230,
        phases: 3,
        powerFactor: 1,
      };
      const key = rig.is16
        ? "MeterValuesSampledData"
        : "SampledDataCtrlr.TxUpdatedMeasurands";
      (
        rig.cp as unknown as {
          configuration: { applyChange(k: string, v: string): unknown };
        }
      ).configuration.applyChange(key, sampled);

      rig.plugIn();
      await rig.csms.settle();
      await rig.cp.startTransaction("TAG-1", 1);
      await rig.csms.settle();
      rig.cp.updateConnectorStatus(1, OCPPStatus.Charging);
      await rig.csms.settle();

      const schedule = {
        chargingRateUnit: "W",
        chargingSchedulePeriod: [{ startPeriod: 0, limit: 9000 }],
      };
      await rig.csms.call(
        "SetChargingProfile",
        rig.is16
          ? {
              connectorId: 1,
              csChargingProfiles: {
                chargingProfileId: 1,
                stackLevel: 1,
                chargingProfilePurpose: "TxProfile",
                chargingProfileKind: "Absolute",
                transactionId: rig.transactionId(1),
                chargingSchedule: schedule,
              },
            }
          : {
              evseId: 1,
              chargingProfile: {
                id: 1,
                stackLevel: 1,
                chargingProfilePurpose: "TxProfile",
                chargingProfileKind: "Absolute",
                transactionId: rig.transactionId(1),
                chargingSchedule: [{ id: 1, ...schedule }],
              },
            },
      );
      await rig.csms.settle();

      const profileOnly = await triggerMeterValues(rig);
      expect(sample(profileOnly, "Power.Active.Import")).toBe(9000);

      externalLimitsOf(rig.cp).set({
        connectorId: 1,
        source: "site-ems",
        maxPowerW: 6000,
      });
      const capped = await triggerMeterValues(rig);
      expect(sample(capped, "Power.Active.Import")).toBe(6000);
      // Power.Offered is asserted on 1.6 only: the 2.0.1 triggered sample
      // does not carry it with this configuration.
      const offered = sample(capped, "Power.Offered");
      if (rig.is16) expect(offered).toBe(6000);
      // The CSMS allocation is untouched.
      expect(connector.operatingPoint().scheduleLimitW).toBe(9000);
      expect(connector.operatingPoint().limitedBy).toBe("external");

      externalLimitsOf(rig.cp).clear(1);
      const recovered = await triggerMeterValues(rig);
      expect(sample(recovered, "Power.Active.Import")).toBe(9000);
    });

    it("the limit keeps applying through a WebSocket outage", async () => {
      const rig = await Rig.create({
        version,
        transportOptions: {
          reconnect: { mode: "fixed", baseDelayMs: 50, maxAttempts: 20 },
        },
      });
      rigs.push(rig);
      const connector = rig.cp.getConnector(1)!;
      connector.evSettings = {
        ...connector.evSettings,
        maxChargingPowerKw: 22,
        currentType: "AC",
        voltageV: 230,
        phases: 3,
        powerFactor: 1,
      };
      rig.plugIn();
      await rig.csms.settle();
      await rig.cp.startTransaction("TAG-1", 1);
      await rig.csms.settle();
      rig.cp.updateConnectorStatus(1, OCPPStatus.Charging);
      await rig.csms.settle();

      externalLimitsOf(rig.cp).set({
        connectorId: 1,
        source: "site-ems",
        maxPowerW: 6000,
        ttlMs: 600_000,
      });
      rig.csms.dropConnection();
      await rig.until(() => !rig.csms.connected, "the drop");
      // Offline: the cap still binds and the lease is untouched.
      expect(connector.operatingPoint().boundW).toBe(6000);
      expect(externalLimitsOf(rig.cp).list(1)).toHaveLength(1);

      await rig.reconnected(2);
      await rig.csms.settle();
      const after = await triggerMeterValues(rig);
      expect(sample(after, "Power.Active.Import")).toBe(6000);
    });
  });
}
