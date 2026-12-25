import type {
  ExternalLimitNodeData,
  ScenarioNodeData,
} from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import type { NodeFormData } from "../types";
import {
  baseFromForm,
  baseToForm,
  compactDefined,
  optionalBoolean,
  optionalNumber,
  optionalString,
} from "./coerce";

/** #931: the `externalLimit` node. No dedicated fields in the editor yet:
 *  the conversions keep every field the file format defines. */
function fields(source: Partial<ExternalLimitNodeData> | NodeFormData) {
  const side = source.side === "vehicle" || source.side === "grid";
  const kind =
    source.limitSource === "EMS" ||
    source.limitSource === "SO" ||
    source.limitSource === "Other";
  return {
    action: source.action === "clear" ? "clear" : "set",
    connectorId: optionalNumber(source.connectorId),
    source: optionalString(source.source),
    maxPowerW: optionalNumber(source.maxPowerW),
    maxCurrentA: optionalNumber(source.maxCurrentA),
    side: side ? (source.side as ExternalLimitNodeData["side"]) : undefined,
    ttlMs: optionalNumber(source.ttlMs),
    limitSource: kind
      ? (source.limitSource as ExternalLimitNodeData["limitSource"])
      : undefined,
    gridCritical: optionalBoolean(source.gridCritical),
  } as const;
}

export function externalLimitNodeDataToForm(
  nodeData: ScenarioNodeData,
): NodeFormData {
  return compactDefined({
    ...baseToForm(nodeData),
    ...fields(nodeData as Partial<ExternalLimitNodeData>),
  });
}

export function externalLimitFormToNodeData(
  formData: NodeFormData,
): ExternalLimitNodeData {
  return compactDefined({
    ...baseFromForm(formData),
    ...fields(formData),
  }) as ExternalLimitNodeData;
}
