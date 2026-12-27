import type {
  StationOptionPath,
  StationOptionSource,
  StationOptions,
} from "@ocpp-cp-simulator/contracts/stationOptions";
import { STATION_OPTION_PATHS } from "@ocpp-cp-simulator/contracts/stationOptions";
import { isOcpp2Version } from "../types/OcppVersion";
import { meterQuirksOf, meterQuirksProblem } from "../connector/meterQuirks";
import type { BootOnReconnectMode } from "./bootOnReconnect";
import { effectiveBootOnReconnect } from "./bootOnReconnect";
import {
  DEFAULT_OCPP2_STATUS_CADENCE,
  type Ocpp2StatusCadence,
} from "./ChargePointTypes";
import type {
  SmartChargingLoss,
  SmartChargingPolicy,
} from "./smartChargingPolicy";
import type { ChargePointTransportOptions } from "./ChargePointTypes";

/** The value in force of every station option. */
export interface EffectiveStationOptions {
  readonly boot: { readonly onReconnect: BootOnReconnectMode };
  readonly meter: {
    readonly decimalSeparator: "." | ",";
    readonly emptyMeterValues: boolean;
  };
  readonly status: { readonly ocpp2Cadence: Ocpp2StatusCadence };
  readonly smartCharging: {
    readonly profilesLostOn: SmartChargingLoss[];
  };
  readonly reservations: { readonly lostOn: "boot"[] };
}

/** A value the station's version refuses, or an unknown option. */
export class StationOptionError extends Error {
  readonly code = "invalid_option";
}

type Values = Partial<Record<StationOptionPath, unknown>>;

/** The layers above the default, in order of precedence (later wins). */
type Layer = "create" | "runtime" | "scenario";
const LAYERS: readonly Layer[] = ["create", "runtime", "scenario"];

function flatten(options: StationOptions): Values {
  const out: Values = {};
  for (const [group, fields] of Object.entries(options)) {
    for (const [name, value] of Object.entries(fields ?? {})) {
      if (value !== undefined)
        out[`${group}.${name}` as StationOptionPath] = value;
    }
  }
  return out;
}

function defaults(): Values {
  return {
    "boot.onReconnect": "spec",
    "meter.decimalSeparator": ".",
    "meter.emptyMeterValues": false,
    "status.ocpp2Cadence": "everyChange",
    "smartCharging.profilesLostOn": [],
    "reservations.lostOn": [],
  };
}

/**
 * The station options of one station (`stationOptionsSchema`): the value in
 * force of each option and the layer it comes from. Options are read when a
 * decision is made (a reconnect, a sample, a status), so `set` takes effect at
 * once: after every change `onChange` receives the options in force and the
 * station updates the fields its code reads.
 */
export class StationOptionsControl {
  private readonly layers: Record<Layer, Values> = {
    create: {},
    runtime: {},
    scenario: {},
  };

  /**
   * What running scenarios wrote, in the order they wrote it. The scenario
   * layer shows, per option, the latest entry; when its owner ends, the
   * entry before it (an older scenario still running) shows, else the layer
   * below.
   */
  private scenarioEntries: {
    owner: string;
    path: StationOptionPath;
    value: unknown;
  }[] = [];

  constructor(
    private readonly ocppVersion: string,
    created: StationOptions,
    private readonly onChange: (
      effective: EffectiveStationOptions,
      written: readonly StationOptionPath[],
    ) => void,
    /** The 2.x key `BootOnReconnect` as it is now (`undefined` on 1.6). */
    private readonly bootKey: () => boolean | undefined = () => undefined,
  ) {
    this.layers.create = flatten(created);
    this.check(this.valuesInForce());
  }

  /**
   * The values in force and where each comes from. `boot.onReconnect` is the
   * mode the station really uses: the later of the layers and the 2.x key
   * `BootOnReconnect` wins, and `configuration` is the source when the key
   * decides.
   */
  view(): {
    options: EffectiveStationOptions;
    sources: Record<string, StationOptionSource>;
  } {
    const values = this.valuesInForce();
    const sources: Record<string, StationOptionSource> = {};
    for (const path of STATION_OPTION_PATHS) {
      sources[path] =
        [...LAYERS].reverse().find((l) => path in this.layers[l]) ?? "default";
    }
    const layered = values["boot.onReconnect"] as BootOnReconnectMode;
    const inForce = effectiveBootOnReconnect(layered, this.bootKey());
    if (inForce !== layered) {
      values["boot.onReconnect"] = inForce;
      sources["boot.onReconnect"] = "configuration";
    }
    return { options: this.shape(values), sources };
  }

