import { type RpcCall } from "@ocpp-cp-simulator/contracts/index";
import type { HistoryOptions } from "@ocpp-cp-simulator/core/cp/domain/services/StateSnapshot";
import { runFacadeOperation } from "../facadeErrors";
import type { RegistryChargePointService } from "../../RegistryChargePointService";
import { handled, type FacadeDispatchResult } from "./shared";

/** Facade RPCs: charging profiles and state history. Moved verbatim from facadeCpCommands.ts. */
type ConfigCall = Extract<
  RpcCall,
  {
    method: "get_charging_profiles" | "get_state_history";
  }
>;

export async function dispatchConfigCommand(
  chargePointService: RegistryChargePointService,
  call: ConfigCall,
  id: string,
): Promise<FacadeDispatchResult> {
  switch (call.method) {
    case "get_charging_profiles": {
      const { params } = call;
      return handled(
        await runFacadeOperation(() =>
          chargePointService.getChargingProfiles(id, params.connector),
        ),
      );
    }
    case "get_state_history": {
      const { params } = call;
      return handled(
        await runFacadeOperation(() =>
          chargePointService.getStateHistory(
            id,
            parseHistoryOptions(params.options),
          ),
        ),
      );
    }
    default:
      return { handled: false };
  }
}

function parseHistoryOptions(raw: unknown): HistoryOptions | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const src = raw as Record<string, unknown>;
  const out: HistoryOptions = {};
  if (typeof src.entity === "string") {
    out.entity = src.entity as HistoryOptions["entity"];
  }
  if (typeof src.entityId === "number") {
    out.entityId = src.entityId;
  }
  if (typeof src.transitionType === "string") {
    out.transitionType = src.transitionType as HistoryOptions["transitionType"];
  }
  if (typeof src.limit === "number") {
    out.limit = src.limit;
  }
  if (typeof src.fromTimestamp === "string") {
    out.fromTimestamp = new Date(src.fromTimestamp);
  } else if (src.fromTimestamp instanceof Date) {
    out.fromTimestamp = src.fromTimestamp;
  }
  if (typeof src.toTimestamp === "string") {
    out.toTimestamp = new Date(src.toTimestamp);
  } else if (src.toTimestamp instanceof Date) {
    out.toTimestamp = src.toTimestamp;
  }
  return out;
}
