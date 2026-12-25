import type { RuntimeSocketIoDeps } from "../socketServer";
import type { Params } from "@ocpp-cp-simulator/contracts/index";
import {
  clearFaultCommand,
  listFaultsCommand,
  raiseFaultCommand,
  type FaultCommandResult,
} from "@ocpp-cp-simulator/core/cp/domain/faults/faultCommands";
import type { ChargePoint } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";

// #1154: the per-CP fault methods. `cpId` rides in `params`; the answer is
// `{ ok: true, ... }` or `{ ok: false, error }`.

function withChargePoint<T>(
  deps: RuntimeSocketIoDeps,
  cpId: string,
  run: (chargePoint: ChargePoint) => FaultCommandResult<T>,
): FaultCommandResult<T> {
  const service = deps.registry.get(cpId);
  if (!service) return { ok: false, error: "cp_not_found" };
  return run(service.chargePoint);
}

export async function faultRaiseRpc(
  deps: RuntimeSocketIoDeps,
  params: Params<"fault.raise">,
) {
  const { cpId, ...request } = params;
  return withChargePoint(deps, cpId, (cp) => raiseFaultCommand(cp, request));
}

export async function faultClearRpc(
  deps: RuntimeSocketIoDeps,
  params: Params<"fault.clear">,
) {
  const { cpId, ...request } = params;
  return withChargePoint(deps, cpId, (cp) => clearFaultCommand(cp, request));
}

export async function faultListRpc(
  deps: RuntimeSocketIoDeps,
  params: Params<"fault.list">,
) {
  return withChargePoint(deps, params.cpId, (cp) => listFaultsCommand(cp));
}
