import {
  mainMeterProblem,
  meterRealismProblem,
  type MainMeterConfig,
  type MeterRealism,
} from "../connector/MeterRealism";
import {
  bidirectionalCapabilityProblem,
  type BidirectionalCapability,
} from "../v2x/V2xSchedule";
import {
  dcEfficiencyProblem,
  powerSharingProblem,
  type PowerSharingConfig,
} from "./PowerSharing";
import {
  configurationSeedProblem,
  type ConfigurationSeed,
} from "./configurationSeed";
import { wireFaultsProblem, type WireFault } from "./wireFaults";
import {
  smartChargingProblem,
  type SmartChargingPolicy,
} from "./smartChargingPolicy";
import { bootPolicyProblem, type BootPolicy } from "./bootPolicy";
import {
  tariffCostCapabilityProblem,
  type TariffCostCapability,
} from "./tariffCostKeys";

/**
 * What the charger hardware can deliver (#327): the charger side of
 * "vehicle demand ∩ charger capability ∩ external allocation". Not what the
 * EV accepts (`EVSettings.maxChargingPowerKw`) and not what the CSMS allows
 * (a charging profile); the three compose in `resolveOperatingPoint`.
 *
 * Plain JSON, carried through the `cp.create` parameters, a blueprint's
 * `params`, `ChargePointInitOptions`, the `charge_points` row and the runtime
 * `Connector`. Protocol-agnostic: nothing here imports `ocpp/` or a transport.
 */
export interface ChargerCapabilities {
  /** Per-connector hardware. A connector not listed is uncapped. */
  readonly connectors: ReadonlyArray<ConnectorCapability>;
  /** The station's main meter on connector 0 / EVSE 0 (#617). Opt-in: absent
   *  means the station has none and connector 0 stays unknown. */
  readonly mainMeter?: MainMeterConfig;
  /** The station's power budget and how it is divided between connectors
   *  (#608). Opt-in: absent means connectors are never clamped to a sum. */
  readonly powerSharing?: PowerSharingConfig;
  /** The configuration the station starts with: values, read-only keys,
   *  ranges, allowed values, vendor-specific keys and unsupported keys. Opt-in:
   *  absent means the built-in configuration. Precedence and rules:
   *  `configurationSeed.ts`. */
  readonly configuration?: ConfigurationSeed;
  /** Faults applied to the frames and the connection of the station, in
   *  order. Absent: none. OCPP-J only. Rules: `wireFaults.ts`. */
  readonly faults?: readonly WireFault[];
  /** What the station accepts, applies and forgets of the charging profiles
   *  a CSMS sends. Absent: the standard behaviour. Rules:
   *  `smartChargingPolicy.ts`. */
  readonly smartCharging?: SmartChargingPolicy;
  /** When the BootNotification of a socket open is sent. Absent: at once.
   *  Rules: `bootPolicy.ts`. */
  readonly boot?: BootPolicy;
  /** OCPP 2.x block I: the station shows tariff and cost and publishes
   *  TariffCostCtrlr. Opt-in: absent means no TariffCostCtrlr variable. */
  readonly tariffCost?: TariffCostCapability;
  /** OCPP 2.x block O: the station has a display and stores display
   *  messages (DisplayMessageCtrlr). Opt-in: absent means SetDisplayMessage
   *  is Rejected and DisplayMessageCtrlr.Available is false. */
  readonly displayMessages?: Readonly<Record<string, never>>;
  /** OCPP 2.x: the station reports external electrical limits (K11-K13) and
   *  publishes the SmartChargingCtrlr variables that switch it. Opt-in:
   *  absent means no such variable and no report. */
  readonly externalLimits?: Readonly<Record<string, never>>;
  /** Daemon-hosted OCPP 1.6J: the station has the vendor keys that move it
   *  to another central system (#569). Opt-in: absent means none of them. */
  readonly csmsUrlChange?: Readonly<Record<string, never>>;
  /** OCPP 2.x: the station fails over between its stored network profiles
   *  (B09, B10). Opt-in: absent means no such variable and the station
   *  connects to its own URL. */
  readonly networkFailover?: Readonly<Record<string, never>>;
}

export interface ConnectorCapability {
  /** 1-based connector id, as on the wire. */
  readonly connectorId: number;
  /** The most the hardware delivers on this connector, in watts (> 0). The
   *  station's aggregate is `powerSharing` (#608); without it connectors are
   *  never clamped to a sum. */
  readonly maxDeliveryPowerW: number;
  /** DC conversion efficiency in (0, 1] (#608): the fraction of the AC input
   *  that reaches a DC vehicle. The grid-side meter reads the input; absent
   *  means lossless. */
  readonly dcEfficiency?: number;
  /** Opt-in meter realism of this connector (#614-#616). Absent keeps the
   *  constant, historical MeterValues. */
  readonly meter?: MeterRealism;
  /** The connector can discharge a vehicle (V2X, OCPP 2.1 block Q, #1159).
   *  Opt-in: absent means a charger that only charges, which refuses every
   *  V2X charging profile and DER control as before. */
  readonly bidirectional?: BidirectionalCapability;
}

/** The meter realism of `connectorId`, `undefined` when none. A connector's
 *  `bidirectional` capability rides in it (#1159): a bidirectional connector
 *  has a meter record even without a `meter` object. */
export function meterRealismFor(
  capabilities: ChargerCapabilities | undefined,
  connectorId: number,
): MeterRealism | undefined {
  const entry = capabilities?.connectors.find(
    (c) => c.connectorId === connectorId,
  );
  return entry?.bidirectional
    ? { ...entry.meter, bidirectional: entry.bidirectional }
    : entry?.meter;
}

