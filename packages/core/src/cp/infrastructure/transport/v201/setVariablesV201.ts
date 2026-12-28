import type {
  SetVariablesRequest as SetVariablesRequestV201,
  SetVariablesResponse as SetVariablesResponseV201,
} from "@open-ocpp-stack/ocpp-ts/model/v201";
import type { ConfigurationStore } from "../../../domain/charge-point/ConfigurationStore";
import type { DeviceModelContext } from "./getVariablesV201";
import { resolveDeviceModelVariable } from "./deviceModelMap";
import {
  checkRange,
  checkVariableValue,
  parseDecimal,
  REASON,
  statusInfo,
  type VariableStatusInfo,
} from "./variableStatusInfo";
import {
  configurationValueSize,
  variablesRequestLimitViolation,
} from "./variablesRequestLimits";
import { valueLength } from "../../../domain/device-model/deviceDataCtrlrKeys";
import { unknownMeasurands } from "./measurandEnum";
import {
  DEVICE_MODEL,
  effectiveMutability,
  sameMembers,
  type DeviceModelVariableDef,
} from "../../../domain/device-model/DeviceModelRegistry";

/** The configuration keys behind the MemberLists over MeasurandEnumType
 *  (`SampledDataCtrlr.TxUpdatedMeasurands`, `AlignedDataCtrlr.Measurands`,
 *  and the three TxStarted / TxEnded lists, #607). */
const MEASURAND_LIST_KEYS: ReadonlySet<string> = new Set([
  "MeterValuesSampledData",
  "MeterValuesAlignedData",
  // SampledDataCtrlr.TxStartedMeasurands / TxEndedMeasurands and
  // AlignedDataCtrlr.TxEndedMeasurands (#607).
  "TxStartedMeasurands",
  "StopTxnSampledData",
  "StopTxnAlignedData",
]);

/**
 * Why `value` is not one `def` can hold, or `undefined` when it is: a
 * MemberList member outside the version's MeasurandEnumType (B05.FR.07,
 * #714; checked first so the reason names the members), then the type,
 * limits and OptionList (B05.FR.07/08).
 */
export function variableValueRejection(
  def: DeviceModelVariableDef,
  v16Key: string,
  value: string,
  ocppVersion: string | undefined,
): VariableStatusInfo | undefined {
  if (ocppVersion !== undefined && MEASURAND_LIST_KEYS.has(v16Key)) {
    const members = value
      .split(",")
      .map((m) => m.trim())
      .filter((m) => m !== "");
    const unknown = unknownMeasurands(members, ocppVersion);
    if (unknown.length > 0) {
      return statusInfo(
        REASON.invalidValue,
        `Not a MeasurandEnumType value: ${unknown.join(", ")}`.slice(0, 512),
      );
    }
  }
  const rejected = checkVariableValue(def, value);
  if (rejected !== undefined || def.allowedLists === undefined) return rejected;
  // #697: a member set the simulator does not implement.
  const members = value
    .split(",")
    .map((m) => m.trim())
    .filter((m) => m !== "");
  return def.allowedLists.some((l) => sameMembers(l, members))
    ? undefined
    : statusInfo(
        REASON.invalidValue,
        `Supported: ${def.allowedLists.map((l) => l.join(",")).join(" | ")}`,
      );
}

/**
 * The SetVariables value checks for an operator's write of a 2.x
 * configuration key (`cp.config_keys.set`, #612), so the control plane
 * cannot store what a CSMS would be refused. `true` when `value` is
 * acceptable; a key outside the Device Model is left to the store.
 */
export function configurationWriteCheckV201(
  ocppVersion: string,
): (key: string, value: string) => boolean {
  return (key, value) => {
    const def = DEVICE_MODEL.byValueKey(key);
    return (
      def === undefined ||
      variableValueRejection(def, key, value, ocppVersion) === undefined
    );
  };
}

type SetVariableResult = SetVariablesResponseV201["setVariableResult"][number];

