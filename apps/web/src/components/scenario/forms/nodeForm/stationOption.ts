import {
  STATION_OPTION_PATHS,
  type StationOptionPath,
} from "@ocpp-cp-simulator/contracts/stationOptions";
import type {
  ScenarioNodeData,
  StationOptionNodeData,
} from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import type { NodeFormData } from "../types";
import {
  baseFromForm,
  baseToForm,
  compactDefined,
  optionalString,
} from "./coerce";

/** The values each option offers; an option not listed takes free text. */
export const STATION_OPTION_CHOICES: Record<string, readonly string[]> = {
  "boot.onReconnect": ["always", "spec", "never"],
  "meter.decimalSeparator": [",", "."],
  "meter.emptyMeterValues": ["true", "false"],
  "status.ocpp2Cadence": ["newValueOnly", "everyChange"],
};

/** The `stationOption` node (1.18): the option, `set` or `unset`, and the
 *  value as text. */
function fields(source: Partial<StationOptionNodeData> | NodeFormData) {
  const option = STATION_OPTION_PATHS.includes(
    source.option as StationOptionPath,
  )
    ? (source.option as StationOptionPath)
    : STATION_OPTION_PATHS[0];
  const action = source.action === "unset" ? "unset" : "set";
  const value = optionalString(source.value);
  return {
    action,
    option,
    value:
      action === "unset"
        ? undefined
        : (value ?? STATION_OPTION_CHOICES[option]?.[0] ?? ""),
  } as const;
}

export function stationOptionNodeDataToForm(
  nodeData: ScenarioNodeData,
): NodeFormData {
  return compactDefined({
    ...baseToForm(nodeData),
    ...fields(nodeData as Partial<StationOptionNodeData>),
  });
}

export function stationOptionFormToNodeData(
  formData: NodeFormData,
): StationOptionNodeData {
  return compactDefined({
    ...baseFromForm(formData),
    ...fields(formData),
  }) as StationOptionNodeData;
}
