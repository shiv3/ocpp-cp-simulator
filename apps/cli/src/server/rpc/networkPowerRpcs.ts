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

type ModemPowerCall =
  | { method: "modem.get"; params: Params<"modem.get"> }
  | { method: "modem.command"; params: Params<"modem.command"> }
  | { method: "power.loss"; params: Params<"power.loss"> }
  | { method: "power.restore"; params: Params<"power.restore"> };

/** One entry for the four per-CP modem and power methods. */
export async function modemPowerRpc(
  deps: RuntimeSocketIoDeps,
  call: ModemPowerCall,
) {
  switch (call.method) {
    case "modem.get":
      return runFacadeOperation(() =>
        deps.chargePointService.getModem(call.params.cpId),
      );
    case "modem.command":
      return modemCommandRpc(deps, call.params);
    case "power.loss":
      return powerLossRpc(deps, call.params);
    case "power.restore":
      return powerRestoreRpc(deps, call.params);
  }
}
