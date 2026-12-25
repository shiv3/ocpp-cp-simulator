import type { RuntimeSocketIoDeps } from "../socketServer";
import type { ModemCommand as ModemCommandInput } from "@ocpp-cp-simulator/contracts/modem";
import type { Params } from "@ocpp-cp-simulator/contracts/index";
import { runFacadeOperation } from "./facadeErrors";
import { tlsRootRpc } from "./tlsRoots";
import { faultClearRpc, faultListRpc, faultRaiseRpc } from "./faultRpcs";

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

type DeviceCall =
  | { method: "modem.get"; params: Params<"modem.get"> }
  | { method: "modem.command"; params: Params<"modem.command"> }
  | { method: "power.loss"; params: Params<"power.loss"> }
  | { method: "power.restore"; params: Params<"power.restore"> }
  | { method: "fault.raise"; params: Params<"fault.raise"> }
  | { method: "fault.clear"; params: Params<"fault.clear"> }
  | { method: "fault.list"; params: Params<"fault.list"> }
  | { method: "tls_root.list" }
  | { method: "tls_root.import"; params: Params<"tls_root.import"> }
  | { method: "tls_root.delete"; params: Params<"tls_root.delete"> };

/** One entry for the modem, power, fault and TLS root methods. */
export async function deviceRpc(deps: RuntimeSocketIoDeps, call: DeviceCall) {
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
    case "fault.raise":
      return faultRaiseRpc(deps, call.params);
    case "fault.clear":
      return faultClearRpc(deps, call.params);
    case "fault.list":
      return faultListRpc(deps, call.params);
    case "tls_root.list":
    case "tls_root.import":
    case "tls_root.delete":
      return tlsRootRpc(deps, call);
  }
}
