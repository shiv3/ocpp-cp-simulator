import { type RpcCall } from "@ocpp-cp-simulator/contracts/index";
import { runFacadeOperation } from "../facadeErrors";
import type { RegistryChargePointService } from "../../RegistryChargePointService";
import { handled, type FacadeDispatchResult } from "./shared";

/** Facade RPCs: raw frames, waits, response overrides, auth cache and status notifications. Moved verbatim from facadeCpCommands.ts. */
type NetworkCall = Extract<
  RpcCall,
  {
    method:
      | "data_transfer"
      | "send_ocpp_call"
      | "send_ocpp_send"
      | "wait_for"
      | "wait_quiet"
      | "send_raw_frame"
      | "set_response_override"
      | "clear_response_overrides"
      | "send_call_result_error"
      | "get_15118_ev_certificate"
      | "get_auth_cache"
      | "seed_auth_cache"
      | "clear_auth_cache"
      | "diagnostics_status_notification"
      | "firmware_status_notification"
      | "log_status_notification"
      | "security_event_notification"
      | "sign_certificate";
  }
>;

export async function dispatchNetworkCommand(
  chargePointService: RegistryChargePointService,
  call: NetworkCall,
  id: string,
): Promise<FacadeDispatchResult> {
  switch (call.method) {
    case "data_transfer": {
      const { params } = call;
      // #348: the answer is the point of the message, so it is the result.
      return handled(
        await runFacadeOperation(() =>
          chargePointService.sendDataTransfer(
            id,
            params.vendorId,
            params.messageId,
            params.data,
          ),
        ),
      );
    }
    case "send_ocpp_call": {
      const { params } = call;
      // #389: a CALLERROR is an answer too, so it comes back as the result.
      return handled(
        await runFacadeOperation(() =>
          chargePointService.sendOcppCall(id, params),
        ),
      );
    }
    case "send_ocpp_send": {
      const { params } = call;
      // #1096: a SEND is never answered; the result is the frame written.
      return handled(
        await runFacadeOperation(() =>
          chargePointService.sendOcppSend(id, params),
        ),
      );
    }
    case "wait_for": {
      const { params } = call;
      return handled(
        await runFacadeOperation(() => chargePointService.waitFor(id, params)),
      );
    }
    case "wait_quiet": {
      const { params } = call;
      return handled(
        await runFacadeOperation(() =>
          chargePointService.waitQuiet(id, params),
        ),
      );
    }
    case "send_raw_frame": {
      const { params } = call;
      // #393: no reply is a result too (reply null), as is a close.
      return handled(
        await runFacadeOperation(() =>
          chargePointService.sendRawFrame(id, params),
        ),
      );
    }
    case "set_response_override": {
      const { params } = call;
      // #1090: the mode's own fields are checked when it is armed
      // (invalid_params).
      return handled(
        await runFacadeOperation(() =>
          chargePointService.setResponseOverride(id, params),
        ),
      );
    }
    case "clear_response_overrides": {
      const { params } = call;
      const cleared = await runFacadeOperation(() =>
        chargePointService.clearResponseOverrides(id, params.action),
      );
      return handled({ cleared });
    }
    case "send_call_result_error": {
      const { params } = call;
      return handled(
        await runFacadeOperation(() =>
          chargePointService.sendCallResultError(id, params),
        ),
      );
    }
    case "get_15118_ev_certificate": {
      const { params } = call;
      // #537: the CSMS's answers (a CALLERROR included) are the result.
      return handled(
        await runFacadeOperation(() =>
          chargePointService.get15118EVCertificate(id, params),
        ),
      );
    }
    // #452: the Authorization Cache test seam.
    case "get_auth_cache":
      return handled(
        await runFacadeOperation(() =>
          chargePointService.getAuthorizationCache(id),
        ),
      );
    case "seed_auth_cache": {
      const { params } = call;
      const seeded = await runFacadeOperation(() =>
        chargePointService.seedAuthorizationCache(id, params.entries),
      );
      return handled({ seeded });
    }
    case "clear_auth_cache": {
      const cleared = await runFacadeOperation(() =>
        chargePointService.clearAuthorizationCache(id),
      );
      return handled({ cleared });
    }
    case "diagnostics_status_notification": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.sendDiagnosticsStatusNotification(id, params.status),
      );
      return handled(undefined);
    }
    case "firmware_status_notification": {
      const { params } = call;
      const { status, requestId } = params;
      await runFacadeOperation(() =>
        requestId === undefined
          ? chargePointService.sendFirmwareStatusNotification(id, status)
          : chargePointService.sendFirmwareStatusNotification(
              id,
              status,
              requestId,
            ),
      );
      return handled(undefined);
    }
    case "log_status_notification": {
      const { params } = call;
      // #345: the schema already holds `status` to the 2.0.1 vocabulary.
      await runFacadeOperation(() =>
        chargePointService.sendLogStatusNotification(
          id,
          params.status,
          params.requestId,
        ),
      );
      return handled(undefined);
    }
    case "security_event_notification": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.sendSecurityEventNotification(
          id,
          params.type,
          params.techInfo,
        ),
      );
      return handled(undefined);
    }
    case "sign_certificate": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.sendSignCertificate(id, params.csr),
      );
      return handled(undefined);
    }
    default:
      return { handled: false };
  }
}
