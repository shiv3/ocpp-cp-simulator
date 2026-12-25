import {
  isVehicleBehaviorPresetId,
  type VehicleBehaviorConfig,
  type VehicleBehaviorPresetId,
} from "@ocpp-cp-simulator/core/cp/domain/connector/vehicleBehaviorPresets";
import { type MessageKey } from "../../../i18n";

/** The select value of a behavior set elsewhere that is not a bare preset. */
export const CUSTOM_BEHAVIOR = "__custom__";

/** The presets the Config dialog offers (#835), with their labels. */
export const BEHAVIOR_OPTIONS: ReadonlyArray<
  readonly [VehicleBehaviorPresetId, MessageKey]
> = [
  ["immediate", "cpPanels.config.behaviorImmediate"],
  ["target-soc", "cpPanels.config.behaviorTargetSoc"],
  ["delayed-15min", "cpPanels.config.behaviorDelayed15min"],
  ["overnight", "cpPanels.config.behaviorOvernight"],
  ["ev-pause-resume", "cpPanels.config.behaviorEvPauseResume"],
  ["demand-dip", "cpPanels.config.behaviorDemandDip"],
];

/** What the behavior select shows for the connector's current behavior: a
 *  bare preset the dialog offers by its id, none as "", anything else as
 *  Custom. A preset that needs an intent from outside (`departure-planned`
 *  needs a departure) is not offered, so it reads as Custom. */
export function behaviorValue(
  behavior: VehicleBehaviorConfig | undefined,
): VehicleBehaviorPresetId | "" | typeof CUSTOM_BEHAVIOR {
  if (!behavior) return "";
  const bare =
    behavior.policy === undefined &&
    behavior.intent === undefined &&
    behavior.stopWhenDone === undefined;
  return bare &&
    isVehicleBehaviorPresetId(behavior.preset) &&
    BEHAVIOR_OPTIONS.some(([id]) => id === behavior.preset)
    ? behavior.preset
    : CUSTOM_BEHAVIOR;
}
