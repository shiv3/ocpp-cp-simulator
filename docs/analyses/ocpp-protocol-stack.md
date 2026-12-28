---
title: Reusable OCPP protocol stack
type: analysis
summary: Design for #978 — where the OCPP-J/SOAP protocol code lives today and what ties it to the simulator, the target modules (model, rpc, transports, toolkit), the seams to cut, what the new domain-free packages/ocpp-rpc proves and does not, decisions on the RFC's open questions, and the phase → issue plan.
sources:
  - "issue #978"
  - "issue #1126"
  - packages/core/src/cp/infrastructure/transport/wsUrlWithBasic.ts
  - packages/core/src/cp/infrastructure/charge-point/createHeadlessServices.ts
  - packages/ocpp-rpc/src/index.ts
  - packages/ocpp-rpc/src/RpcEndpoint.ts
  - packages/ocpp-rpc/src/frames.ts
  - packages/ocpp-rpc/src/dialects.ts
  - packages/ocpp-rpc/src/malformedFrames.ts
  - packages/ocpp-rpc/src/__tests__/RpcEndpoint.test.ts
  - packages/ocpp-rpc/src/__tests__/webSocket.bun.test.ts
  - packages/ocpp-rpc/src/testing/index.ts
  - "issue #1086"
  - scripts/check-package-boundaries.ts
  - scripts/check-direct-time.ts
  - packages/core/src/cp/infrastructure/transport/
  - packages/core/src/cp/infrastructure/transport/ws/wsNetworkSim.ts
  - "OCPP-J 1.6 specification §4.1.3, §4.2.3 and errata sheet §3.3"
  - "OCPP 2.0.1 Edition 4 and OCPP 2.1 Edition 2 Part 4 §4.1.3, §4.1.4, §4.2.3, §4.2.4, §4.3, §4.4, errata 2026-09"
  - packages/trace/src/logEntryToTrace.ts
  - packages/core/src/cp/infrastructure/transport/codec/ocppWire.ts
  - packages/core/src/cp/infrastructure/transport/soap/sdkSoapCodec.ts
  - packages/core/src/cp/infrastructure/transport/soap/soapEnvelope.ts
  - "open-ocpp-stack/ocpp-ts#34"
related:
  - ../concepts/ocpp-versions-and-transports.md
  - ../sources/vendored-ocpp-schemas.md
  - ../overview.md
  - ../concepts/network-simulation.md
  - ../concepts/trace-format.md
  - ../concepts/charger-engine.md
updated: 2026-12-28
---

# Reusable OCPP protocol stack

