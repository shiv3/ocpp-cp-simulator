// The cases two engines are compared on: written ones, each about one thing
// that changes what a session draws or when it is read; mixedCases.ts draws
// mixes of all of them. A case is data; runCase.ts performs it.
import type { Behavior } from "@ocpp-cp-simulator/contracts/behavior";
import type { ChargerCapabilities } from "../../cp/domain/charge-point/ChargerCapabilities";
import type { EVSettings } from "../../cp/domain/connector/EVSettings";
import type { MeterRealism } from "../../cp/domain/connector/MeterRealism";
import type { Step } from "../behavior/runScenario";
import type { WireVersion } from "../goldenWire/FakeCsms";

export type Action =
  | { readonly do: "look" }
  | {
      readonly do: "plugIn" | "unplug" | "start" | "stop";
      readonly connector: number;
    }
  | { readonly do: "sample"; readonly connector: number }
  | {
      readonly do: "ready";
      readonly connector: number;
      readonly ready: boolean;
    }
  | {
      readonly do: "vehicle";
      readonly connector: number;
      readonly settings: Partial<EVSettings>;
    }
  | {
      readonly do: "status";
      readonly connector: number;
      readonly status: string;
    }
  | { readonly do: "configure"; readonly key: string; readonly value: string }
  | {
      readonly do: "externalLimit";
      readonly connector: number;
      readonly maxPowerW: number;
      readonly ttlMs: number;
    }
  | { readonly do: "csms"; readonly action: string; readonly payload: unknown }
  | {
      readonly do:
        "disconnect" | "drop" | "connect" | "powerLoss" | "powerRestore";
    }
  | { readonly do: "scenario"; readonly steps: readonly Step[] }
  | { readonly do: "behavior"; readonly behavior: Behavior };

export interface EquivalenceCase {
  readonly name: string;
  readonly version: WireVersion;
  readonly connectors: number;
  readonly charger: ChargerCapabilities;
  readonly configuration: ReadonlyArray<readonly [string, string]>;
  /** The interval of a meter strategy on every connector; absent: none. */
  readonly strategySeconds?: number;
  /** That strategy ends the session at the target SoC. */
  readonly stopsAtTarget?: boolean;
  /** What the CSMS answers to an action, instead of its script. */
  readonly answers?: Readonly<Record<string, unknown>>;
  /** In order of `atMs`, ms since the start. */
  readonly script: ReadonlyArray<{
    readonly atMs: number;
    readonly action: Action;
  }>;
  readonly durationMs: number;
}

export const VERSIONS: readonly WireVersion[] = ["1.6", "2.0.1", "2.1"];
export const MINUTE = 60_000;

export const MEASURANDS =
  "Energy.Active.Import.Register,Power.Active.Import,Current.Import,SoC";

const STATION_LIMIT = "ExampleStationMaxCurrent";

const VEHICLE: Partial<EVSettings> = {
  batteryCapacityKwh: 60,
  maxChargingPowerKw: 50,
  initialSoc: 20,
  targetSoc: 80,
  currentType: "DC",
  chargingCurve: [
    { socPercent: 0, powerFraction: 1 },
    { socPercent: 60, powerFraction: 1 },
    { socPercent: 100, powerFraction: 0.2 },
  ],
};
const TARGET: Partial<EVSettings> = {
  ...VEHICLE,
  vehicleBehavior: { policy: { type: "target-soc" } },
};

interface Options {
  readonly connectors?: number;
  readonly powerW?: number;
  readonly sharedW?: number;
  /** The station's power as a current limit the CSMS can change. */
  readonly sharedA?: number;
  readonly meter?: MeterRealism;
  readonly dischargeW?: number;
  readonly configuration?: ReadonlyArray<readonly [string, string]>;
  readonly minutes?: number;
  /** Run a meter strategy that ticks this often. */
  readonly strategySeconds?: number;
  readonly stopsAtTarget?: boolean;
  readonly answers?: Readonly<Record<string, unknown>>;
  /** 2.x: leave the connector `Preparing` during the session (energy flows by
   *  the transaction's charging state) instead of moving it to `Charging`. */
  readonly staysPreparing?: boolean;
}

