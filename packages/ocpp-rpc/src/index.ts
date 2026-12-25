// The public entry point of @ocpp-cp-simulator/ocpp-rpc (#978): the OCPP-J
// frame codec and a role-agnostic RPC endpoint, with no simulator domain.
// Runs in Bun and the browser; the only workspace dependency is
// @ocpp-cp-simulator/ocpp, for the schema validator.

export {
  OCPPMessageType,
  decodeFrame,
  decodeParsedFrame,
  encodeCall,
  encodeCallError,
  encodeCallResult,
  encodeCallResultError,
  encodeSend,
  type DecodeFrameOptions,
  type RpcCallErrorFrame,
  type RpcCallFrame,
  type RpcCallResultErrorFrame,
  type RpcCallResultFrame,
  type RpcDecodeError,
  type RpcDecodeErrorReason,
  type RpcFrame,
  type RpcSendFrame,
} from "./frames";
export { UNREADABLE_MESSAGE_ID, malformedFrameReply } from "./malformedFrames";
export { CallWaiters } from "./CallWaiters";
export { platformClock, type RpcClock } from "./platformClock";
export {
  OCPP16_RPC_DIALECT,
  OCPP21_RPC_DIALECT,
  OCPP2X_RPC_DIALECT,
  type RpcDialect,
} from "./dialects";
export { violationKind, type ViolationKind } from "./violationKind";
export {
  ocppSchemaValidator,
  type OcppSchemaVersion,
  type RpcValidationTarget,
  type RpcValidator,
  type RpcViolation,
} from "./validation";
export {
  RpcCallError,
  RpcClosedError,
  RpcEndpoint,
  RpcHandlerError,
  RpcInvalidResponseError,
  RpcTimeoutError,
  RpcUnsupportedMessageTypeError,
  type RpcEndpointOptions,
  type RpcHandler,
  type RpcProtocolProblem,
  type RpcSendHandler,
} from "./RpcEndpoint";
export {
  TypedRpcClient,
  chargingStationClientV16,
  chargingStationClientV201,
  chargingStationClientV21,
  csmsClientV16,
  csmsClientV201,
  csmsClientV21,
  type ChargingStationClientV16,
  type ChargingStationClientV201,
  type ChargingStationClientV21,
  type CsmsClientV16,
  type CsmsClientV201,
  type CsmsClientV21,
  type RpcCallShape,
  type RpcHandlerContext,
  type RpcRequestOf,
  type RpcResponseOf,
  type RpcRole,
  type RpcSendShape,
  type TypedRpcHandler,
  type TypedRpcSendHandler,
} from "./typed";
