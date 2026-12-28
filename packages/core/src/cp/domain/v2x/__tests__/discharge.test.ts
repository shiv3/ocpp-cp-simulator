import { afterEach, describe, expect, it, vi } from "vitest";
import { Connector } from "../../connector/Connector";
import type { ActiveChargingProfile } from "../../connector/ConnectorEvents";
import type { EVSettings } from "../../connector/EVSettings";
import {
  buildSampledValues,
  type SampledValue,
} from "../../connector/MeterValueBuilder";
import type { Transaction } from "../../connector/Transaction";
import { meterRealismFor } from "../../charge-point/ChargerCapabilities";
import { Logger, LogLevel } from "../../../shared/Logger";
import {
  ChargingProfileKindType,
  ChargingProfilePurposeType,
  ChargingRateUnitType,
  OCPPStatus,
} from "../../types/OcppTypes";
import { importLimitOf, type V2xPeriodTerm } from "../V2xSchedule";

afterEach(() => {
  vi.useRealTimers();
});

const T0 = new Date("2026-06-01T12:00:00Z");

const MEASURANDS = [
  "Power.Active.Import",
  "Power.Active.Export",
  "Power.Active.Setpoint",
  "Power.Active.Residual",
  "Current.Import",
  "Current.Export",
  "Energy.Active.Import.Register",
  "Energy.Active.Export.Register",
  "SoC",
];

/** A 10 kWh vehicle at 50 % on a 230 V single-phase connector. */
function connectorWith(options: {
  station?: number;
  vehicle?: EVSettings["bidirectional"];
  sync?: boolean;
}): Connector {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  const connector = new Connector(1, new Logger(LogLevel.ERROR));
  connector.evSettings = {
    ...connector.evSettings,
    batteryCapacityKwh: 10,
    maxChargingPowerKw: 7,
    initialSoc: 50,
    ...(options.vehicle && { bidirectional: options.vehicle }),
  };
  connector.setMeterRealism(
    meterRealismFor(
      {
        connectors: [
          {
            connectorId: 1,
            maxDeliveryPowerW: 7_000,
            ...(options.station !== undefined && {
              bidirectional: { maxDischargePowerW: options.station },
            }),
          },
        ],
      },
      1,
    ),
  );
  connector.socMeterSyncEnabled = options.sync ?? true;
  connector.soc = 50;
  connector.status = OCPPStatus.Charging;
  const tx: Transaction = {
    id: 1,
    connectorId: 1,
    tagId: "TAG",
    meterStart: 0,
    meterStop: null,
    startTime: new Date(),
    stopTime: null,
    meterSent: false,
  };
  connector.beginTransaction(tx);
  return connector;
}

function profile(terms: Array<[number, V2xPeriodTerm]>): ActiveChargingProfile {
  return {
    chargingProfileId: 7,
    connectorId: 1,
    stackLevel: 0,
    chargingProfilePurpose: ChargingProfilePurposeType.TxProfile,
    chargingProfileKind: ChargingProfileKindType.Relative,
    chargingRateUnit: ChargingRateUnitType.W,
    chargingSchedulePeriods: terms.map(([startPeriod, v2x]) => ({
      startPeriod,
      limit: importLimitOf(v2x),
      v2x,
    })),
  };
}

function value(samples: SampledValue[], measurand: string): string {
  return samples.find((s) => s.measurand === measurand)?.value ?? "missing";
}

/** One register tick per second for `seconds`. */
function run(connector: Connector, seconds: number): void {
  connector.startManualMeterStrategy({
    kind: "increment",
    intervalSeconds: 1,
    incrementValue: 1_000_000,
  });
  vi.advanceTimersByTime(seconds * 1_000);
}

