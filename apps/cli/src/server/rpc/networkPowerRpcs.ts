import type { RuntimeSocketIoDeps } from "../socketServer";
import type { ModemCommand as ModemCommandInput } from "@ocpp-cp-simulator/contracts/modem";
import type { Params } from "@ocpp-cp-simulator/contracts/index";
import { runFacadeOperation } from "./facadeErrors";

// The per-CP modem and power methods: `cpId` rides in `params`, the rest is
// the command or the options.

export async function modemCommandRpc(
  deps: RuntimeSocketIoDeps,
  params: Params<"modem.command">,
) {
  const { cpId, ...command } = params;
  return runFacadeOperation(() =>
    deps.chargePointService.modemCommand(cpId, command as ModemCommandInput),
  );
}

export async function powerLossRpc(
  deps: RuntimeSocketIoDeps,
  params: Params<"power.loss">,
) {
  const { cpId, ...options } = params;
  return runFacadeOperation(() =>
    deps.chargePointService.powerLoss(cpId, options),
  );
}

export async function powerRestoreRpc(
  deps: RuntimeSocketIoDeps,
  params: Params<"power.restore">,
) {
  const { cpId, ...options } = params;
  return runFacadeOperation(() =>
    deps.chargePointService.powerRestore(cpId, options),
  );
}
