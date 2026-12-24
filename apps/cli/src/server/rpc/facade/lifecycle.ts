import { type RpcCall } from "@ocpp-cp-simulator/contracts/index";
import {
  requireChargePointSnapshot,
  runFacadeOperation,
} from "../facadeErrors";
import { snapshotToWireStatus } from "../wireSnapshot";
import type { RegistryChargePointService } from "../../RegistryChargePointService";
import { handled, type FacadeDispatchResult } from "./shared";

/** Facade RPCs: connection lifecycle and heartbeat. Moved verbatim from facadeCpCommands.ts. */
type LifecycleCall = Extract<
  RpcCall,
  {
    method:
      | "connect"
      | "disconnect"
      | "reset"
      | "status"
      | "heartbeat"
      | "start_heartbeat"
      | "stop_heartbeat";
  }
>;

export async function dispatchLifecycleCommand(
  chargePointService: RegistryChargePointService,
  call: LifecycleCall,
  id: string,
): Promise<FacadeDispatchResult> {
  switch (call.method) {
    case "connect": {
      await runFacadeOperation(() => chargePointService.connect(id));
      return handled(undefined);
    }
    case "disconnect": {
      const { stopTransactions, reason } = call.params;
      await runFacadeOperation(() =>
        stopTransactions === true
          ? chargePointService.stopTransactionsThenClose(
              id,
              "disconnect",
              reason,
            )
          : chargePointService.disconnect(id),
      );
      return handled(undefined);
    }
    case "reset": {
      // Declared in METHODS but never routed: it fell through to JSON Lines,
      // which has no `reset` command, and answered `internal`.
      await runFacadeOperation(() => chargePointService.reset(id));
      return handled(undefined);
    }
    case "status": {
      const snapshot = await requireChargePointSnapshot(chargePointService, id);
      return handled(snapshotToWireStatus(snapshot));
    }
    case "heartbeat": {
      await runFacadeOperation(() => chargePointService.sendHeartbeat(id));
      return handled(undefined);
    }
    case "start_heartbeat": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.startHeartbeat(id, params.interval),
      );
      return handled(undefined);
    }
    case "stop_heartbeat": {
      await runFacadeOperation(() => chargePointService.stopHeartbeat(id));
      return handled(undefined);
    }
    default:
      return { handled: false };
  }
}
