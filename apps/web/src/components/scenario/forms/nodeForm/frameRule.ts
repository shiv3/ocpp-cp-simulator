import type {
  FrameRuleNodeData,
  ScenarioNodeData,
} from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import type { NodeFormData } from "../types";
import {
  baseFromForm,
  baseToForm,
  compactDefined,
  optionalString,
} from "./coerce";

/** The `frameRule` node (1.18). No dedicated fields in the editor yet: the
 *  conversions keep every field the file format defines, the rules as written. */
function fields(source: Partial<FrameRuleNodeData> | NodeFormData) {
  const action =
    source.action === "release" || source.action === "disarm"
      ? source.action
      : "arm";
  return {
    action,
    ruleId: optionalString(source.ruleId),
    rules: Array.isArray(source.rules) ? source.rules : undefined,
  } as const;
}

export function frameRuleNodeDataToForm(
  nodeData: ScenarioNodeData,
): NodeFormData {
  return compactDefined({
    ...baseToForm(nodeData),
    ...fields(nodeData as Partial<FrameRuleNodeData>),
  });
}

export function frameRuleFormToNodeData(
  formData: NodeFormData,
): FrameRuleNodeData {
  return compactDefined({
    ...baseFromForm(formData),
    ...fields(formData),
  }) as FrameRuleNodeData;
}
