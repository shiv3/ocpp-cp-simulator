/**
 * The vehicle behavior presets (#835) for the surfaces that may not import the
 * vehicle package directly (the web console reaches it through core).
 */
export {
  isVehicleBehaviorPresetId,
  VEHICLE_BEHAVIOR_PRESETS,
  type VehicleBehaviorPresetId,
} from "@ocpp-cp-simulator/vehicle/presets";
export type { VehicleBehaviorConfig } from "@ocpp-cp-simulator/vehicle/config";