export type Script = Array<{ atMs: number; action: Action }>;

export function build(
  name: string,
  version: WireVersion,
  script: Script,
  options: Options = {},
): EquivalenceCase {
  const connectors = options.connectors ?? 1;
  // 1.6 moves to Charging with StartTransaction.conf; on 2.x the hardware does.
  const charging: Script =
    version === "1.6" || options.staysPreparing
      ? []
      : script.flatMap(({ atMs, action }) =>
          action.do === "start"
            ? [
                {
                  atMs: atMs + 200,
                  action: {
                    do: "status" as const,
                    connector: action.connector,
                    status: "Charging",
                  },
                },
              ]
            : [],
        );
  return {
    name: `${name} (${version})`,
    version,
    connectors,
    charger: {
      connectors: Array.from({ length: connectors }, (_, i) => ({
        connectorId: i + 1,
        maxDeliveryPowerW: options.powerW ?? 50_000,
        meter: { energyFromPower: true, ...options.meter },
        ...(options.dischargeW === undefined
          ? {}
          : { bidirectional: { maxDischargePowerW: options.dischargeW } }),
      })),
      ...(options.sharedW === undefined && options.sharedA === undefined
        ? {}
        : {
            powerSharing: {
              ...(options.sharedW === undefined
                ? {}
                : { totalPowerW: options.sharedW }),
              ...(options.sharedA === undefined
                ? {}
                : {
                    currentLimit: {
                      key: STATION_LIMIT,
                      valueA: options.sharedA,
                    },
                  }),
              strategy: "active" as const,
            },
          }),
    },
    configuration: [
      ["MeterValueSampleInterval", "60"],
      ["MeterValuesSampledData", MEASURANDS],
      ["ConnectionTimeOut", "0"],
      ["AuthorizeBeforeLocalStart", "false"],
      ...(options.configuration ?? []),
    ],
    ...(options.strategySeconds === undefined
      ? {}
      : { strategySeconds: options.strategySeconds }),
    ...(options.stopsAtTarget ? { stopsAtTarget: true } : {}),
    ...(options.answers === undefined ? {} : { answers: options.answers }),
    script: [...script, ...charging].sort((a, b) => a.atMs - b.atMs),
    durationMs: (options.minutes ?? 20) * MINUTE,
  };
}

/** A vehicle arrives and its session starts, a little off the full second. */
export function arrival(
  atMs: number,
  connector = 1,
  settings: Partial<EVSettings> = TARGET,
): Script {
  return [
    { atMs, action: { do: "vehicle", connector, settings } },
    { atMs, action: { do: "plugIn", connector } },
    { atMs: atMs + 1_300, action: { do: "start", connector } },
  ];
}

const at = (minutes: number, action: Action): Script[number] => ({
  atMs: Math.round(minutes * MINUTE),
  action,
});

/** A charging profile in the shape of the version. */
export function setProfile(
  version: WireVersion,
  connector: number,
  id: number,
  periods: ReadonlyArray<
    readonly [startS: number, limitW: number, phases?: number]
  >,
): Action {
  const schedule = {
    chargingRateUnit: "W",
    chargingSchedulePeriod: periods.map(
      ([startPeriod, limit, numberPhases]) => ({
        startPeriod,
        limit,
        ...(numberPhases === undefined ? {} : { numberPhases }),
      }),
    ),
  };
  const common = {
    stackLevel: id % 5,
    chargingProfilePurpose: "TxDefaultProfile",
    chargingProfileKind: "Relative",
  };
  return {
    do: "csms",
    action: "SetChargingProfile",
    payload:
      version === "1.6"
        ? {
            connectorId: connector,
            csChargingProfiles: {
              chargingProfileId: id,
              ...common,
              chargingSchedule: schedule,
            },
          }
        : {
            evseId: connector,
            chargingProfile: {
              id,
              ...common,
              chargingSchedule: [{ id, ...schedule }],
            },
          },
  };
}

