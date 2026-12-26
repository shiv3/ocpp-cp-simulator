// Device Model lookup for the 2.x handlers (GetVariables, SetVariables,
// SetVariableMonitoring). The definitions live in the registry,
// `domain/device-model/DeviceModelRegistry.ts` (#604); this file resolves a
// request's component / variable / evse onto a registry entry and the
// ConfigurationStore key behind it.
import type { ConfigurationStore } from "../../../domain/charge-point/ConfigurationStore";
import {
  connectorValueKey,
  evseValueKey,
} from "../../../domain/charge-point/runtimeValueKeys";
import { OCPP_2_1 } from "../../../domain/types/OcppVersion";
import {
  DEVICE_MODEL,
  type DeviceModelRegistry,
  type DeviceModelVariableDef,
} from "../../../domain/device-model/DeviceModelRegistry";

export interface DeviceModelEvse {
  readonly id: number;
  readonly connectorId?: number;
}

export type DeviceModelResolution =
  | { readonly status: "UnknownComponent" }
  | { readonly status: "UnknownVariable" }
  | {
      readonly status: "Found";
      /** The ConfigurationStore key (per-EVSE for an EVSE-scoped variable). */
      readonly valueKey: string;
      readonly variable: DeviceModelVariableDef;
    };

/**
 * The registry entry and configuration key behind `component.variable[instance]`,
 * EVSE scope included (#538). An EVSE-scoped component (EVSE, Connector) is
 * only found with an `evse` the station has (B06.FR.06, N04.FR.03); without
 * `evseExists` the station has none (the station resolves `evse` through its
 * topology, #628). The value key is per EVSE, and per connector for the
 * `Connector` component (connector 1 when `evse` names none). A station-wide
 * component ignores `component.evse` here, as GetVariables / SetVariables always
 * did. A 2.1-only variable (`ocpp21Only`) is unknown unless `ocppVersion` is OCPP
 * 2.1, and an `optional` one unless `store` holds a value for it.
 */
export function resolveDeviceModelVariable(
  component: { readonly name: string; readonly evse?: DeviceModelEvse },
  variable: { readonly name: string; readonly instance?: string },
  evseExists: (evse: DeviceModelEvse) => boolean = () => false,
  registry: DeviceModelRegistry = DEVICE_MODEL,
  ocppVersion?: string,
  store?: Pick<ConfigurationStore, "get"> &
    Partial<Pick<ConfigurationStore, "changeInterceptors">>,
): DeviceModelResolution {
  const resolution = resolveInRegistry(
    component,
    variable,
    evseExists,
    registry,
  );
  if (resolution.status !== "Found") return resolution;
  const { variable: def, valueKey } = resolution;
  return (def.ocpp21Only === true && ocppVersion !== OCPP_2_1) ||
    (def.optional === true && store?.get(valueKey) === undefined) ||
    store?.changeInterceptors?.isUnsupported(valueKey) === true
    ? { status: "UnknownVariable" }
    : resolution;
}

function resolveInRegistry(
  component: { readonly name: string; readonly evse?: DeviceModelEvse },
  variable: { readonly name: string; readonly instance?: string },
  evseExists: (evse: DeviceModelEvse) => boolean,
  registry: DeviceModelRegistry,
): DeviceModelResolution {
  if (!registry.hasComponent(component.name)) {
    return { status: "UnknownComponent" };
  }
  if (registry.isEvseScoped(component.name)) {
    if (component.evse === undefined || !evseExists(component.evse)) {
      return { status: "UnknownComponent" };
    }
    // An EVSE-scoped variable has no instances.
    const def = registry.find(component.name, variable.name);
    return def === undefined
      ? { status: "UnknownVariable" }
      : {
          status: "Found",
          valueKey:
            def.component === "Connector"
              ? connectorValueKey(
                  def.valueKey,
                  component.evse.id,
                  component.evse.connectorId ?? 1,
                )
              : evseValueKey(def.valueKey, component.evse.id),
          variable: def,
        };
  }
  const def = registry.find(component.name, variable.name, variable.instance);
  return def === undefined
    ? { status: "UnknownVariable" }
    : { status: "Found", valueKey: def.valueKey, variable: def };
}