export function handleSetVariablesV201(
  req: SetVariablesRequestV201,
  store: ConfigurationStore,
  context: DeviceModelContext = {},
): SetVariablesResponseV201 {
  // B05.FR.11: over the advertised limits, every element is Rejected with
  // the reason (B05.FR.01: one result per element).
  const violation = variablesRequestLimitViolation(
    "SetVariables",
    req,
    req.setVariableData.length,
    store,
  );
  const maxValueSize = configurationValueSize(store);
  const results = req.setVariableData.map((data): SetVariableResult => {
    // B05.FR.02 / FR.03 / FR.12: every result repeats the component, the
    // variable and the attributeType (Actual when the request had none),
    // whatever its status.
    const echo = {
      attributeType: data.attributeType ?? "Actual",
      component: data.component,
      variable: data.variable,
    };
    const rejected = (info: VariableStatusInfo): SetVariableResult => ({
      attributeStatus: "Rejected",
      attributeStatusInfo: info,
      ...echo,
    });
    if (violation !== undefined) return rejected(violation);
    const resolved = resolveDeviceModelVariable(
      data.component,
      data.variable,
      context.evseExists,
      undefined,
      context.ocppVersion,
      store,
    );
    if (resolved.status !== "Found") {
      return { attributeStatus: resolved.status, ...echo };
    }
    const v16Key = resolved.valueKey;
    const def = resolved.variable;
    const type = data.attributeType;
    // DeviceDataCtrlr.ConfigurationValueSize (Part 2): a longer value is
    // more than the station takes, whatever the variable.
    const size = valueLength(data.attributeValue);
    if (size > maxValueSize) {
      return rejected(
        statusInfo(
          REASON.tooLargeElement,
          `${size} characters; ConfigurationValueSize is ${maxValueSize}`,
        ),
      );
    }

    if (
      (type === "Target" || type === "MinSet" || type === "MaxSet") &&
      context.targets?.supports(v16Key) === true
    ) {
      // #538: a decimal; anything else (hex, exponent, padding) is badly
      // formatted (B05.FR.07).
      const value = parseDecimal(data.attributeValue);
      if (value === undefined) {
        return rejected(statusInfo(REASON.invalidValue, "expected a decimal"));
      }
      // B05.FR.08: outside the variable's own limits.
      const outside = checkRange(def, value);
      if (outside !== undefined) return rejected(outside);
      // MinSet / MaxSet bound the Target (Part 1 §4): the Target stays in
      // [MinSet, MaxSet], and MinSet never passes MaxSet.
      const { targets } = context;
      const low =
        type === "MinSet" ? undefined : targets.getLimit(v16Key, "MinSet");
      const high =
        type === "MaxSet" ? undefined : targets.getLimit(v16Key, "MaxSet");
      if (type === "MaxSet" || type === "Target") {
        if (low !== undefined && value < low) {
          return rejected(
            statusInfo(REASON.valueOutOfRange, `below the MinSet ${low}`),
          );
        }
      }
      if (type === "MinSet" || type === "Target") {
        if (high !== undefined && value > high) {
          return rejected(
            statusInfo(REASON.valueOutOfRange, `above the MaxSet ${high}`),
          );
        }
      }
      // #914: a new limit may not leave the current Target outside the
      // range. The limit is rejected, the Target is never clamped (the CSMS
      // set the Target and must move it explicitly first).
      if (type !== "Target") {
        const target = targets.get(v16Key);
        if (target !== undefined) {
          if (type === "MinSet" && value > target) {
            return rejected(
              statusInfo(REASON.valueOutOfRange, `above the Target ${target}`),
            );
          }
          if (type === "MaxSet" && value < target) {
            return rejected(
              statusInfo(REASON.valueOutOfRange, `below the Target ${target}`),
            );
          }
        }
      }
      if (type === "Target") targets.set(v16Key, value);
      else targets.setLimit(v16Key, type, value);
      return { attributeStatus: "Accepted", ...echo }; // B05.FR.03
    }
    if (type !== undefined && type !== "Actual") {
      return { attributeStatus: "NotSupportedAttributeType", ...echo };
    }

    // B05.FR.07, FR.08 first: a badly formatted or out-of-range value is
    // reported as such even for a ReadOnly variable (FR.09 applies only when
    // FR.04-FR.08 do not).
    const badValue = variableValueRejection(
      def,
      v16Key,
      data.attributeValue,
      context.ocppVersion,
    );
    if (badValue !== undefined) return rejected(badValue);
    const entry = store.get(v16Key);
    if (
      def.mutability === "ReadOnly" ||
      (entry !== undefined &&
        effectiveMutability(def, entry.key) === "ReadOnly")
    ) {
      return rejected(statusInfo(REASON.readOnly)); // B05.FR.09
    }

    // B10.FR.02: every slot of a NetworkConfigurationPriority must hold a
    // valid profile; the recommended reason is InvalidNetworkConf.
    if (v16Key === "NetworkConfigurationPriority") {
      const problem = context.networkPriorityProblem?.(data.attributeValue);
      if (problem !== undefined) {
        return rejected(statusInfo("InvalidNetworkConf", problem));
      }
    }

    const change = store.applyChange(v16Key, data.attributeValue);
    switch (change) {
      case "Accepted":
      case "RebootRequired":
        return { attributeStatus: change, ...echo };
      case "NotSupported":
        return rejected(
          statusInfo(
            REASON.missingDevModelInfo,
            "the station holds no value for this variable",
          ),
        );
      case "Rejected":
        // The store refused what the registry checks passed (for example a
        // member of a MemberList it does not know).
        return rejected(statusInfo(REASON.invalidValue));
    }
  });

  const first = results[0];
  if (first === undefined) {
    throw new Error("SetVariablesRequestV201 must contain setVariableData");
  }

  return {
    setVariableResult: results as [SetVariableResult, ...SetVariableResult[]],
  };
}