  /** The values the layers give (the key `BootOnReconnect` is not folded in:
   *  see {@link view}). */
  effective(): EffectiveStationOptions {
    return this.shape(this.valuesInForce());
  }

  /**
   * Write `layer` (`runtime`: the control plane; `scenario`: a running
   * scenario). Returns the paths written. Refuses, with nothing written, a
   * value the station's version cannot have.
   */
  set(
    layer: "runtime" | "scenario",
    options: StationOptions,
    owner = "scenario",
  ): StationOptionPath[] {
    const patch = flatten(options);
    const before = this.layers[layer];
    const entriesBefore = this.scenarioEntries;
    if (layer === "scenario") {
      const paths = Object.keys(patch);
      this.scenarioEntries = [
        ...entriesBefore.filter(
          (e) => !(e.owner === owner && paths.includes(e.path)),
        ),
        ...Object.entries(patch).map(([path, value]) => ({
          owner,
          path: path as StationOptionPath,
          value,
        })),
      ];
      this.layers.scenario = this.scenarioValues();
    } else {
      this.layers[layer] = { ...before, ...patch };
    }
    try {
      this.check(this.valuesInForce());
    } catch (error) {
      this.layers[layer] = before;
      this.scenarioEntries = entriesBefore;
      throw error;
    }
    const written = Object.keys(patch) as StationOptionPath[];
    this.onChange(this.effective(), written);
    return written;
  }

  /**
   * End what scenario `owner` wrote: its entries go, and each option shows
   * the entry of an older running scenario, else the layer below. `paths`
   * limits it to those options. Returns the options that changed.
   */
  release(
    owner: string,
    paths?: readonly StationOptionPath[],
  ): StationOptionPath[] {
    const gone = this.scenarioEntries.filter(
      (e) =>
        e.owner === owner && (paths === undefined || paths.includes(e.path)),
    );
    if (gone.length === 0) return [];
    this.scenarioEntries = this.scenarioEntries.filter(
      (e) => !gone.includes(e),
    );
    this.layers.scenario = this.scenarioValues();
    const changed = [...new Set(gone.map((e) => e.path))];
    this.onChange(this.effective(), changed);
    return changed;
  }

  /** Every scenario entry goes (the station was reset or removed). */
  releaseAll(): StationOptionPath[] {
    const owners = new Set(this.scenarioEntries.map((e) => e.owner));
    const changed = new Set<StationOptionPath>();
    for (const o of owners) for (const p of this.release(o)) changed.add(p);
    return [...changed];
  }

  private scenarioValues(): Values {
    const out: Values = {};
    for (const e of this.scenarioEntries) out[e.path] = e.value;
    return out;
  }

  /** Drop the `layer` value of `paths` (the layer below shows again). A
   *  scenario value is dropped for every scenario that wrote it. */
  remove(
    layer: "runtime" | "scenario",
    paths: readonly StationOptionPath[],
  ): StationOptionPath[] {
    if (layer === "scenario") {
      const hit = this.scenarioEntries.filter((e) => paths.includes(e.path));
      this.scenarioEntries = this.scenarioEntries.filter(
        (e) => !paths.includes(e.path),
      );
      this.layers.scenario = this.scenarioValues();
      const gone = [...new Set(hit.map((e) => e.path))];
      if (gone.length > 0) this.onChange(this.effective(), gone);
      return gone;
    }
    const next = { ...this.layers[layer] };
    const gone = paths.filter((p) => p in next);
    for (const p of gone) delete next[p];
    this.layers[layer] = next;
    if (gone.length > 0) this.onChange(this.effective(), gone);
    return gone;
  }

  /** The `layer` value of `path`, `undefined` when that layer has none. */
  layerValue(layer: Layer, path: StationOptionPath): unknown {
    return this.layers[layer][path];
  }

  private valuesInForce(): Values {
    return Object.assign(
      defaults(),
      this.layers.create,
      this.layers.runtime,
      this.layers.scenario,
    );
  }

  private check(values: Values): void {
    const problem = meterQuirksProblem(this.ocppVersion, {
      meterValueDecimalSeparator: values["meter.decimalSeparator"] as "." | ",",
      emptyMeterValues: values["meter.emptyMeterValues"] as boolean,
    });
    if (problem) throw new StationOptionError(problem);
  }