describe("discharge under a V2X setpoint (#1159)", () => {
  it("exports the setpoint, imports nothing and takes the energy out of the battery", () => {
    const connector = connectorWith({
      station: 5_000,
      vehicle: { maxDischargePowerKw: 4 },
    });
    connector.addChargingProfile(
      profile([[0, { operationMode: "CentralSetpoint", setpoint: -3_000 }]]),
    );
    // 3 kW for 600 s is 500 Wh: 5 % of a 10 kWh battery.
    run(connector, 600);
    const s = buildSampledValues(connector, MEASURANDS, "Sample.Periodic");
    expect(value(s, "Power.Active.Import")).toBe("0");
    expect(value(s, "Power.Active.Export")).toBe("3000");
    expect(value(s, "Power.Active.Setpoint")).toBe("-3000");
    expect(value(s, "Power.Active.Residual")).toBe("0");
    expect(value(s, "Current.Import")).toBe("0.0");
    // 3000 W / 230 V
    expect(value(s, "Current.Export")).toBe("13.0");
    expect(value(s, "Energy.Active.Import.Register")).toBe("0");
    expect(value(s, "Energy.Active.Export.Register")).toBe("500");
    expect(connector.soc).toBeCloseTo(45, 6);
    expect(connector.status).toBe(OCPPStatus.Charging);
  });

  it("caps the discharge at the lower of dischargeLimit, the EVSE and the vehicle", () => {
    const cases: Array<[V2xPeriodTerm, number, number, string]> = [
      // setpoint, station W, vehicle kW, expected export
      [
        { operationMode: "CentralSetpoint", setpoint: -6_000 },
        5_000,
        4,
        "4000",
      ],
      [
        { operationMode: "CentralSetpoint", setpoint: -6_000 },
        3_500,
        4,
        "3500",
      ],
      [
        {
          operationMode: "CentralSetpoint",
          setpoint: -6_000,
          dischargeLimit: -2_000,
        },
        5_000,
        4,
        "2000",
      ],
    ];
    for (const [term, station, vehicleKw, expected] of cases) {
      const connector = connectorWith({
        station,
        vehicle: { maxDischargePowerKw: vehicleKw },
      });
      connector.addChargingProfile(profile([[0, term]]));
      const s = buildSampledValues(connector, MEASURANDS, "Sample.Periodic");
      expect(value(s, "Power.Active.Export")).toBe(expected);
    }
  });

  it("reports the capped setpoint and a negative residual when the vehicle gives less", () => {
    const connector = connectorWith({
      station: 5_000,
      vehicle: { maxDischargePowerKw: 2 },
    });
    connector.addChargingProfile(
      profile([[0, { operationMode: "CentralSetpoint", setpoint: -3_000 }]]),
    );
    const s = buildSampledValues(connector, MEASURANDS, "Sample.Periodic");
    expect(value(s, "Power.Active.Export")).toBe("2000");
    expect(value(s, "Power.Active.Setpoint")).toBe("-3000");
    // Q 2.4: export + setpoint = 2000 - 3000
    expect(value(s, "Power.Active.Residual")).toBe("-1000");
  });

  it("stops discharging at the vehicle's SoC floor", () => {
    const connector = connectorWith({
      station: 5_000,
      vehicle: { maxDischargePowerKw: 4, minSocPercent: 48 },
    });
    connector.addChargingProfile(
      profile([[0, { operationMode: "CentralSetpoint", setpoint: -3_600 }]]),
    );
    // 3.6 kW is 1 Wh per second: 48 % is 200 Wh under 50 %, reached at 200 s.
    run(connector, 300);
    expect(connector.exportRegisterWh).toBe(200);
    expect(connector.soc).toBeCloseTo(48, 6);
    const s = buildSampledValues(connector, MEASURANDS, "Sample.Periodic");
    expect(value(s, "Power.Active.Export")).toBe("0");
    expect(value(s, "Power.Active.Import")).toBe("0");
    expect(value(s, "Power.Active.Residual")).toBe("-3600");
  });

  // The export used to be integrated by the tick of the meter strategy only,
  // with the power of the tick for the whole interval.
  it("counts the discharge without a meter strategy", () => {
    const connector = connectorWith({
      station: 5_000,
      vehicle: { maxDischargePowerKw: 4 },
    });
    connector.addChargingProfile(
      profile([
        [0, { operationMode: "CentralSetpoint", setpoint: -3_600 }],
        [100, { operationMode: "CentralSetpoint", setpoint: -1_800 }],
      ]),
    );
    vi.advanceTimersByTime(60_500);
    // 3.6 kW is 1 Wh per second, up to the instant of the read.
    expect(connector.exportRegisterWh).toBe(61); // 60.5, rounded
    vi.advanceTimersByTime(139_500);
    // 99 Wh up to 99 s, then 0.5 Wh for each of the 101 seconds to 200 s.
    expect(connector.exportRegisterWh).toBe(150); // 149.5, rounded
    // 50 % - 149.5 Wh / 10 kWh
    expect(connector.soc).toBeCloseTo(48.505, 6);
  });

  it("counts the same with a slow meter strategy as with a fast one", () => {
    const exported = [1, 60].map((intervalSeconds) => {
      const connector = connectorWith({
        station: 5_000,
        vehicle: { maxDischargePowerKw: 4, minSocPercent: 49 },
      });
      connector.addChargingProfile(
        profile([[0, { operationMode: "CentralSetpoint", setpoint: -3_600 }]]),
      );
      connector.startManualMeterStrategy({
        kind: "increment",
        intervalSeconds,
        incrementValue: 10,
      });
      vi.advanceTimersByTime(150_000);
      return [connector.exportRegisterWh, connector.soc];
    });
    // The floor of 49 % is 100 Wh under 50 %.
    expect(exported).toEqual([
      [100, 49],
      [100, 49],
    ]);
  });

  it("stops counting when the vehicle stops, and tells whoever listens of the SoC", () => {
    const connector = connectorWith({
      station: 5_000,
      vehicle: { maxDischargePowerKw: 4 },
    });
    connector.addChargingProfile(
      profile([[0, { operationMode: "CentralSetpoint", setpoint: -3_600 }]]),
    );
    const heard: Array<number | null> = [];
    connector.events.on("socChange", ({ soc }) => heard.push(soc));
    vi.advanceTimersByTime(10_000);
    expect(heard).toHaveLength(10);
    connector.status = OCPPStatus.SuspendedEV;
    vi.advanceTimersByTime(60_000);
    expect(connector.exportRegisterWh).toBe(10);
  });

  it("follows a charging setpoint as an import cap and then discharges", () => {
    const connector = connectorWith({
      station: 5_000,
      vehicle: { maxDischargePowerKw: 4 },
      sync: true,
    });
    connector.addChargingProfile(
      profile([
        [0, { operationMode: "CentralSetpoint", setpoint: 3_600 }],
        [100, { operationMode: "CentralSetpoint", setpoint: -1_800 }],
        [300, { operationMode: "Idle" }],
      ]),
    );
    // The register ticks once a second and reads the power at the tick: the
    // ticks at 1..99 s charge at 3.6 kW (1 Wh each), the tick at 100 s is
    // already in the discharge period.
    run(connector, 100);
    expect(connector.meterValue).toBe(99);
    expect(connector.exportRegisterWh).toBe(1); // 0.5 Wh, rounded
    vi.advanceTimersByTime(200_000);
    // The ticks at 100..299 s discharge at 1.8 kW (0.5 Wh each): 100 Wh.
    expect(connector.exportRegisterWh).toBe(100);
    expect(connector.meterValue).toBe(99);
    // 50 % + (99 Wh - 100 Wh) / 10 kWh
    expect(connector.soc).toBeCloseTo(49.99, 6);
    const s = buildSampledValues(connector, MEASURANDS, "Sample.Periodic");
    expect(value(s, "Power.Active.Setpoint")).toBe("0");
    expect(value(s, "Power.Active.Export")).toBe("0");
    expect(value(s, "Power.Active.Import")).toBe("0");
  });

  it("drops a Dynamic profile whose duration passes without an update (K28.FR.13)", () => {
    const connector = connectorWith({
      station: 5_000,
      vehicle: { maxDischargePowerKw: 4 },
    });
    // As the 2.1 handler stores a Dynamic profile: an Absolute schedule that
    // starts at the time of the last update.
    connector.addChargingProfile({
      ...profile([[0, { operationMode: "CentralSetpoint", setpoint: -3_600 }]]),
      chargingProfileKind: ChargingProfileKindType.Absolute,
      startSchedule: T0.toISOString(),
      duration: 60,
      dynamic: { updateTime: T0.toISOString() },
    });
    run(connector, 120);
    // 1 Wh a second while the profile is valid (the ticks at 1..59 s); from
    // 60 s on no profile applies and the vehicle charges at its 7 kW again.
    expect(connector.exportRegisterWh).toBe(59);
    expect(connector.soc).toBeGreaterThan(50 - 0.59);
    const s = buildSampledValues(connector, MEASURANDS, "Sample.Periodic");
    expect(value(s, "Power.Active.Import")).toBe("7000");
    expect(value(s, "Power.Active.Export")).toBe("0");
  });

  it("moves no power when the vehicle or the EVSE is not bidirectional", () => {
    for (const options of [
      { station: 5_000 },
      { vehicle: { maxDischargePowerKw: 4 } },
    ]) {
      const connector = connectorWith(options);
      connector.addChargingProfile(
        profile([[0, { operationMode: "CentralSetpoint", setpoint: -3_000 }]]),
      );
      run(connector, 60);
      expect(connector.exportRegisterWh).toBe(0);
      expect(connector.meterValue).toBe(0);
      expect(connector.soc).toBe(50);
    }
  });

  it("leaves a connector without the capability byte-identical", () => {
    const connector = connectorWith({});
    const s = buildSampledValues(connector, MEASURANDS, "Sample.Periodic");
    expect(value(s, "Power.Active.Import")).toBe("7000");
    expect(s.find((x) => x.measurand === "Power.Active.Setpoint")).toEqual({
      value: "0",
      context: "Sample.Periodic",
      measurand: "Power.Active.Setpoint",
    });
    expect(s.find((x) => x.measurand === "Power.Active.Export")).toEqual({
      value: "0",
      context: "Sample.Periodic",
      measurand: "Power.Active.Export",
    });
  });
});