export function clearProfiles(): Action {
  return { do: "csms", action: "ClearChargingProfile", payload: {} };
}

export function reset(version: WireVersion, hard: boolean): Action {
  return {
    do: "csms",
    action: "Reset",
    payload:
      version === "1.6"
        ? { type: hard ? "Hard" : "Soft" }
        : { type: hard ? "Immediate" : "OnIdle" },
  };
}

/** The current limit the connectors share. No OCPP 2.x variable stands for the
 *  key, so there it is written where a SetVariables would write it. */
function stationLimit(version: WireVersion, amps: number): Action {
  const [key, value] = [STATION_LIMIT, String(amps)];
  return version === "1.6"
    ? { do: "csms", action: "ChangeConfiguration", payload: { key, value } }
    : { do: "configure", key, value };
}

export function discharge(setpoint: number): Action {
  return {
    do: "csms",
    action: "SetChargingProfile",
    payload: {
      evseId: 1,
      chargingProfile: {
        id: 900,
        stackLevel: 9,
        chargingProfilePurpose: "TxDefaultProfile",
        chargingProfileKind: "Relative",
        chargingSchedule: [
          {
            id: 1,
            chargingRateUnit: "W",
            chargingSchedulePeriod: [
              { startPeriod: 0, operationMode: "ChargingOnly", limit: 11_000 },
              {
                startPeriod: 300,
                operationMode: "CentralSetpoint",
                setpoint,
                dischargeLimit: setpoint - 500,
              },
            ],
          },
        ],
      },
    },
  };
}

const EVSE_POWER = {
  component: { name: "EVSE", evse: { id: 1 } },
  variable: { name: "Power" },
};

function readPower(): Action {
  return {
    do: "csms",
    action: "GetVariables",
    payload: { getVariableData: [{ attributeType: "Actual", ...EVSE_POWER }] },
  };
}

function monitorPower(type: string, value: number): Action {
  return {
    do: "csms",
    action: "SetVariableMonitoring",
    payload: {
      setMonitoringData: [{ value, type, severity: 5, ...EVSE_POWER }],
    },
  };
}

/** Waits on the register and on the clock, as a behavior does. */
const watcher: Behavior = {
  api: 1,
  id: "watcher",
  async main(ctx) {
    while (!ctx.stopping) {
      await ctx.sleep(97_000);
      const c = ctx.connector(1);
      await ctx.send("DataTransfer", {
        vendorId: "Example",
        data: JSON.stringify(c ?? null),
      });
    }
  },
};