  private shape(v: Values): EffectiveStationOptions {
    return {
      boot: { onReconnect: v["boot.onReconnect"] as BootOnReconnectMode },
      meter: {
        decimalSeparator: v["meter.decimalSeparator"] as "." | ",",
        emptyMeterValues: v["meter.emptyMeterValues"] as boolean,
      },
      status: { ocpp2Cadence: v["status.ocpp2Cadence"] as Ocpp2StatusCadence },
      smartCharging: {
        profilesLostOn: [
          ...(v["smartCharging.profilesLostOn"] as SmartChargingLoss[]),
        ],
      },
      reservations: { lostOn: [...(v["reservations.lostOn"] as "boot"[])] },
    };
  }
}

/** The options a station was created with: the older top-level fields. */
export function createdStationOptions(
  options: ChargePointTransportOptions,
): StationOptions {
  const lost = options.chargerCapabilities?.smartCharging?.profilesLostOn;
  return {
    ...(options.bootOnReconnect === undefined
      ? {}
      : { boot: { onReconnect: options.bootOnReconnect } }),
    meter: {
      ...(options.meterValueDecimalSeparator === undefined
        ? {}
        : { decimalSeparator: options.meterValueDecimalSeparator }),
      ...(options.emptyMeterValues === undefined
        ? {}
        : { emptyMeterValues: options.emptyMeterValues }),
    },
    ...(options.ocpp2StatusCadence === undefined
      ? {}
      : { status: { ocpp2Cadence: options.ocpp2StatusCadence } }),
    ...(lost === undefined
      ? {}
      : { smartCharging: { profilesLostOn: [...lost] } }),
  };
}

/** The smart-charging policy with `profilesLostOn` as the options give it. */
export function smartChargingPolicyWith(
  base: SmartChargingPolicy | undefined,
  lost: readonly SmartChargingLoss[],
): SmartChargingPolicy | undefined {
  const { profilesLostOn: _unused, ...rest } = base ?? {};
  void _unused;
  if (lost.length === 0) {
    return base === undefined && Object.keys(rest).length === 0
      ? undefined
      : rest;
  }
  return { ...rest, profilesLostOn: [...lost] };
}

/** The station the options are written into. */
interface OptionTarget {
  bootOnReconnect: BootOnReconnectMode;
  ocpp2StatusCadence: Ocpp2StatusCadence;
  meterQuirks: { decimalSeparator: "." | ","; emptyMeterValues: boolean };
  readonly ocppVersion: string;
  readonly configuration: {
    getBoolean(key: string): boolean | undefined;
    setRuntimeValue(key: string, value: boolean): boolean;
  };
  readonly stationProfiles: { policy: SmartChargingPolicy | undefined };
}

/** The options of a station under construction, writing into `target`. */
export function stationOptionsOf(
  target: OptionTarget,
  transportOptions: ChargePointTransportOptions,
): StationOptionsControl {
  // The options the station is created with are its first values (a refused
  // meter option throws here, before the station builds anything else).
  target.meterQuirks = meterQuirksOf(target.ocppVersion, transportOptions);
  target.bootOnReconnect = transportOptions.bootOnReconnect ?? "spec";
  target.ocpp2StatusCadence =
    transportOptions.ocpp2StatusCadence ?? DEFAULT_OCPP2_STATUS_CADENCE;
  const smartCharging = transportOptions.chargerCapabilities?.smartCharging;
  const ocpp2 = isOcpp2Version(target.ocppVersion);
  const created = createdStationOptions(transportOptions);
  return new StationOptionsControl(
    target.ocppVersion,
    created,
    (options, written) => {
      target.bootOnReconnect = options.boot.onReconnect;
      // On 2.x the key BootOnReconnect is a view of the same setting. Write
      // it whenever a set or remove names this option (also with the value
      // its layer already has: the later write wins), so an unrelated change
      // cannot undo what the CSMS wrote; as a derived value it is not stored
      // (the option is not either) and a later key write replaces it.
      if (ocpp2 && written.includes("boot.onReconnect")) {
        target.configuration.setRuntimeValue(
          "BootOnReconnect",
          options.boot.onReconnect === "always",
        );
      }
      target.ocpp2StatusCadence = options.status.ocpp2Cadence;
      target.meterQuirks = options.meter;
      target.stationProfiles.policy = smartChargingPolicyWith(
        smartCharging,
        options.smartCharging.profilesLostOn,
      );
    },
    () =>
      ocpp2 ? target.configuration.getBoolean("BootOnReconnect") : undefined,
  );
}
