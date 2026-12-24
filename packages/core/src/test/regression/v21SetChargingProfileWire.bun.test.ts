// OCPP 2.1 K01.FR.115 / K01.FR.123: through the wire, a 2.1 station refuses a
// charging profile option it does not support and names the reason, and still
// takes the default operation mode spelled out.
import { expect, test } from "bun:test";
import { Rig } from "../goldenWire/rig";

const profile = (
  id: number,
  schedule: Record<string, unknown>,
  period: Record<string, unknown> = {},
) => ({
  evseId: 0,
  chargingProfile: {
    id,
    stackLevel: 1,
    chargingProfilePurpose: "ChargingStationMaxProfile",
    chargingProfileKind: "Absolute",
    chargingSchedule: [
      {
        id: 1,
        chargingRateUnit: "W",
        chargingSchedulePeriod: [{ startPeriod: 0, limit: 11000, ...period }],
        ...schedule,
      },
    ],
  },
});

test("a 2.1 station answers SetChargingProfile options it does not support with Rejected and a reasonCode", async () => {
  const rig = await Rig.create({ version: "2.1" });
  try {
    const localTime = await rig.csms.call(
      "SetChargingProfile",
      profile(1, { useLocalTime: true }),
    );
    expect(localTime.payload).toEqual({
      status: "Rejected",
      statusInfo: { reasonCode: "InvalidSchedule" },
    });
    const setpoint = await rig.csms.call(
      "SetChargingProfile",
      profile(2, {}, { operationMode: "CentralSetpoint", setpoint: 1000 }),
    );
    expect(setpoint.payload).toEqual({
      status: "Rejected",
      statusInfo: { reasonCode: "InvalidOperationMode" },
    });
    const chargingOnly = await rig.csms.call(
      "SetChargingProfile",
      profile(3, {}, { operationMode: "ChargingOnly" }),
    );
    expect(chargingOnly.payload).toEqual({ status: "Accepted" });
  } finally {
    await rig.dispose();
  }
});
