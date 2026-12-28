import type { RpcErrorCode } from "@open-ocpp-stack/ocpp-ts/wire";

/**
 * Thrown by a 1.6J CALL handler to answer with a CALLERROR (OCPP-J 1.6
 * §4.2.3) instead of a CALLRESULT, for a request the station does not
 * support at all (`NotSupported`). `OCPPMessageHandler.handleCall` turns it
 * into the CALLERROR; any other exception stays an `InternalError`.
 */
export class HandlerCallError extends Error {
  constructor(
    readonly errorCode: RpcErrorCode<"1.6">,
    readonly description: string,
  ) {
    super(description);
    this.name = "HandlerCallError";
  }
}
