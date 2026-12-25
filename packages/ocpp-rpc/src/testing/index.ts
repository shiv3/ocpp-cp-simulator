// The test-support entry point of @ocpp-cp-simulator/ocpp-rpc (#1086):
// socket-free fixtures for OCPP-J tests. An in-memory duplex link, a manual
// clock and a scriptable mock CSMS built on `RpcEndpoint`. Like the rest of
// the package it has no simulator domain and no platform timers, and it runs
// in Bun and the browser. Import it from tests only:
// `@ocpp-cp-simulator/ocpp-rpc/testing/index`.

export { ManualClock } from "./manualClock";
export {
  ABNORMAL_CLOSURE,
  MemoryLink,
  MemoryLinkClosedError,
  MemoryLinkEnd,
  createLinkedEndpoint,
  createMemoryLink,
  type MemoryLinkOptions,
  type MemoryLinkSide,
  type RpcLink,
  type RpcLinkCloseEvent,
} from "./memoryLink";
export {
  MockCsms,
  createMockCsms,
  type MockCsmsAnswer,
  type MockCsmsFrame,
  type MockCsmsMessage,
  type MockCsmsOptions,
  type MockCsmsVersion,
} from "./mockCsms";
export {
  LinkWebSocket,
  memoryWebSocketConstructor,
  type LinkWebSocketAccept,
  type LinkWebSocketConstructor,
  type LinkWebSocketRequest,
} from "./linkWebSocket";
