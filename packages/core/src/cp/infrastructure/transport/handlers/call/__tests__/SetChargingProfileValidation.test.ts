import { describe, it, expect } from "vitest";
import { SetChargingProfileHandler } from "../SmartChargingHandlers";
import { HandlerCallError } from "../../HandlerCallError";
import type { HandlerContext } from "../../MessageHandlerRegistry";
import { createChargePoint } from "../../../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../../../domain/types/OcppTypes";

/**
 * OCPP 1.6 SetChargingProfile checks of the schedule and of the Smart
 * Charging configuration keys (§9.4): every one answers Rejected and
 * installs nothing.
 */
function setup() {
  const chargePoint = createChargePoint(
    "CP-SCP-VAL",
    DefaultBootNotification,
    2,
    "ws://stub",
    null,
    null,
  );
  const ctx = { chargePoint, logger: chargePoint.logger } as HandlerContext;
  const handler = new SetChargingProfileHandler();
  const profile = (
    id: number,
    periods: Array<{ startPeriod: number; limit: number }> = [
      { startPeriod: 0, limit: 6000 },
    ],
    extra: Record<string, unknown> = {},
    unit = "W",
  ) => ({
    chargingProfileId: id,
    stackLevel: 1,
    chargingProfilePurpose: "TxDefaultProfile",
    chargingProfileKind: "Absolute",
    chargingSchedule: {
      chargingRateUnit: unit,
      chargingSchedulePeriod: periods,
    },
    ...extra,
  });
  const set = (connectorId: number, p: ReturnType<typeof profile>) =>
    (
      handler.handle({ connectorId, csChargingProfiles: p } as never, ctx) as {
        status: string;
      }
    ).status;
  const count = () =>
    chargePoint.stationProfiles.all().length +
    [...chargePoint.connectors.values()].reduce(
      (n, c) => n + c.chargingProfiles.length,
      0,
    );
  const setKey = (key: string, value: number | string[]) =>
    chargePoint.configuration.setRuntimeValue(key, value);
  return { chargePoint, set, profile, count, setKey };
}

describe("SetChargingProfile schedule checks (OCPP 1.6)", () => {
  it("rejects a schedule whose first period does not start at 0 (errata 3.45, 3.70)", () => {
    const { set, profile, count } = setup();
    expect(set(1, profile(1, [{ startPeriod: 5, limit: 6000 }]))).toBe(
      "Rejected",
    );
    expect(count()).toBe(0);
  });

  it("rejects periods that are not in increasing startPeriod order (§7.14)", () => {
    const { set, profile, count } = setup();
    const periods = [
      { startPeriod: 0, limit: 6000 },
      { startPeriod: 100, limit: 5000 },
      { startPeriod: 50, limit: 4000 },
    ];
    expect(set(1, profile(1, periods))).toBe("Rejected");
    const repeated = [
      { startPeriod: 0, limit: 6000 },
      { startPeriod: 0, limit: 5000 },
    ];
    expect(set(1, profile(2, repeated))).toBe("Rejected");
    expect(count()).toBe(0);
  });

  it("accepts increasing periods", () => {
    const { set, profile } = setup();
    const periods = [
      { startPeriod: 0, limit: 6000 },
      { startPeriod: 50, limit: 5000 },
      { startPeriod: 100, limit: 4000 },
    ];
    expect(set(1, profile(1, periods))).toBe("Accepted");
  });

  it("rejects more periods than ChargingScheduleMaxPeriods (§9.4.3)", () => {
    const { set, profile, chargePoint } = setup();
    const max = chargePoint.configuration.getInteger(
      "ChargingScheduleMaxPeriods",
    )!;
    const periods = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        startPeriod: i * 60,
        limit: 6000,
      }));
    expect(set(1, profile(1, periods(max + 1)))).toBe("Rejected");
    expect(set(1, profile(1, periods(max)))).toBe("Accepted");
  });

  it("rejects a rate unit ChargingScheduleAllowedChargingRateUnit does not list (§9.4.2)", () => {
    const { set, profile, setKey } = setup();
    setKey("ChargingScheduleAllowedChargingRateUnit", ["Current"]);
    expect(set(1, profile(1, undefined, {}, "W"))).toBe("Rejected");
    expect(set(1, profile(1, [{ startPeriod: 0, limit: 16 }], {}, "A"))).toBe(
      "Accepted",
    );
  });
});

describe("SetChargingProfile and the live Smart Charging keys (OCPP 1.6)", () => {
  it("reads ChargeProfileMaxStackLevel from the live configuration", () => {
    const { set, profile, setKey } = setup();
    setKey("ChargeProfileMaxStackLevel", 2);
    expect(set(1, profile(1, undefined, { stackLevel: 3 }))).toBe("Rejected");
    expect(set(1, profile(1, undefined, { stackLevel: 2 }))).toBe("Accepted");
  });

  it("reads ChargingScheduleMaxPeriods from the live configuration", () => {
    const { set, profile, setKey } = setup();
    setKey("ChargingScheduleMaxPeriods", 1);
    const two = [
      { startPeriod: 0, limit: 6000 },
      { startPeriod: 60, limit: 5000 },
    ];
    expect(set(1, profile(1, two))).toBe("Rejected");
  });

  it("rejects a profile beyond MaxChargingProfilesInstalled, counting every scope (§9.4.5)", () => {
    const { set, profile, setKey, count } = setup();
    setKey("MaxChargingProfilesInstalled", 2);
    expect(set(1, profile(1, undefined, { stackLevel: 1 }))).toBe("Accepted");
    expect(set(0, profile(2, undefined, { stackLevel: 1 }))).toBe("Accepted");
    expect(set(2, profile(3, undefined, { stackLevel: 1 }))).toBe("Rejected");
    expect(count()).toBe(2);
  });

  it("still accepts a replacement when the limit is reached", () => {
    const { set, profile, setKey, count } = setup();
    setKey("MaxChargingProfilesInstalled", 2);
    set(1, profile(1, undefined, { stackLevel: 1 }));
    set(1, profile(2, undefined, { stackLevel: 2 }));
    // Same id: an update.
    expect(set(1, profile(1, undefined, { stackLevel: 1 }))).toBe("Accepted");
    // Same stackLevel and purpose under another id: replaces profile 2.
    expect(set(1, profile(5, undefined, { stackLevel: 2 }))).toBe("Accepted");
    expect(count()).toBe(2);
  });
});

describe("SetChargingProfile for a connector that does not exist (OCPP 1.6 errata 3.39)", () => {
  it.each([3, 9, -1])(
    "answers CALLERROR PropertyConstraintViolation for connectorId %d",
    (connectorId) => {
      const { set, profile, count } = setup();
      let error: unknown;
      try {
        set(connectorId, profile(1));
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(HandlerCallError);
      expect((error as HandlerCallError).errorCode).toBe(
        "PropertyConstraintViolation",
      );
      expect(count()).toBe(0);
    },
  );

  it("still installs on connector 0 and on an existing connector", () => {
    const { set, profile } = setup();
    expect(set(0, profile(1))).toBe("Accepted");
    expect(set(2, profile(2))).toBe("Accepted");
  });
});
