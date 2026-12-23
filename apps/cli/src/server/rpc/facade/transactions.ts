import { type RpcCall } from "@ocpp-cp-simulator/contracts/index";
import { runFacadeOperation } from "../facadeErrors";
import type { RegistryChargePointService } from "../../RegistryChargePointService";
import { handled, type FacadeDispatchResult } from "./shared";

/** Facade RPCs: transactions and authorization. Moved verbatim from facadeCpCommands.ts. */
type TransactionCall = Extract<
  RpcCall,
  {
    method:
      | "start_transaction"
      | "stop_transaction"
      | "transaction_event"
      | "authorize";
  }
>;

export async function dispatchTransactionCommand(
  chargePointService: RegistryChargePointService,
  call: TransactionCall,
  id: string,
): Promise<FacadeDispatchResult> {
  switch (call.method) {
    case "start_transaction": {
      const { params } = call;
      // The outcome is the result, as on JSON Lines (#813): a refused start
      // answers `{ started: false, denialStatus }`, not a bare success.
      const outcome = await runFacadeOperation(() => {
        const connectorId = params.connector;
        return chargePointService.startTransaction(
          id,
          connectorId,
          // Optional on the control plane since #299 but not in OCPP's
          // StartTransaction.req, so a missing one is drawn from the pool here.
          chargePointService.resolveIdTag(id, params.tagId, connectorId),
          {
            triggerReason: params.triggerReason,
            chargingState: params.chargingState,
            idTokenType: params.idTokenType,
          },
        );
      });
      return handled(outcome);
    }
    case "stop_transaction": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.stopTransaction(id, params.connector, {
          reason: params.reason,
          triggerReason: params.triggerReason,
        }),
      );
      return handled(undefined);
    }
    case "transaction_event": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.sendTransactionUpdate(id, params.connector, {
          triggerReason: params.triggerReason,
          chargingState: params.chargingState,
          meterValues: params.meterValues,
          context: params.context,
        }),
      );
      return handled(undefined);
    }
    case "authorize": {
      const { params } = call;
      // `tagId` is optional on the control plane (#299) but not in OCPP's
      // Authorize.req, so a missing one is drawn from the pool here.
      await runFacadeOperation(() =>
        chargePointService.authorize(
          id,
          chargePointService.resolveIdTag(id, params.tagId),
          params.idTokenType,
        ),
      );
      return handled(undefined);
    }
    default:
      return { handled: false };
  }
}