/** The DC conversion efficiency of `connectorId`, `undefined` when none. */
export function dcEfficiencyFor(
  capabilities: ChargerCapabilities | undefined,
  connectorId: number,
): number | undefined {
  return capabilities?.connectors.find((c) => c.connectorId === connectorId)
    ?.dcEfficiency;
}

/** The delivery cap of `connectorId` in watts, `undefined` when none. */
export function maxDeliveryPowerWFor(
  capabilities: ChargerCapabilities | undefined,
  connectorId: number,
): number | undefined {
  return capabilities?.connectors.find((c) => c.connectorId === connectorId)
    ?.maxDeliveryPowerW;
}

/** The capabilities for `count` identical connectors capped at `kw` each. */
export function uniformChargerCapabilities(
  count: number,
  kw: number,
): {
  connectors: Array<{ connectorId: number; maxDeliveryPowerW: number }>;
} {
  return {
    connectors: Array.from({ length: count }, (_, i) => ({
      connectorId: i + 1,
      maxDeliveryPowerW: kw * 1000,
    })),
  };
}

/** `value` (already checked by {@link chargerCapabilitiesProblem}) with the
 *  `connectors` a block that only seeds configuration leaves out. */
export function withDefaultConnectors(value: object): ChargerCapabilities {
  const { connectors, ...rest } = value as { connectors?: unknown };
  return {
    ...rest,
    connectors: connectors === undefined ? [] : connectors,
  } as ChargerCapabilities;
}

/**
 * Why `value` is not usable chargerCapabilities, or `null`. Used where JSON
 * enters the system (the HTTP body, a stored row) that the zod schema of the
 * control plane does not cover.
 */
export function chargerCapabilitiesProblem(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return "chargerCapabilities must be an object";
  }
  // Left out (undefined) means none; null or any other non-array stays refused.
  const given = (value as { connectors?: unknown }).connectors;
  const connectors = given === undefined ? [] : given;
  if (!Array.isArray(connectors)) {
    return "chargerCapabilities.connectors must be an array";
  }
  const seen = new Set<number>();
  for (const entry of connectors) {
    if (typeof entry !== "object" || entry === null) {
      return "chargerCapabilities.connectors entries must be objects";
    }
    const { connectorId, maxDeliveryPowerW, meter, dcEfficiency } =
      entry as Record<string, unknown>;
    const bidirectional = (entry as Record<string, unknown>).bidirectional;
    if (bidirectional !== undefined) {
      const problem = bidirectionalCapabilityProblem(bidirectional);
      if (problem) return `chargerCapabilities ${problem}`;
    }
    if (
      typeof connectorId !== "number" ||
      !Number.isInteger(connectorId) ||
      connectorId < 1
    ) {
      return "chargerCapabilities connectorId must be an integer of at least 1";
    }
    if (seen.has(connectorId)) {
      return `chargerCapabilities names connector ${connectorId} twice`;
    }
    seen.add(connectorId);
    if (
      typeof maxDeliveryPowerW !== "number" ||
      !Number.isFinite(maxDeliveryPowerW) ||
      maxDeliveryPowerW <= 0
    ) {
      return "chargerCapabilities maxDeliveryPowerW must be a positive number of watts";
    }
    if (dcEfficiency !== undefined) {
      const problem = dcEfficiencyProblem(dcEfficiency);
      if (problem) return `chargerCapabilities ${problem}`;
    }
    if (meter !== undefined) {
      const problem = meterRealismProblem(meter);
      if (problem) return `chargerCapabilities ${problem}`;
    }
  }
  const powerSharing = (value as { powerSharing?: unknown }).powerSharing;
  if (powerSharing !== undefined) {
    const problem = powerSharingProblem(powerSharing);
    if (problem) return `chargerCapabilities ${problem}`;
  }
  const configuration = (value as { configuration?: unknown }).configuration;
  if (configuration !== undefined) {
    const problem = configurationSeedProblem(configuration);
    if (problem) return `chargerCapabilities ${problem}`;
  }
  const faults = (value as { faults?: unknown }).faults;
  if (faults !== undefined) {
    const problem = wireFaultsProblem(faults);
    if (problem) return `chargerCapabilities ${problem}`;
  }
  const smartCharging = (value as { smartCharging?: unknown }).smartCharging;
  if (smartCharging !== undefined) {
    const problem = smartChargingProblem(smartCharging);
    if (problem) return `chargerCapabilities ${problem}`;
  }
  const boot = (value as { boot?: unknown }).boot;
  if (boot !== undefined) {
    const problem = bootPolicyProblem(boot);
    if (problem) return `chargerCapabilities ${problem}`;
  }
  const tariffCost = (value as { tariffCost?: unknown }).tariffCost;
  if (tariffCost !== undefined) {
    const problem = tariffCostCapabilityProblem(tariffCost);
    if (problem) return `chargerCapabilities ${problem}`;
  }
  for (const name of [
    "displayMessages",
    "externalLimits",
    "csmsUrlChange",
    "networkFailover",
  ] as const) {
    const option = (value as Record<string, unknown>)[name];
    if (
      option !== undefined &&
      (typeof option !== "object" ||
        option === null ||
        Array.isArray(option) ||
        Object.keys(option).length > 0)
    ) {
      return `chargerCapabilities ${name} must be an empty object`;
    }
  }
  const mainMeter = (value as { mainMeter?: unknown }).mainMeter;
  if (mainMeter !== undefined) {
    const problem = mainMeterProblem(mainMeter);
    if (problem) return `chargerCapabilities ${problem}`;
  }
  return null;
}