RFC [#978](https://github.com/shiv3/ocpp-cp-simulator/issues/978) asks to make
the simulator's OCPP stack reusable by other TypeScript applications (a gateway,
a TCK, a CSMS) without importing the simulator domain, incrementally, with the
simulator as the primary consumer. This page is the design that RFC asks for
first: the current state, the target modules, the seams to cut, the first
extracted package (`packages/ocpp-rpc`) and the follow-up issues. The versions
and transports themselves are described in
[OCPP versions and transports](../concepts/ocpp-versions-and-transports.md);
the model package's schemas in
[vendored OCPP schemas](../sources/vendored-ocpp-schemas.md); the workspace
rules in [Overview → package boundaries](../overview.md#source-layout-and-package-boundaries).

## Current state

All paths below are under `packages/core/src/cp/` unless stated otherwise.

| Concern                  | Where it lives                                                                                                                                                                                                                                                                                         | Simulator coupling                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model                    | `packages/ocpp` (generated types, validators, vendored OCA schemas)                                                                                                                                                                                                                                    | None, but not publishable: private at `0.0.0`, exports `"./*": "./src/*.ts"`, extensionless relative imports, JSON imported without import attributes, `ajv` / `ajv-draft-04` declared only in the root manifest                                                                                                                                                                                                                                                                                  |
| OCPP-J frame codec       | `packages/ocpp-rpc` now; still re-implemented in `infrastructure/transport/ws/wsNetworkSim.ts` (`dispatchIncomingFrame`), `transport/network-sim/FrameContext.ts`, `RawFrameSender.ts` (`messageIdOf`) and the mock CSMS helpers                                                                       | The k6 export no longer carries a copy: since #1126 it runs core's own codec (`packages/k6-host`)                                                                                                                                                                                                                                                                                                                                                                                                 |
| Correlation and timeouts | `CallWaiters` (core's own since lot 9a, on the `SimClock`) covers only DataTransfer and expert calls (`ExpertCalls.ts`, `RawFrameSender.ts`); the real correlation is `transport/v16/serialCallQueueV16.ts` + `RequestHistory` (`v16/outboundRequestsV16.ts`) and `transport/v201/callPipelineV201.ts` | Both `SerialCallQueueV16` and `CallPipelineV201` hold a `ChargePoint`                                                                                                                                                                                                                                                                                                                                                                                                                             |
| WebSocket transport      | `infrastructure/transport/OCPPWebSocket.ts` and `ws/` (opener, close handling, ping, `reconnectScheduler.ts`), `profile/subprotocols.ts`                                                                                                                                                               | `OCPPWebSocket` builds a `NetworkSimController` in its constructor; `domain/transport/ChargePointSocket.ts` mixes transport and fault control; `ws/reconnectScheduler.ts` arms raw `setTimeout` / `Date.now()`; the negotiated subprotocol (`ws/socketWrappers.ts`) is compared with the offered list after open ([#1061](https://github.com/shiv3/ocpp-cp-simulator/issues/1061), [WebSocket subprotocol check](../concepts/ocpp-versions-and-transports.md#subprotocol-the-csms-selected-1061)) |
| Fault vocabulary         | `CloseCause` and the `GenerationToken` interface in `domain/transport/networkSim.ts`, `Settlement` in `transport/network-sim/NetworkSimPipeline.ts`, `GenerationTokenImpl` in `ws/closeClassification.ts`                                                                                              | The WebSocket close path (`ws/closeHandler.ts`, `ws/connectionOpener.ts`) imports them through the `network-sim` barrel                                                                                                                                                                                                                                                                                                                                                                           |
| SOAP                     | `infrastructure/transport/soap/` (`soapEnvelope.ts`, `dialect.ts`, `OCPPSoapHandler.ts`, `OCPPSoapServer.ts`, `soapRequestQueue.ts`, `v16RegistryDispatch.ts`)                                                                                                                                         | Envelope and dialect code depend only on `@open-ocpp-stack/ocpp-ts-soap` (see [The SDK SOAP codec](#the-sdk-soap-codec)) and `OcppVersion`, but that type lives in core's `domain/types/OcppVersion.ts`; the handler, server, queue and registry dispatch hold `ChargePoint`                                                                                                                                                                                                                      |
| Inbound dispatch         | `OCPPMessageHandler.ts`, `OCPPMessageHandlerV201.ts`, `inbound/InboundCallGate.ts`, `handlers/`                                                                                                                                                                                                        | Handlers receive the `ChargePoint`                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Observation              | `packages/trace/src/logEntryToTrace.ts` parses the `Sent: `, `Received: ` and `Inbound validation: ` log lines; `packages/trace/src/TraceCorrelator.ts` correlates the resulting records itself                                                                                                        | The protocol layer has to keep writing those exact log lines until a frame observer replaces them                                                                                                                                                                                                                                                                                                                                                                                                 |

Two constraints hold across every step:

- **Determinism.** Outgoing message ids come from the charge point's seeded
  `rng("message-id")` stream (`OCPPMessageHandler.ts`, `OCPPMessageHandlerV201.ts`),
  and timers from its `SimClock` ([Charger engine](../concepts/charger-engine.md#clock-and-random)).
  An extracted primitive never draws its own ids: the caller supplies them
  (`nextMessageId` has no default). Its timers are an injected clock that
  falls back to the platform timers when none is given, so it is deterministic
  only when the caller injects one, as the simulator does with its `SimClock`.
- **Byte-identical wire.** The golden-wire suite pins the frames the simulator
  writes; an extraction changes no byte and re-records no fixture.

## Target modules

The RFC's logical boundaries, with the network simulation kept on the
application side. "Module" is a logical boundary; whether each becomes an npm
package is open question 1 below.

| Module                | Responsibility                                                                                   | Status                                                                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ocpp-model`          | Versioned types, schemas, enums, validation                                                      | `packages/ocpp`, unrenamed; publishable form is [#1053](https://github.com/shiv3/ocpp-cp-simulator/issues/1053)                                                         |
| `ocpp-rpc`            | Frame codec, CALL / CALLRESULT / CALLERROR correlation, timeouts, error-code dialects            | **`packages/ocpp-rpc`, consumed by core** (this page); the version-specific correlators move onto it in [#1054](https://github.com/shiv3/ocpp-cp-simulator/issues/1054) |
| `ocpp-transport-ws`   | Opening, subprotocol negotiation, security profiles 1–3, ping, reconnect primitive               | In core; [#1057](https://github.com/shiv3/ocpp-cp-simulator/issues/1057), after [#1056](https://github.com/shiv3/ocpp-cp-simulator/issues/1056)                         |
| `ocpp-transport-soap` | SOAP 1.2 envelopes, WS-Addressing, HTTP, the 1.2 / 1.5 / 1.6S dialects                           | In core; [#1058](https://github.com/shiv3/ocpp-cp-simulator/issues/1058)                                                                                                |
| `ocpp-toolkit`        | Charging station and CSMS APIs: handler registration, inbound dispatch, a `HandlerContext`       | In core; [#1059](https://github.com/shiv3/ocpp-cp-simulator/issues/1059)                                                                                                |
| `network-sim`         | Latency, loss, disconnects and modem state, as a decorator around a transport link (application) | In core, built inside `OCPPWebSocket`; becomes an injected decorator in #1056                                                                                           |

Dependency direction: `ocpp-rpc` → `ocpp-model`; each transport → `ocpp-rpc`
(WebSocket) or `ocpp-model` (SOAP); `ocpp-toolkit` → the transports; the
simulator → all of them, and only the simulator → `network-sim`.

## The seams

Each seam is a cut that removes one simulator dependency without changing
behaviour:

1. **An injected fault link.** `NetworkSimController` talks to the socket through
   its `ControllerHost` interface (`transport/network-sim/NetworkSimController.ts`),
   which `OCPPWebSocket` builds itself. Turning that host into a link the
   application wraps around the transport takes fault injection out of the
   transport (#1056).
2. **Split `ChargePointSocket`** into a transport port and a fault-control port, and
   move `Settlement` / `GenerationToken` / `CloseCause` out of the network-sim
   vocabulary into the transport's own close classification (#1056).
3. **A frame-observer port.** Trace and timeline consumers subscribe to sent and
   received frames instead of parsing log lines, which frees the protocol layer
   from the log format ([#1055](https://github.com/shiv3/ocpp-cp-simulator/issues/1055)).
4. **A generic correlator.** `SerialCallQueueV16` (1.6: transaction messages queued
   behind the one in flight, with retries) and `CallPipelineV201` (2.x: one CALL in
   flight, `MessageTimeout`)
   keep their version semantics but sit on ocpp-rpc primitives instead of holding a
   `ChargePoint` (#1054); `RawFrameSender` follows.
5. **A `HandlerContext` without `ChargePoint`.** Handlers get the payload, the message
   id and the services they need; the simulator adapts its `ChargePoint` to that
   context (#1059).

### Host seams added for non-Bun hosts (#1126)

The k6 load-test export ([`export-k6`](../entities/cli.md#export-k6)) runs the real
`ChargePoint` inside k6's JavaScript engine, which has no global `WebSocket`
with Bun's `{ protocols, headers }` constructor, no `ws` module and no `process`.
Five small, behaviour-preserving seams let such a host plug in without patching
globals; the golden-wire suite is unchanged. Each one lands next to the
extraction issue it prepares:

| Seam                                                                                                                            | What it does                                                                                                                                                                                                                       | Maps to            |
| ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `setOcppWebSocketConstructor(ctor \| null)` (`transport/wsUrlWithBasic.ts`) and `WS_READY_STATE` (`transport/ws/readyState.ts`) | `openOcppWebSocket` calls the installed constructor like Bun's client (`new Ctor(url, { protocols, headers })`) and skips the Node `ws` fallback; the transport reads `OPEN` / `CONNECTING` from the constant, not from the global | #1057              |
| `ChargePoint.onWireFrame(listener)` / socket `observers` events `frameSent`, `frameReceived`                                    | Sent and received text frames, as the socket writes and reads them (after the network simulation); a host counts frames without enabling INFO logging and parsing `Sent:` lines                                                    | #1055              |
| `setLoggerConsole(sink)` and `Logger.setMaxEntries(n)` (`shared/Logger.ts`)                                                     | The console line goes to the installed sink (k6 prints every console call); the entry list is unbounded by default, bounded or disabled (`0`) for a headless station                                                               | #1055 (log format) |
| `createChargePoint(..., services)`                                                                                              | Replaces any of the default service factories (the `ChargePointDeps` seam of #575)                                                                                                                                                 | #575               |
| `createHeadlessServices()` (`infrastructure/charge-point/`)                                                                     | Opt-in no-op operational timeline and state history for headless load profiles (about 7 % of a connected station's heap); never the default                                                                                        | -                  |

Also in this change: the station context is shared by prototype
(`ChargePointCollaborators.ts`, `inheritCtx`) instead of spread into each of the
~15 collaborators, which saves about 0.07 MB per charge point in a many-station
process. Nothing observable changes.

## `packages/ocpp-rpc`

`@ocpp-cp-simulator/ocpp-rpc` is the first extracted module: private, string
exports like its siblings, portable (no `bun:`, `node:` or `Bun.*`), and its only
workspace dependency is `@ocpp-cp-simulator/ocpp`, for the schema validator. Its
curated entry point is [`src/index.ts`](../../packages/ocpp-rpc/src/index.ts); the
manifest still exports `"./*"`, so every consumer imports
`@ocpp-cp-simulator/ocpp-rpc/index` by convention, not by enforcement.

| Export                                                                                            | What it does                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `OCPPMessageType`, `encodeCall`, `encodeCallResult`, `encodeCallError`                            | Write the simulator's exact bytes: same key order, CALLERROR `details` default to `{}`                                                                                                                                                                                                           |
| `encodeCallResultError`, `encodeSend`                                                             | OCPP 2.1 CALLRESULTERROR (`details` default to `{}`) and SEND frames                                                                                                                                                                                                                             |
| `decodeFrame(raw, { ocpp21? })`, `decodeParsedFrame(parsed, raw, …)`                              | A typed `RpcFrame` or an `RpcDecodeError` (`not-json`, `not-array`, `invalid-message-type`, `unknown-message-type`, `invalid-message-id`, `invalid-action`, `invalid-error`, `wrong-length`, with the `messageId` and `messageType` it could read); never throws. The type is read before the id |
| `malformedFrameReply(error, dialect)`, `UNREADABLE_MESSAGE_ID`                                    | The CALLERROR a rejected frame is due, or `null` ([Malformed frames](#malformed-frames))                                                                                                                                                                                                         |
| `decodeFrame` and the OCPP 2.1 types                                                              | Decodes the 2.1 SEND and CALLRESULTERROR too, unless `ocpp21: false` (a 1.6 or 2.0.1 reader), which reads them as `unknown-message-type`                                                                                                                                                         |
| `CallWaiters`, `RpcClock`, `platformClock`                                                        | Pending-call registry with timeouts on a minimal `{ setTimeout, clearTimeout }` clock; defaults to the platform timers                                                                                                                                                                           |
| `RpcEndpoint`                                                                                     | One side of an OCPP-J link, station or CSMS alike: `handle(action, handler)`, `call(action, payload)`, `receive(raw)`, `close(reason)`; it owns no socket, `send` and `receive` are the link                                                                                                     |
| `RpcEndpoint` on OCPP 2.1, `RpcUnsupportedMessageTypeError`                                       | `send(action, payload)`, `sendCallResultError(…)`, `handleSend(action, handler)`, the `onCallResultError` option; on 1.6 and 2.0.1 the two writes throw the error                                                                                                                                |
| `OCPP16_RPC_DIALECT`, `OCPP2X_RPC_DIALECT`, `OCPP21_RPC_DIALECT`, `violationKind`                 | Each version's error codes (`FormationViolation` in 1.6, `FormatViolation` in 2.x, …), kept separate rather than generalized; only the 2.1 dialect has SEND and CALLRESULTERROR                                                                                                                  |
| `ocppSchemaValidator(version)`                                                                    | Adapts `@ocpp-cp-simulator/ocpp`'s validators to the endpoint's `validate` hook                                                                                                                                                                                                                  |
| `RpcCallError`, `RpcTimeoutError`, `RpcClosedError`, `RpcInvalidResponseError`, `RpcHandlerError` | The typed outcomes of `call`, and the error a handler throws to choose its CALLERROR                                                                                                                                                                                                             |

`RpcEndpoint` takes `send`, `nextMessageId`, `dialect` and optionally `clock`,
`callTimeoutMs` (default 30 s), `validate`, `onProtocolError` and
`onCallResultError`. Its contract:

- `nextMessageId` must never return an id twice for the endpoint's lifetime,
  timed-out calls included: a reused id lets a late answer to the old call
  settle the new one.

- A CALL with no handler is answered `NotImplemented` **before** validation runs.
  A CALL that fails `validate` is answered with the dialect's violation code and
  the validator's description.
- A handler that throws `RpcHandlerError(code, description, details)` is answered
  with that code; any other throw is answered `InternalError` with the generic
  description `Handler for <action> failed`, never the exception's message. So is
  an answer that cannot be encoded (a cyclic result or `RpcHandlerError`
  details), with empty details `{}`.
- `call` resolves with the CALLRESULT payload, or rejects with `RpcCallError`
  (CALLERROR), `RpcInvalidResponseError` (CALLRESULT failing `validate`),
  `RpcTimeoutError`, `RpcClosedError`, or the error `send` threw.
- Malformed frames, answers that match no pending call (including a late answer
  to a timed-out call) and answers `send` could not write (`reply-send-failed`)
  go to `onProtocolError`. A malformed frame is then answered with the CALLERROR
  `malformedFrameReply` gives, if any ([Malformed frames](#malformed-frames),
  [#1060](https://github.com/shiv3/ocpp-cp-simulator/issues/1060)); the rest are
  never answered.
- OCPP 2.1 message types ([#1118](https://github.com/shiv3/ocpp-cp-simulator/issues/1118))
  exist only on `OCPP21_RPC_DIALECT`. On the 1.6 and 2.0.1 dialects, an inbound
  type 5 or 6 stays an unanswered `unknown-message-type`, and `send` and
  `sendCallResultError` throw `RpcUnsupportedMessageTypeError` before an id is
  taken. On 2.1:
  - `send` writes a SEND under the next `nextMessageId` id, shared with CALLs
    (Part 4 §4.1.4). Nothing waits for it, so it may go while a CALL is in
    flight.
  - An inbound SEND goes to its `handleSend` handler, never to a CALL handler,
    and is **never answered** (§4.2.4). A missing handler, an invalid payload or
    a failed handler only reach `onProtocolError` (`unhandled-send`,
    `invalid-send`, `send-handler-failed`, with the violation or the error as
    `cause`).
  - An inbound CALLRESULTERROR goes to `onCallResultError` and settles no
    pending call: its id is the one of the peer's CALL.
  - A CALLRESULT that fails `validate` is **not** answered on its own (decided on
    #1066). `sendCallResultError` sends one on request, with the code the call's
    `RpcInvalidResponseError` carries.
- `close(reason)` rejects every pending call with `RpcClosedError`, and the endpoint
  then ignores frames and does not answer handlers that finish later.
- `ocppSchemaValidator` is the SDK validator of its version, formats included
  (lot 4, #1749): a 1.6 `expiryDate: "not-a-date"` is refused, as core refuses
  it on every path. Its `RpcViolation.kind` comes from the SDK category of the
  first issue (`violationKind`); the code is still the package's dialect table,
  so its 2.x structure answer stays `FormatViolation` where core answers
  `ProtocolError`. The package goes in lot 9 (#1750).

**What core consumes today.** Since lot 9a (#1750) no production file of core
imports `ocpp-rpc`. The expert frames (an expert CALL, a CALLRESULT or
CALLERROR written as given, SEND and CALLRESULTERROR) are written by
`domain/transport/expertFrames.ts`, the same bytes the package's encoders
wrote; `OCPPMessageType` is defined in `domain/types/OcppTypes.ts`;
`transport/CallWaiters.ts` is core's own class on the `SimClock`;
`violationKind` is `application/verification/violationKind.ts`. What still
imports the package is test support, `transport/__tests__/memoryCsms.ts`
(see [Test support](#test-support-ocpp-rpctesting)). Since lot 4 (#1749)
`codec/validateV16.ts` / `validateV2x.ts` take the error code from the SDK
validator, not from the dialects' code tables.

**Lot 9d: core no longer depends on `packages/ocpp`.** The error codes are the
SDK's `rpcErrorCodes` and `RpcErrorCode<V>` (`@open-ocpp-stack/ocpp-ts/wire`)
instead of the generated `OCPPErrorCodeV16` / `OCPPErrorCodeV201` enums; a code
that was `OCPPErrorCodeV16.NotSupported` is the literal `"NotSupported"`. The
schemas core reads (the call and answer catalogs, the 1.6-S dispatch table, the
measurand lists, the k6 canned answers) come from the SDK's sets through
`shared/ocppSchemaSets.ts` (`SCHEMA_SETS.V16.request.MeterValues`), the same
JSON the validators compile. What still imports `packages/ocpp` is
`packages/ocpp-rpc` and the CLI's MCP schema resources, which serve the
vendored files byte for byte.
Message ids and the three log lines are untouched, and the golden-wire suite
passed without a re-recorded fixture.

**Boundary enforcement.** `scripts/check-package-boundaries.ts` lists
`ocpp-rpc` as portable and lets it import `ocpp` only; a test case rejects an
`ocpp-rpc` → `core` import, which is the RFC's "no dependency on the simulator
domain" criterion made executable. `scripts/check-direct-time.ts` scans
core's `transport/CallWaiters.ts` and, until the package goes, ocpp-rpc's
`CallWaiters.ts` and `RpcEndpoint.ts`, so a direct `setTimeout` there fails
`bun run check:boundaries`.

### Typed clients (#1074)

Decision 3 below asks for typed clients per version next to the generic
endpoint. `scripts/generate-ocpp.ts` writes, per version,
`packages/ocpp/src/<version>/actions.ts` (types only):

- `ActionsV16` / `ActionsV201` / `ActionsV21`: every CALL action with
  `{ request; response }`, the SDK's payload types
  ([the SDK model types](#the-sdk-model-types));
- `SendsV21`: the OCPP 2.1 SEND actions (a request schema and no response;
  today only `NotifyPeriodicEventStream`), empty before 2.1;
- per initiator, the action names (`ChargingStationCallActionV201`,
  `CsmsCallActionV201`, `ChargingStationSendActionV21`, ...), and the role types
  `ChargingStationRole<V>` and `CsmsRole<V>`, each
  `{ calls; answers; sends; receives }`.

The schemas do not say who sends an action, so the initiator comes from the
SDK's action catalog (`CallAction<V, Sender>` and `SendAction<V, Sender>` of
`@open-ocpp-stack/ocpp-ts/model`), which replaced the simulator's own table,
`scripts/ocpp-action-directions.ts`, with the same directions for every action
of the three versions. `DataTransfer` is sent by both sides; `PublishFirmware`
goes to a Local Controller, which plays the station role. The generator stops,
before it touches the output tree, when the vendored schemas and the catalog do
not hold the same (action, kind) pairs in both directions: a CALL action of the
catalog has a request and a response schema, a SEND action one `send` schema,
the kind always read from the catalog, never from a missing file (review of
#1774). `--vendor <dir>` reads another copy of the vendored tree, for the
generator's own refusal tests.

`bun run gen:ocpp --check` regenerates beside `packages/ocpp/src`, compares
and exits 1 with the stale, missing and extra files; CI runs it.

The typed clients these maps were written for, `TypedRpcClient<Role>` in
`packages/ocpp-rpc/src/typed.ts`, never had a consumer in the simulator; the
SDK's sessions are typed by role and version instead. Lot 9b deleted them and
their test. Since lot 9d the 1.6 station's payload unions
(`v16/messagePayloadsV16.ts`) are built from the SDK's `CallAction`,
`RequestOf` and `ResponseOf`, so core reads none of these maps.

## Malformed frames

[#1060](https://github.com/shiv3/ocpp-cp-simulator/issues/1060): what a peer
answers to an incoming text frame that is not OCPP-J for its version.
`RpcEndpoint.receive` applies `malformedFrameReply` in
`packages/ocpp-rpc/src/malformedFrames.ts`, with the version's dialect, as
described below. The simulator's inbound path no longer does: since
[ocpp-ts#34](https://github.com/open-ocpp-stack/ocpp-ts/issues/34) it takes
the SDK codec's verdicts, which differ on four rows ([The SDK
codec](#the-sdk-codec)).

### What the specifications say

OCPP-J 1.6 (specification 2015-10-08, errata sheet 2025-04):

- §4.1.3: "When a server receives a message with a Message Type Number not in
  this list, it SHALL ignore the message payload."
- §4.2.3: "We only use CallError in two situations: 1. An error occurred during
  the transport of the message. […] 2. The call is received but the content of
  the call does not meet the requirements for a proper message. This could be
  missing mandatory fields, an existing call with the same unique identifier is
  being handled already, unique identifier too long, etc." Its UniqueId "must
  be the exact same id that is in the call request".
- Errata §3.3 adds to §4.2.3: "When a server needs to report a 'failure to
  process the message', the server SHALL use a Message Type: CallError
  (MessageTypeNumber = 4)."
- Table 7 has no RPC framework code: the closest are `FormationViolation`
  ("Payload for Action is syntactically incorrect or not conform the PDU
  structure for Action"), `ProtocolError` ("Payload for Action is incomplete")
  and `GenericError` ("Any other error not covered by the previous ones").
  1.6 says nothing about a frame whose id cannot be read.

OCPP 2.0.1 Edition 4 and OCPP 2.1 Edition 2, Part 4 (2025-12-03):

- §4.2.3 (both): situation 2 adds "invalid JSON or OCPP syntax etc."; "When a
  server receives a corrupt message, the CALLERROR SHALL NOT directly include
  syntactically invalid JSON (For example, without encoding it first). When
  also the MessageId cannot be read, the CALLERROR SHALL contain "-1" as
  MessageId." and "When a message contains any invalid OCPP and/or it is not
  conform the JSON schema, the system is allowed to drop the message."
- §4.3 Table 8 (both): `RpcFrameworkError` "Content of the call is not a valid
  RPC Request, for example: MessageId could not be read."; `ProtocolError`
  "Payload for Action is not conform the PDU structure"; `FormatViolation`
  "Payload for Action is syntactically incorrect"; `MessageTypeNotSupported`
  "A message with an Message Type Number received that is not supported by this
  implementation."
- §4.1.3 (both): "When a system receives a message with a Message Type Number
  not in this list, it SHALL ignore the message payload."
- §4.4 in 2.0.1 Edition 4: "When an OCPP 2.0.1 implementation receives a
  message with an unknown message type, it SHALL respond with an CALLERROR with
  errorCode: MessageTypeNotSupported." In 2.1 Edition 2, §4.4 instead repeats
  §4.1.3: ignore it.
- Errata 2026-09 for both editions: §4.4 is removed in 2.0.1 ("contradictory to
  section 4.1, which states to ignore unknown message types") and 2.1, and
  `MessageTypeNotSupported` is deprecated: "As of OCPP 2.1 a message type number
  that is not supported is silently ignored […]. This is therefore no longer a
  valid error code."
- 2.1 §4.2.4: "The receiver SHALL NOT respond to a SEND message with a
  CALLRESULT or CALLERROR message."

### Decision table

| Frame received                                                                             | 1.6                                             | 2.0.1                                 | 2.1                                      |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------- | ------------------------------------- | ---------------------------------------- |
| Not JSON (`not-json`)                                                                      | `[4,"-1","GenericError",…,{}]`                  | `[4,"-1","RpcFrameworkError",…,{}]`   | `[4,"-1","RpcFrameworkError",…,{}]`      |
| JSON, not an array (`not-array`)                                                           | same                                            | same                                  | same                                     |
| First element missing or not a number (`invalid-message-type`)                             | CALLERROR under the id if readable, else `"-1"` | same, `RpcFrameworkError`             | same, `RpcFrameworkError`                |
| Numeric type not of this version: 1, 7, 2.5 … (`unknown-message-type`)                     | ignored                                         | ignored                               | ignored                                  |
| 5 or 6 (CALLRESULTERROR, SEND)                                                             | ignored (unknown type)                          | ignored (unknown type)                | decoded; malformed ones are not answered |
| CALL with an unreadable id: not a string, or `""` (`invalid-message-id`)                   | `[4,"-1","GenericError",…,{}]`                  | `[4,"-1","RpcFrameworkError",…,{}]`   | `[4,"-1","RpcFrameworkError",…,{}]`      |
| CALL with a missing or empty action (`invalid-action`), or not 4 elements (`wrong-length`) | `[4,"<id>","GenericError",…,{}]`                | `[4,"<id>","RpcFrameworkError",…,{}]` | `[4,"<id>","RpcFrameworkError",…,{}]`    |
| Malformed CALLRESULT or CALLERROR (any reason, `invalid-error` included)                   | not answered                                    | not answered                          | not answered                             |

`…` is a fixed description naming the problem (`Message is not valid JSON`,
`CALL does not have 4 elements`, …); the received frame is never echoed, so the
answer cannot carry invalid JSON. `errorDetails` is `{}`. A valid CALL keeps its
existing answers (`NotImplemented`, the violation codes, `InternalError`).

Decisions where the text is ambiguous or contradicts itself:

1. **Unknown message type: ignored on every version.** 1.6 §4.1.3, 2.0.1 / 2.1
   §4.1.3 and the 2026-09 errata say ignore; only 2.0.1 Edition 4 §4.4 (removed
   by the errata) asked for `MessageTypeNotSupported`. Ignoring also cannot loop
   between two peers that both reject the other's type.
2. **The RPC framework code on 1.6 is `GenericError`.** 1.6 has no
   `RpcFrameworkError`, and `FormationViolation` / `ProtocolError` describe the
   payload of an action, which a frame without a readable envelope does not
   have. 2.x uses `RpcFrameworkError` for every envelope problem, also for a
   CALL of the wrong length or without an action, rather than `ProtocolError` /
   `FormatViolation`, which Table 8 reserves for the payload.
3. **`"-1"` on 1.6 too.** 1.6 does not say which id answers an unreadable frame,
   while errata §3.3 makes a CallError the way to report a failure to process
   one. The 2.x rule is the same framework's later clarification and what CSMS
   implementations send in practice (`RawFrameSender` already accepts it), so
   1.6 follows it.
4. **Only a CALL, or a frame whose type cannot be read, is answered.** A
   CALLERROR is an "error response to a request message"; answering a broken
   CALLRESULT or CALLERROR with one would answer an answer, and a SEND is never
   answered (2.1 §4.2.4). A malformed CALLRESULT on 2.1 is not answered with a
   CALLRESULTERROR either: Part 4 allows dropping it, and
   `sendCallResultError` stays an explicit call (decided on #1066). Every reply
   is itself a well-formed CALLERROR, which the peer does not answer, so two
   such peers cannot loop.
5. **Not covered.** A message id longer than 36 characters, or an existing call
   with the same id, are 1.6 / 2.x §4.2.3 examples of situation 2 but are not
   checked by the codec; frames that pass `decodeFrame` keep their existing path.

**Simulator inbound path.** `dispatchIncomingFrame` still logs `Received:` first
and still offers every array of 3 to 5 elements to the #393 interceptor
(`RawFrameSender`) before checking it, so an expert raw send sees the same
replies as before. A frame the codec rejects is then logged as
`Invalid message format: <reason>`, never reaches the version's message handler,
and its CALLERROR, if due, goes out through `FrameSender.sendRaw`: the
network-simulation pipeline and the `Sent:` log line, like any other frame. The
codec follows the station's version (since lot 1, the SDK's: see
[The SDK codec](#the-sdk-codec)). Before this change
every array of 3 to 5 elements reached the message handler, which ignored an
unknown type and took a three-element CALL for a CALL of the action
`CallResult`; the rest was logged and dropped. No golden wire fixture sends a
malformed frame, so none changed.

## The SDK codec

[ocpp-ts#34](https://github.com/open-ocpp-stack/ocpp-ts/issues/34), lot 1 of
the migration to `@open-ocpp-stack/ocpp-ts`: the station's production wire
path encodes and decodes OCPP-J frames with the SDK's `/wire` entry point
(`encodeFrame`, `decodeFrame`) through one adapter,
`packages/core/src/cp/infrastructure/transport/codec/ocppWire.ts`. The rest of
the stack (validation, model types, sessions, transport) is untouched by this
lot.

- **Outbound** (`ws/frameSender.ts`). Accepted frames are byte for byte what
  `JSON.stringify` produced before: measured over the whole bun suite, no
  golden wire fixture changed because of the encoder. The adapter builds the
  SDK's typed frames (`CallFrame`, `CallResultFrame`, `CallErrorFrame` of the
  version's codes) with no cast: a payload that is not an object or `null` is
  refused before the SDK is called. A frame the SDK refuses (a message id
  longer than 36 characters, a non-plain value, a cycle, a 2.x error
  description longer than 255 characters) is not sent and is logged as `Frame
not sent: <message> (<reason>)`. A refused CALL makes `sendAction` return
  `false`. A refused CALLRESULT or CALLERROR throws `FrameRefusedError` before
  the transport sees it, as `JSON.stringify` threw on a value it could not
  write, so the CALL stays open and the station answers it `InternalError`.
  An answer held back by a `delay` (or `delayMs`) override is encoded only
  when it is written, after the CALL was answered: a refusal then is logged
  and settles `write_failed`, with no `InternalError`, as a `JSON.stringify`
  throw did there before. A `callResult` override is the exception: it is a
  raw frame, encoded when the override is applied, before any delay, so only
  the write itself is held back.
- **One normalization, on purpose.** The station's payload builders set
  optional members to `undefined`, which `JSON.stringify` drops and the SDK
  refuses. `withoutUndefinedMembers` drops them before encoding, which changes
  no byte JSON wrote, and nothing else: an `undefined` array element or a hole
  (JSON writes `null`), a `Date`, a class instance, a `toJSON` and a cycle are
  left for the SDK to refuse. It never throws: it does not walk past 256
  levels, and it stops at the first cycle, returning the payload unwalked. `codec/__tests__/ocppWire.test.ts`
  pins each case. Whether the SDK should offer this as an explicit encode
  option, or the builders stop writing `undefined`, is a follow-up question.
- **Two CALLERROR paths.** The station's own CALLERRORs (`NotImplemented`,
  violations, `InternalError`, …) go through `encodeCallError`, which refuses a
  code the version does not define (`unknown-error-code`), so a misspelt code
  is not sent. A CALLERROR whose code a user chose (a scenario's
  `callResponse`, a response override of mode `callError`, a behavior's error
  or `onBusy` answer, an inbound policy) is marked `expert: true` at its call
  site and goes through `FrameSender.sendExpertError`: written as given by
  `ocpp-rpc`'s encoder, any code (`FormatViolation` on 1.6, for example), and a
  code outside the version's table is logged. A response override of mode
  `callResult` is the user's payload in the same way: written as given, any
  JSON value (an array, a number), as the `raw` and `callResultError` modes
  are, with the CALL's id.
- **Inbound** (`ws/wsNetworkSim.ts`, `dispatchIncomingFrame`), in order: the
  SDK decodes the frame, once; the #393 interceptor sees every array of 3 to 5
  elements, malformed or not, and a frame it consumes goes no further (no
  verdict, no policy: decoding comes first only so the text is parsed once);
  a refused frame gets the reply the SDK's diagnostic says is due, encoded by
  the SDK and sent through `FrameSender.sendRaw`, except a refused CALL whose
  id and action can be read (a 2.x CALL whose payload is not an object): it
  reaches the message handler with the SDK's reply as its default answer, so
  the station's inbound policy, response override and capability profile
  apply first, as before the SDK; a signed 2.x CALL
  (`[2, id, {}, "X-Signed", {}]`), valid OCPP-J, is answered per the station's
  `SIGNED_CALL_POLICY`: it supports no signed message, and answers as before,
  `RpcFrameworkError` "CALL does not have 4 elements". The SDK's own sessions
  drop such a CALL unanswered until signed messages land
  ([ocpp-ts#54](https://github.com/open-ocpp-stack/ocpp-ts/issues/54)).

Where the SDK's verdicts differ from the [decision table](#decision-table)
above (the SDK's reasoning is its `docs/ocpp-j-codec.md`):

| Frame received                                                | Before (#1060)                                  | Now (SDK)                                                              |
| ------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------- |
| 1.6, not JSON, or JSON that is not an array                   | `[4,"-1","GenericError",…,{}]`                  | ignored                                                                |
| Any version, first element not a number (`["2","m1",…]`)      | CALLERROR under the id if readable, else `"-1"` | ignored                                                                |
| 1.6, CALL whose id cannot be read                             | `[4,"-1","GenericError",…,{}]`                  | ignored                                                                |
| 1.6, CALL whose action is missing or not a string             | `[4,"<id>","GenericError",…,{}]`                | `[4,"<id>","FormationViolation",…,{}]`                                 |
| 1.6, CALL not of 4 elements                                   | `[4,"<id>","GenericError",…,{}]`                | `[4,"<id>","FormationViolation",…,{}]`                                 |
| 2.1, CALLRESULT not of 3 elements, or whose id cannot be read | not answered                                    | `[5,"<id>" or "-1","RpcFrameworkError",…,{}]` (CALLRESULTERROR)        |
| 2.x, CALL whose payload is not an object                      | `FormatViolation` (schema validation, #715)     | `[4,"<id>","ProtocolError","Payload is not a JSON object or null",{}]` |

The descriptions are the SDK's (`Frame is not valid JSON`, `Message type 2
expects 4 elements, got 3`, …). The golden fixture
`201-violation-codes.jsonl` was re-recorded for the last row, and its only
change is that line. `malformedFrames.bun.test.ts`,
`v2xInboundViolation.bun.test.ts` and `ws/__tests__/wsNetworkSim.test.ts`
assert the new verdicts.

**Rollback.** Reverting the lot restores the `ocpp-rpc`
codec on the production path, the #1060 verdicts and the old fixture line.
Nothing is persisted in the new format.

### Lot 1 scope, and the consolidation that follows

Lot 1 is an integration milestone: the SDK is on the production wire path,
and nothing else moved. It removes no protocol code: the adapter
(`codec/ocppWire.ts`) is added beside `packages/ocpp-rpc` and `callFrame.ts`,
which other paths still use. Deleting them is a separate milestone, with these
targets (line counts at lot 1):

| Local code                                                                                                                                   | Still used by                                                                                                                                                                            | SDK replacement                                                | Deletion target                               |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------- |
| `ocpp-rpc/src/frames.ts` (291): CALL, CALLERROR, SEND, CALLRESULTERROR encoders and a decoder                                                | none since lot 9a: the expert frames are `domain/transport/expertFrames.ts`, `callFrame.ts` is deleted                                                                                   | none for frames written as given; `encodeFrame` for valid ones | delete with the package (lot 9d)              |
| `ocpp-rpc/src/malformedFrames.ts` (57)                                                                                                       | `RpcEndpoint` only: production takes the SDK's verdicts                                                                                                                                  | `decodeFrame`'s diagnostic                                     | delete with `RpcEndpoint`                     |
| `ocpp-rpc/src/RpcEndpoint.ts` (463), `platformClock.ts` (21); `typed.ts` (191) deleted in lot 9b                                             | the package's own tests: no production consumer                                                                                                                                          | `/rpc` sessions                                                | delete; nothing to migrate                    |
| `ocpp-rpc/src/CallWaiters.ts` (64)                                                                                                           | none since lot 9a: `transport/CallWaiters.ts` is core's own; the CALL is correlated by the SDK session (lots 5, 6), the waiters only hand its outcome to a DataTransfer or expert caller | the SDK session's pending calls                                | delete with the package (lot 9d)              |
| `ocpp-rpc/src/dialects.ts` (65), `violationKind.ts` (57), `validation.ts` (76)                                                               | none since lot 9a: `violationKind` moved to `verification/violationKind.ts`                                                                                                              | `/validation` and `rpcErrorCodes`                              | delete with the package (lot 9d)              |
| `codec/validateV16.ts`, `validateV201.ts`, `validateV21.ts`, `validateV2x.ts` (259)                                                          | inbound and outbound schema checks                                                                                                                                                       | `/validation`                                                  | the validation lot                            |
| `packages/ocpp` (`validate.ts` 231, moved to core's `shared/ocppPayloads.ts` in lot 9c; `schemaSources.ts` 2,350, generated types and enums) | 92 production files import it                                                                                                                                                            | `/model` types, `/validation` schemas                          | the types lot, last: it touches every handler |
| `OCPPMessageType` re-exported by `domain/types/OcppTypes.ts`                                                                                 | defined there since lot 9a; the message handlers and the expert frames                                                                                                                   | the SDK's frame kinds (`decodeFrame`)                          | stays: the expert frames number their kind    |

The SOAP lot ([#1748](https://github.com/shiv3/ocpp-cp-simulator/pull/1748))
is the one that deletes code at once (`soapXmlParser.ts`, the dialects' field
orders).

## The SDK SOAP codec

Lot 2 of [ocpp-ts#34](https://github.com/open-ocpp-stack/ocpp-ts/issues/34):
the OCPP-S envelopes of every SOAP version (1.2, 1.5, 1.6S) are written and
read by `@open-ocpp-stack/ocpp-ts-soap`, whose dialects are generated from the
pinned OCA WSDLs. One adapter,
`packages/core/src/cp/infrastructure/transport/soap/sdkSoapCodec.ts`, maps the
simulator's dialect to the SDK's and its payloads to the SDK's typed JSON;
`soapEnvelope.ts` keeps its exported functions (`buildSoapEnvelope`,
`parseSoapEnvelope`, `buildSoapFaultEnvelope`, `parseSoapFaultEnvelope`,
`soapContentTypeForOperation`) over it, and the simulator's own XML reader
(`soapXmlParser.ts`) is gone. The HTTP server, the request queue, the retries
and the handlers are unchanged.

What changes on the wire and in what the handlers see:

| Aspect                                     | Before                                               | Now (SDK)                                                                                            |
| ------------------------------------------ | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Prefix of the OCPP elements                | `cs:` or `cp:`                                       | `o:` (prefixes carry no meaning; both are read)                                                      |
| WS-A `From` / `ReplyTo`                    | `s:mustUnderstand="true"`                            | no `mustUnderstand` (`Action`, `MessageID`, `To`, `RelatesTo` keep it)                               |
| Empty body element                         | `<o:heartbeatRequest/>`                              | `<o:heartbeatRequest></o:heartbeatRequest>`                                                          |
| `chargeBoxIdentity` in a response          | written                                              | not written: the WSDLs bind the header to requests only                                              |
| 1.2 response action                        | `/ResetResponse`                                     | the WSDL binding's `urn://Ocpp/Cp/2010/08/:ChargePointService:ResetResponse`; SteVe's `/` form reads |
| 1.5 / 1.6 response action, fully qualified | read by its trailing `/<Operation>Response`          | refused (`action-mismatch`); the 1.5 and 1.6 WSDLs declare `/<Operation>Response`                    |
| Decoded values                             | strings (`connectorId: "1"`)                         | typed by the WSDL (`connectorId: 1`, `readonly: false`); 1.5 meter value attributes kept             |
| Payload that does not fit the WSDL         | written as given                                     | refused before it is sent (`SoapEncodeError`, `SOAP <op> not encoded: <reason> at <path>`)           |
| Required element missing in a request      | Sender Fault during dispatch, announced to scenarios | Sender Fault as it is parsed, never announced (like any parse refusal, #257)                         |
| Undeclared entity (`&nbsp;`)               | left literal                                         | refused                                                                                              |
| Fault text of a refused envelope           | the simulator's (`Unsupported SOAP body wrapper: …`) | `SOAP envelope refused: <reason>[ at <path>]`, e.g. `doctype`, `unknown-operation`                   |
| Fault `Detail` of a CSMS Fault             | parsed (never used)                                  | not read: see below                                                                                  |
| Fault of an Apache CXF CSMS (SteVe)        | read whatever its action                             | read when addressed with CXF's action of the operation called, or a WS-Addressing fault action       |
| Refusal of a request to the CSMS's service | the station's (`unknown-operation`)                  | the CSMS's, which knows the operation (`invalid-body at <path>`)                                     |

The adapter's `toWirePayload` bridges the payloads the simulator builds:
numeric strings become numbers and `"true"` / `"false"` booleans where the WSDL
says so, a number becomes a string for a string field, a `Date` its ISO form,
`@_name` an attribute and `#text` the text of a simple-content type. Members
the WSDL does not know are kept, for the SDK to refuse, and so are an `@_name`
or a `#text` the type does not declare: a misspelt 1.5 attribute is refused
(`invalid-payload at …/@_bogus`), not dropped. Only the payload's own
members count: an own `constructor`, `toString` or `__proto__` is kept as the
member it is, and a payload that gives both `@_name` and `name` (or `#text` and
the text field's name) is refused with a `TypeError` rather than one of the two
dropped (review of #1748). A refused outbound
request is logged and fails like a transport error; the tests' fake CSMSes now
answer with payloads the WSDLs accept (`interval` on 1.6, `heartbeatInterval`
on 1.2 / 1.5, an `idTagInfo` in `StartTransaction`).

**A CSMS Fault's `Detail` is a compatibility break, and a deliberate one.**
`ParsedSoapFault` (the `fault` of a `SoapFaultError`) keeps `code` and
`reason` and loses `detail`, because the SDK reports only whether a `Detail` is
present. No consumer read it: no code in `packages/`, `apps/` or `e2e/` reads
`fault.detail`, and `SoapFaultError`'s message never carried it. The Fault is
still logged whole (`SOAP response <op>: <envelope>`) before the error is
thrown, so the trace and the log keep the `Detail` of a non-standard CSMS for
troubleshooting.

**The Faults of an Apache CXF CSMS.** SteVe addresses a Fault with CXF's
default fault action of the operation called
(`<namespace>:CentralSystemService:<Operation>:Fault:SoapFault`), which the
WSDLs do not declare. `OCPPSoapHandler` reads a Fault on any HTTP status with
that one action allowed for the operation it posted (the SDK's
`cxfFaultAction`, open-ocpp-stack/ocpp-ts#341), and no other: a Fault
addressed with an arbitrary action is not a Fault, and a non-2xx answer is then
a `SoapHttpStatusError`.

The schema coercion of 1.6S dispatch (`coerceSoapPayloadWithSchema` in
`v16RegistryDispatch.ts`) still runs; on payloads the SDK has already typed it
changes nothing.

**Rollback.** Reverting the lot restores the simulator's XML reader and
writer. Nothing is persisted in the new format.

## The SDK model types

Lot 3 of the migration (open-ocpp-stack/ocpp-ts#111, #1053): the payload types
of `packages/ocpp` are the SDK's. `scripts/generate-ocpp.ts` no longer compiles
a TypeScript type per schema; each version index re-exports the types of
`@open-ocpp-stack/ocpp-ts/model/<version>` under the simulator's names
(`StartTransactionRequest` as `StartTransactionRequestV16`; a 2.1 SEND, which
has no response, is named after its action in the SDK, `NotifyPeriodicEventStream`
as `NotifyPeriodicEventStreamRequestV21`), and the validators narrow to them.
Every name a consumer imported still existed, so lot 3 changed no import.
Since lot 9b (#1750) the version indexes no longer re-export them: each file
imports its payload types from `@open-ocpp-stack/ocpp-ts/model/<version>`, under
the same local names (`import type { StartTransactionRequest as
StartTransactionRequestV16 } from "@open-ocpp-stack/ocpp-ts/model/v16"`), so
no code beyond the import lines changed. `packages/ocpp` keeps the action
names, the vendored schemas and the validators until lots 9c and 9d.

What changes for the code:

- **Read-only payloads.** An SDK payload is `readonly` at every depth, and a
  list whose schema has `minItems` 1 is `NonEmpty<T>`. A payload built in steps
  is a `Draft<T>` or a spread; `isNonEmpty` narrows a list that `map` or
  `filter` gave. Where the station sends a list it knows is non-empty (a stored
  profile's periods, which its `SetChargingProfile` carried), the cast says so.
- **Strict unions.** `OcppMessageRequestPayload` and `OcppMessageResponsePayload`
  (`OCPPWebSocket.ts`) are the 1.6 station's requests and responses
  (the SDK's `RequestOf<"1.6", A>` over the station's actions, in
  `v16/messagePayloadsV16.ts` since lot 9d), where they named
  nine generated interfaces whose optional members let almost any object
  through. The one payload sent off-schema on purpose, a 1.6
  `LogStatusNotification` with the 2.0.1-only `AcceptedCanceled`, is cast where
  it is built.
- **No change on the wire.** The SDK types are generated from the same OCA
  schemas, the payloads are built as before, and the report of a variable with
  a Target is a copy with its attributes rather than the datum changed in place.

What remains in `packages/ocpp` after this lot: the vendored schemas, the Ajv
validators and their error lists (lot 4, #1749, below), the error-code and
action-name enums, and `schemaSources.ts` for the MCP resources.

## The SDK validators

Lot 4 of the migration (open-ocpp-stack/ocpp-ts#111, #1749): every payload
check of the station is the SDK's `createValidator`, one per version, over the
SDK's copy of the OCA schemas. That copy is the same JSON as
`packages/ocpp/vendor/ocpp-schemas/`: all 387 request and response schemas of
1.6, 2.0.1 and 2.1 compare equal. `packages/core/src/cp/shared/ocppPayloads.ts`
holds the three validators and `payloadViolation(version, action, direction,
payload)`, which returns the SDK's error code and the issues, each with a
message written from its diagnostic. `payloadGuard(version, action, kind)` is
the typed guard of one payload and `requestGuards(version)` the guard of every
action's request, over the same validators. Until lot 9c (#1750) the module was
generated as `packages/ocpp/src/validate.ts`, with one generated guard per
schema (`isValidAuthorizeRequestV16`, ...) and one `actionValidator*` map per
version; a file that used a guard now declares it,
`const isValidAuthorizeRequestV16 = payloadGuard("1.6", "Authorize", "request")`,
and the 384 generated guards answered as these do on every schema
(checked when they were replaced). The generator still writes
`validate.ts` for `packages/ocpp-rpc`'s test support until both packages go
(lot 9d). Ajv is gone from
`packages/ocpp`; the root still uses it for the scenario schema.

Consumers moved onto it:

- the inbound CALL checks: `codec/validateV16.ts` and `validateV2x.ts`;
- the outgoing warnings: `codec/requestValidation.ts`, shared by the three
  `validateV*.ts`;
- the 1.6-S refusal gate: `soap/v16RegistryDispatch.ts`;
- the behavior response check: `engine/responseValidation.ts`;
- the CSMS answer check: `verification/csmsResponseValidation.ts`;
- `ocpp-rpc`'s `ocppSchemaValidator`.

A payload built in code is checked as the frame would carry it:
`withoutUndefinedMembers` (now in `cp/shared/`) drops an `undefined` member
first, which JSON drops and the SDK refuses.

**Differential.** Before the switch, both validators judged every schema's
valid payload and the mutations of it: null, an array, a string, an
undeclared property, then for each property a missing value, a wrong type, a
fraction, a bad enum, a bound, a length, a bad format, an impossible date, a
wrong array size and `multipleOf` 0.3. That is more than 7,000 cases. Every
verdict agrees, `multipleOf` 0.3 included. The differences:

| Difference                                                 | Before (Ajv)                                                       | After (SDK)                                         | Class                                                                          |
| ---------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------- | ------------------------------------------------------------------------------ |
| Code of a broken `date-time` / `uri` format                | `PropertyConstraintViolation`                                      | `TypeConstraintViolation`                           | accepted: the SDK's category                                                   |
| 2.x code of a non-object payload or an undeclared property | `FormatViolation`                                                  | `ProtocolError` ("not conform the PDU structure")   | correction (Part 4 §4.3 Table 8)                                               |
| Code of a payload with several issues                      | the most structural kind                                           | the first issue in the SDK's schema order           | accepted: the SDK's rule                                                       |
| Formats on 2.x admission                                   | not checked                                                        | checked                                             | correction: inbound CALLs are enforced on every version                        |
| Formats on outgoing warnings and behavior responses        | not checked                                                        | not checked (`formats: "ignore"`, alpha.7, #476)    | restored after #1817: a malformed date there may be a deliberate negative test |
| Description text                                           | Ajv's (`must be integer`, `must NOT have more than 20 characters`) | the pointer and the rule, no expected type or bound | known limit, open-ocpp-stack/ocpp-ts#475                                       |

**Format policy.** `shared/ocppPayloads.ts` holds two validators per
version, and `payloadViolation(..., formats)` picks one (`"check"` by
default). Formats are checked where the station enforces or diagnoses: an
inbound CALL on every version, its admission to the handler and its error
code; a CSMS reply (`csmsResponseValidation.ts`); the 1.6-S gate; ocpp-rpc's
`ocppSchemaValidator`. They are not checked where the station tolerates
itself: the warning on a request it sends (`codec/requestValidation.ts`) and
the response a behavior builds (`engine/responseValidation.ts`). Before
#1749 the 2.x admission did not check formats either; that leniency is not
restored, so the 2.x and 1.6 inbound rules agree (review of #1780).
`packages/core/src/cp/application/engine/__tests__/formatPolicy.test.ts` pins
a malformed `date-time` or `uri` on each path.

Wording that was Ajv's and stays: `must have required property '<name>'`,
`must NOT have additional properties`, `must be equal to one of the allowed
values`.

## What the proof proves

Tests in `packages/ocpp-rpc/src/__tests__/` import only the public entries of
`ocpp-rpc` and `ocpp`:

- two in-memory endpoints exchange an OCPP 1.6J and an OCPP 2.0.1
  `BootNotification`, validated on both sides with `ocppSchemaValidator`; the CSMS
  can call the station too;
- the CALLERROR paths: `NotImplemented`, `RpcHandlerError`, `InternalError`, a
  schema violation (`FormationViolation` for 1.6, `FormatViolation` for 2.0.1, the
  package's own dialect) and
  an invalid CALLRESULT;
- a timeout on an injected fake clock, a late answer reported as unmatched, close,
  and `send` failures on both sides;
- on an OCPP 2.1 dialect, in memory: a SEND sent while a CALL is in flight and
  never answered, whatever happens to it on the other side; an inbound
  CALLRESULTERROR that leaves a pending call with the same id alone; an explicit
  `sendCallResultError` after an invalid CALLRESULT; and on 1.6 and 2.0.1, types
  5 and 6 refused on the way out and unknown on the way in;
- `webSocket.bun.test.ts` runs a `Bun.serve` CSMS and a `WebSocket` station on
  `127.0.0.1` (its own constant: core's `LOOPBACK` is out of bounds for the package)
  and exchanges a 1.6J `BootNotification` over a real socket;
- `frames.test.ts` pins the encoded bytes of all five frame types and each
  decode error.

**What it does not prove.** Nothing is installed outside the monorepo: the
package resolves through workspace links, and `packages/ocpp` is not publishable
yet. The RFC's Phase 4 box "verify consumption from an independently installed
package" stays unchecked until #1053 and
[#1063](https://github.com/shiv3/ocpp-cp-simulator/issues/1063) (standalone
station and CSMS examples installed from packed tarballs). No SOAP exchange is
covered, the 2.1 message types are exchanged in memory only, and the WebSocket
test is a test, not a transport:
it wires a raw socket to `send` / `receive` by hand.

## Test support: `ocpp-rpc/testing`

[#1086](https://github.com/shiv3/ocpp-cp-simulator/issues/1086) asked whether
socket-free OCPP-J tests need an outside harness. They do not: the package
ships its own fixtures under a test-support entry point,
`@ocpp-cp-simulator/ocpp-rpc/testing/index`
([`src/testing/index.ts`](../../packages/ocpp-rpc/src/testing/index.ts)). It has
the package's rules (no simulator domain, no `bun:` / `node:`, imports `ocpp`
only) and arms no platform timer. It is for tests; nothing in production imports
it. Whether the existing mock CSMS helpers move onto it is
[#1062](https://github.com/shiv3/ocpp-cp-simulator/issues/1062)'s question, not
decided here.

| Export                                         | What it does                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RpcLink`, `RpcLinkCloseEvent`                 | One end of a text-frame link: `send`, `onMessage`, `onClose`, `onError`, `close(code, reason)`, `isOpen`; each `on*` returns its remover                                                                                                                                                                          |
| `createMemoryLink(options)`, `MemoryLink`      | A duplex link with a `station` and a `csms` end. Frames arrive in send order per direction, in a promise job (never inside `send`); `delivery: "manual"` holds them for `flush()` / `deliverNext(from)`; `latencyMs` (a number or a function of the frame) holds them on the supplied `clock`, without overtaking |
| `MemoryLinkEnd.dropNext(n)`, `failNextSend(e)` | Lose the next frames an end sends (`send` succeeds, `link.dropped` lists them), or make the next `send` throw                                                                                                                                                                                                     |
| `MemoryLinkEnd.close`, `MemoryLink.fail(e)`    | `close` stops both ends sending, delivers what is queued, then fires `onClose` on each end with the closer's code and reason. `fail` drops the queue, calls `onError` on both ends, then `onClose` with 1006                                                                                                      |
| `createLinkedEndpoint(link, options)`          | An `RpcEndpoint` on a link end: `send` writes to it, every delivered frame goes to `receive`, a close closes the endpoint                                                                                                                                                                                         |
| `ManualClock`                                  | An `RpcClock` that moves only on `advance(ms)`, firing timers in due order                                                                                                                                                                                                                                        |
| `createMockCsms(options)`, `MockCsms`          | A scriptable CSMS on `RpcEndpoint` for 1.6, 2.0.1 and 2.1 (see below)                                                                                                                                                                                                                                             |

`MockCsms` takes `version`, `link` and optionally `answers` (by action),
`fallback`, `validate` (OCA schemas, off by default), `clock`, `callTimeoutMs`
and `messageIdPrefix` (default `csms-`). It has **no built-in OCPP behaviour**:

- `answer(action, payloadOrFunction)` answers a CALL with a fixed CALLRESULT
  payload or with what a function of the request returns; a function that throws
  `RpcHandlerError` answers with that CALLERROR. `answerError(action, code,
description)` is the shorthand. A CALL with no answer gets `fallback` if set,
  else `NotImplemented`, as `RpcEndpoint` does.
- `call(action, payload)` sends a CSMS-initiated CALL; on 2.1, `send` writes a
  SEND and `sendCallResultError` a CALLRESULTERROR. `acceptSend(action, fn)`
  takes the station's SENDs (an untaken one is still recorded, and listed in
  `problems` as `unhandled-send`; it is never answered, Part 4 §4.2.4).
  `sendRaw(text)` writes a frame as given.
- `frames` records every frame in both directions, raw and decoded;
  `calls(action?)`, `sends(action?)`, `waitForCall(action)` (each CALL once,
  already received or still to come), `problems` and `callResultErrors` read it.

```ts
const clock = new ManualClock();
const link = createMemoryLink();
const csms = createMockCsms({
  version: "2.0.1",
  link: link.csms,
  clock,
  answers: {
    BootNotification: { status: "Accepted", currentTime, interval: 300 },
  },
});
const station = createLinkedEndpoint(link.station, {
  dialect: OCPP2X_RPC_DIALECT,
  clock,
  nextMessageId: () => crypto.randomUUID(),
});
await station.call("BootNotification", boot); // resolves with the answer
link.csms.dropNext(); // the next answer is lost
const lost = station.call("Heartbeat", {});
clock.advance(30_000); // rejects with RpcTimeoutError, no real wait
```

`noAnswer(action)` records a CALL and never answers it, leaving the
station's own timeout to act.

**A WebSocket client on a link.** Code that opens its connection with the
WebSocket API takes `memoryWebSocketConstructor(accept)`: a constructor called
like the DOM client (`new C(url, protocols)`) or like Bun's
(`new C(url, { protocols, … })`, other options ignored) whose every
connection is a `LinkWebSocket` on the link end `accept({ url, protocols })`
returns (the selected subprotocol defaults to the first offered; `null`
refuses with `error`, then `close` 1006). The simulator's transport takes it
through its host seam `setOcppWebSocketConstructor`: core's
`transport/__tests__/memoryCsms.ts` (`startMemoryCsms`) runs a real
`ChargePoint` against a `MockCsms` with no `Bun.serve` and no port, and the
boot-handshake tests for 1.6, 2.0.1 and 2.1 and the unknown-action tests for
1.6 and 2.0.1, and the 2.0.1 station-initiated DataTransfer test
(`bootHandshake`, `v201BootHandshake`, `v21BootHandshake`, `unknownAction`,
`v201UnknownAction`, `v201DataTransfer`) use it with their golden snapshots
unchanged.

Tests: `src/__tests__/testing.memoryLink.test.ts`,
`src/__tests__/testing.mockCsms.test.ts` (every case on 1.6, 2.0.1 and 2.1)
and `src/__tests__/testing.linkWebSocket.test.ts`. Not covered: SOAP, and the
WebSocket handshake itself (headers, TLS, refusal status codes), which the
real-socket tests keep.

## Decisions

The RFC's six open questions, decided by the RFC's author in #1066. The
maintainer can still ask for a change on that pull request.

1. **Separate npm packages: yes, one package per module, published when it is
   mature.** The goal is to be ready to ship a module as soon as it is stable
   enough, not to publish everything at once. `ocpp` and `ocpp-rpc` come first
   (#1053), as they have no runtime dependencies beyond `ajv`. The transports
   follow once they are extracted. A single package with subpath exports was
   rejected: every consumer would install every transport's dependencies.
2. **Connection management: the toolkit owns the technical base, the product
   owns the policies.** The toolkit gives what a charging-station or CSMS product
   needs to be built: open, close, ping, and a reconnect with backoff driven by
   an injected clock. The product (here, the simulator) owns the policies: the
   `RetryBackOff*` variables, offline queues and their replay, and every fault
   simulation. Offline queues stay out of the toolkit because their semantics
   are version- and role-specific.
3. **Clients: both.** One generic `RpcEndpoint`, because CALL / CALLRESULT /
   CALLERROR are generic, plus thin typed clients per OCPP version, generated
   from the schemas next to the types (`scripts/generate-ocpp.ts`, #1074). Typing is a
   requirement: anything that knows an action name is typed per version.
4. **Smallest API: what the proof uses now, role wrappers once stable.** Today
   that is `RpcEndpoint` + a dialect + a validator + a transport that supplies
   `send` and calls `receive`, for both roles. Station and CSMS wrappers
   (connection lifecycle, boot gating, one endpoint per connection on the
   server, connection identity and authentication) come with #1063, once the
   API is stable.
5. **SOAP and JSON: a transparent transport is the target, shared handlers
   first.** The aim is that a product does not care which transport carries a
   call. In the short term SOAP and JSON share the model package and the handler
   signature (action, typed payload → typed response or error), each with its
   own transport, because SOAP pairs a request with its HTTP response rather than
   with a message id on a shared socket, and the SOAP versions (1.2, 1.5, 1.6)
   are no longer current. The SOAP extraction (#1058) evaluates whether
   `RpcEndpoint` can sit over SOAP without forcing its semantics.
6. **An independent repository: once stable.** The packages move out only after
   they are published and their API has held. Until then the simulator's
   golden-wire and e2e suites are the stack's best guard.

## Phases and issues

All are sub-issues of #978.

| Phase                   | Issue                                                                       | Work                                                                                                   |
| ----------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 1 — model package       | [#1051](https://github.com/shiv3/ocpp-cp-simulator/issues/1051)             | Closed by #1065: `scripts/fetch-ocpp-schemas.sh` writes to `packages/ocpp/vendor/`                     |
| 1 — model package       | [#1052](https://github.com/shiv3/ocpp-cp-simulator/issues/1052)             | OCA (CC BY-ND) attribution missing from the CLI and web third-party notices                            |
| 1 — model package       | #1053                                                                       | Publishable `packages/ocpp`: build, curated exports, declared ajv, tarball install check               |
| 2 — protocol primitives | done here                                                                   | `packages/ocpp-rpc`: codec, `CallWaiters`, `RpcEndpoint`, dialects, validator                          |
| 2 — protocol primitives | [#1118](https://github.com/shiv3/ocpp-cp-simulator/issues/1118)             | OCPP 2.1 SEND and CALLRESULTERROR in the codec and the endpoint; core's inline copies removed          |
| 2 — protocol primitives | #1054                                                                       | Generic correlator under `SerialCallQueueV16` / `RequestHistory`, `CallPipelineV201`, `RawFrameSender` |
| 2 — protocol primitives | #1055                                                                       | Frame-observer port replacing log-line parsing in trace                                                |
| 2 — protocol primitives | done here ([#1060](https://github.com/shiv3/ocpp-cp-simulator/issues/1060)) | Spec-conformant replies to malformed frames ([Malformed frames](#malformed-frames))                    |
| 2 — protocol primitives | [#1062](https://github.com/shiv3/ocpp-cp-simulator/issues/1062)             | Mock CSMS helpers and the `wsNetworkSim` inline CALLERROR on the ocpp-rpc codec                        |
| 2 — protocol primitives | #1059                                                                       | Inbound dispatch on ocpp-rpc handler registration (the `ocpp-toolkit` station API)                     |
| 2 — protocol primitives | #1074                                                                       | Typed per-version clients over `RpcEndpoint`, generated from the schemas (decision 3)                  |
| 3 — transports          | #1056                                                                       | Network faults as an injected link decorator; `ChargePointSocket` split                                |
| 3 — transports          | #1057                                                                       | Extract `ocpp-transport-ws`                                                                            |
| 3 — transports          | #1058                                                                       | Extract `ocpp-transport-soap`                                                                          |
| 3 — transports          | [#1061](https://github.com/shiv3/ocpp-cp-simulator/issues/1061)             | Verify the negotiated subprotocol after open (done)                                                    |
| 4 — independent use     | #1063                                                                       | Standalone station and CSMS examples from packed tarballs (blocked by #1053, #1057, #1058)             |
