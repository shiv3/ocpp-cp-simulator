import {
  STATION_OPTION_PATHS,
  stationOptionFromText,
} from "@ocpp-cp-simulator/contracts/stationOptions";
import type { StationOptionNodeData } from "../types/stationOptionNodeData";
import type { NodeRunContext } from "./context";

/**
 * Schema 1.18: set or take back one station option for this run. The runtime
 * owns what the run wrote and puts it back when the run ends.
 */
export function executeStationOption(
  ctx: NodeRunContext,
  data: StationOptionNodeData,
): void {
  const action = data.action ?? "set";
  if (!ctx.callbacks.onStationOption) {
    throw new Error("stationOption: this station takes no station options");
  }
  if (!STATION_OPTION_PATHS.includes(data.option)) {
    throw new Error(`stationOption: unknown option "${String(data.option)}"`);
  }
  if (action === "set") {
    if (data.value === undefined) {
      throw new Error(`stationOption: ${data.option} needs a value`);
    }
    // Refuse a bad value before anything is written.
    stationOptionFromText(data.option, data.value);
  }
  ctx.callbacks.onStationOption({ ...data, action });
  ctx.callbacks.log?.(
    action === "set"
      ? `Station option ${data.option} = ${data.value}`
      : `Station option ${data.option} taken back`,
    "info",
  );
}