/** The written cases of one version. */
export function writtenCases(version: WireVersion): EquivalenceCase[] {
  const make = (name: string, script: Script, options?: Options) =>
    build(name, version, script, options);
  const cases = [
    make("a session to its target, sampled each minute", arrival(500), {
      minutes: 60,
    }),
    make("no vehicle behavior", [
      ...arrival(500, 1, VEHICLE),
      at(15, { do: "stop", connector: 1 }),
    ]),
    make("the connector stays Preparing on 2.x", arrival(500), {
      staysPreparing: true,
    }),
    make("a meter strategy paces the register", arrival(500), {
      strategySeconds: 7,
    }),
    make("a meter strategy ends the session at the target", arrival(500), {
      strategySeconds: 11,
      stopsAtTarget: true,
      minutes: 60,
    }),
    make(
      "an id the CSMS refuses, with some energy still allowed",
      arrival(500),
      {
        configuration: [
          ["StopTransactionOnInvalidId", "false"],
          ["MaxEnergyOnInvalidId", "3210"],
        ],
        answers: {
          StartTransaction: {
            transactionId: 1,
            idTagInfo: { status: "Invalid" },
          },
          TransactionEvent: { idTokenInfo: { status: "Invalid" } },
        },
      },
    ),
    make("looked at between samples", [
      ...arrival(500),
      ...[3.11, 3.12, 7.0083, 9.5, 12.0217].map((m) => at(m, { do: "look" })),
      at(8.337, { do: "sample", connector: 1 }),
    ]),
    make("clock-aligned samples", arrival(500), {
      configuration: [
        ["ClockAlignedDataInterval", "300"],
        ["MeterValuesAlignedData", MEASURANDS],
      ],
    }),
    make(
      "four connectors share the power",
      [
        ...arrival(500, 1),
        ...arrival(90_250, 2),
        ...arrival(90_250, 3),
        ...arrival(245_000, 4, VEHICLE),
        at(9, { do: "stop", connector: 2 }),
        at(12.5, { do: "ready", connector: 1, ready: false }),
        at(14, { do: "unplug", connector: 3 }),
      ],
      { connectors: 4, sharedW: 70_000 },
    ),
    make("profiles with periods, replaced and cleared", [
      ...arrival(500),
      at(
        2,
        setProfile(version, 1, 1, [
          [0, 30_000],
          [200, 0],
          [320, 12_345],
        ]),
      ),
      at(
        9.01,
        setProfile(version, 1, 2, [
          [0, 41_000],
          [77, 7_000],
        ]),
      ),
      at(14.4, clearProfiles()),
    ]),
    make(
      "phases change during the session",
      [
        ...arrival(500, 1, {
          ...TARGET,
          currentType: "AC",
          maxChargingPowerKw: 22,
          phases: 3,
        } as Partial<EVSettings>),
        at(
          3,
          setProfile(version, 1, 1, [
            [0, 22_000, 3],
            [120, 7_400, 1],
            [300, 11_000, 3],
          ]),
        ),
      ],
      {
        powerW: 22_000,
        meter: { phases: { loadImbalancePct: 5, voltageImbalancePct: 1 } },
      },
    ),
    make("external limits come, are replaced and run out", [
      ...arrival(500),
      at(3.21, {
        do: "externalLimit",
        connector: 1,
        maxPowerW: 9_999,
        ttlMs: 100_500,
      }),
      at(7, { do: "externalLimit", connector: 1, maxPowerW: 0, ttlMs: 60_000 }),
      at(7.5, {
        do: "externalLimit",
        connector: 1,
        maxPowerW: 20_000,
        ttlMs: 240_000,
      }),
    ]),
    make("the vehicle suspends and resumes", [
      ...arrival(500, 1, {
        ...VEHICLE,
        vehicleBehavior: {
          policy: {
            type: "manual-suspend",
            pauses: [
              { afterMs: 200_000, durationMs: 90_500 },
              { afterMs: 700_250, durationMs: 60_000 },
            ],
          },
        },
      }),
      at(9, { do: "ready", connector: 1, ready: false }),
      at(10.3, { do: "ready", connector: 1, ready: true }),
    ]),
    make(
      "a delayed vehicle with an energy target that ends the session",
      arrival(500, 1, {
        ...VEHICLE,
        vehicleBehavior: {
          policy: { type: "delayed", delayMs: 130_700 },
          intent: { requestedEnergyWh: 5_000 },
          stopWhenDone: true,
        },
      }),
    ),
    make(
      "a departure in the middle",
      arrival(500, 1, {
        ...VEHICLE,
        vehicleBehavior: {
          policy: { type: "departure-planned", marginMs: 60_000 },
          intent: {
            requestedEnergyWh: 6_000,
            departureAt: Date.UTC(2030, 0, 1, 6, 16, 0),
          },
          stopWhenDone: true,
        },
      } as Partial<EVSettings>),
    ),
    make("vehicle settings change during the session", [
      ...arrival(500),
      at(4.4, {
        do: "vehicle",
        connector: 1,
        settings: { maxChargingPowerKw: 17 },
      }),
      at(8, { do: "vehicle", connector: 1, settings: { targetSoc: 30 } }),
      at(11, { do: "vehicle", connector: 1, settings: { targetSoc: 95 } }),
    ]),
    make("fluctuation and a ramp", arrival(500), {
      meter: {
        seed: 7,
        fluctuation: { powerPct: 8, voltagePct: 2, currentPct: 1 },
        rampUp: { shape: "sigmoid", durationSeconds: 95 },
      },
    }),
    make("a forced export", arrival(500), {
      meter: { export: { powerW: 4_321 } },
      strategySeconds: 10,
    }),
    make(
      "the shared current limit changes between two seconds",
      [
        ...arrival(500),
        ...arrival(90_250, 2),
        { atMs: 240_442, action: stationLimit(version, 40) },
        // Between the end of the external limit, at 277.123 s, and the next
        // second of the register.
        {
          atMs: 180_000,
          action: {
            do: "externalLimit",
            connector: 1,
            maxPowerW: 9_000,
            ttlMs: 97_123,
          },
        },
        { atMs: 277_511, action: stationLimit(version, 100) },
        { atMs: 277_512, action: { do: "look" } },
        { atMs: 612_037, action: stationLimit(version, 25) },
        { atMs: 612_391, action: stationLimit(version, 130) },
      ],
      { connectors: 2, sharedA: 80 },
    ),
    make("a fault and its end", [
      ...arrival(500),
      at(4.7, { do: "status", connector: 1, status: "Faulted" }),
      at(6.1, { do: "status", connector: 1, status: "Charging" }),
    ]),
    make("a soft reset, then a hard one", [
      ...arrival(500),
      at(4, reset(version, false)),
      ...arrival(9 * MINUTE),
      at(13, reset(version, true)),
    ]),
    make("offline while charging, and offline at the end", [
      ...arrival(500),
      at(3, { do: "disconnect" }),
      at(8.25, { do: "connect" }),
      at(12, { do: "drop" }),
      at(12.2, { do: "stop", connector: 1 }),
    ]),
    make("the power fails and returns", [
      ...arrival(500),
      at(5, { do: "powerLoss" }),
      at(8.5, { do: "powerRestore" }),
    ]),
    make("a scenario waits for the register", [
      ...arrival(500),
      at(2, {
        do: "scenario",
        steps: [
          {
            id: "wait",
            type: "meterValue",
            data: {
              autoIncrement: true,
              incrementInterval: 7,
              incrementAmount: 100,
              maxValue: 4_000,
              sendMessage: false,
              stopMode: "manual",
            },
          },
          { id: "stop", type: "transaction", data: { action: "stop" } },
        ],
      }),
    ]),
    make("a behavior reads the connector", [
      { atMs: 0, action: { do: "behavior", behavior: watcher } },
      ...arrival(500),
    ]),
    make("the sample interval changes during the session", [
      ...arrival(500),
      at(5, { do: "configure", key: "MeterValueSampleInterval", value: "17" }),
      at(9, { do: "configure", key: "MeterValueSampleInterval", value: "0" }),
      at(13, { do: "configure", key: "MeterValueSampleInterval", value: "90" }),
    ]),
  ];
  if (version !== "1.6") {
    cases.push(
      make("EVSE.Power is read", [
        ...arrival(500),
        ...[0.5, 2.0083, 5.5, 5.512, 11].map((m) => at(m, readPower())),
        at(6, {
          do: "vehicle",
          connector: 1,
          settings: { maxChargingPowerKw: 21 },
        }),
        at(6.0021, readPower()),
      ]),
      make(
        "EVSE.Power is monitored",
        [
          ...arrival(500),
          at(4, monitorPower("Delta", 1_500)),
          at(5.5, monitorPower("UpperThreshold", 40_000)),
          at(6.003, monitorPower("Periodic", 77)),
          at(7, {
            do: "vehicle",
            connector: 1,
            settings: { maxChargingPowerKw: 21 },
          }),
        ],
        { minutes: 60 },
      ),
    );
  }
  if (version === "2.1") {
    cases.push(
      make(
        "charge, then discharge on a setpoint",
        [
          { atMs: 100, action: discharge(-4_000) },
          ...arrival(500, 1, {
            ...TARGET,
            maxChargingPowerKw: 11,
            bidirectional: { maxDischargePowerKw: 5, minSocPercent: 20.5 },
          }),
        ],
        { powerW: 11_000, dischargeW: 5_000, strategySeconds: 10 },
      ),
    );
  }
  return cases;
}
