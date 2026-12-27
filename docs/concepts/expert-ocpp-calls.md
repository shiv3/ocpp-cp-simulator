---
title: Expert OCPP calls
type: concept
summary: Send any station-initiated OCPP-J CALL (or, on 2.1, SEND) with an edited or default payload through the normal transport — per-version action lists, the schema check and its per-call bypass, `applyResponse`, errors, and the SOAP boundary; one API behind the console, the control plane and the `ocppCall` node.
sources:
  - packages/core/src/cp/domain/types/OcppCall.ts
  - packages/core/src/cp/domain/errors/OcppCallErrors.ts
  - packages/core/src/cp/infrastructure/transport/codec/ocppCallCatalog.ts
  - packages/core/src/cp/infrastructure/transport/codec/defaultPayload.ts
  - packages/core/src/cp/infrastructure/transport/ExpertCalls.ts
  - apps/web/src/console/pages/cp/ExpertCallPanel.tsx
  - apps/web/src/console/pages/cp/ExpertPayloadForm.tsx
  - apps/web/src/console/lib/expertForm.ts
  - packages/core/src/cp/infrastructure/transport/RawFrameSender.ts
  - packages/core/src/cp/domain/charge-point/StationMessaging.ts (sendOcppCall, sendOcppSend, sendRawFrame)
  - "issue #389"
  - "issue #393"
  - "issue #1096"
  - "issue #1097"
  - "issue #1084"
related:
  - control-plane.md
  - scenario-format.md
  - ocpp-versions-and-transports.md
  - ../entities/web-console.md
  - ../entities/mcp-endpoint.md
updated: 2026-12-27
---

# Expert OCPP calls

An expert OCPP call sends one station-initiated CALL that the operator chose —
any action the station may send on its OCPP-J version, with the payload as
edited — and returns the CSMS's answer. It exists for interoperability and
diagnostic testing: a one-off message no longer has to be modelled as a
high-level simulator action (#389).

Three surfaces use the same API, `ChargePoint.sendOcppCall`:

- the **Expert** tab of a charge point's bottom panel in the
  [web console](../entities/web-console.md);
- the `send_ocpp_call` [control-plane](control-plane.md#cp-command-methods)
  method, also a curated [MCP tool](../entities/mcp-endpoint.md) and a
  [JSON-Lines](../entities/cli.md#2-json-lines-mode) command;
- the `ocppCall` [scenario node](scenario-format.md#ocppcall-notes).

## What is sent

The CALL goes through the normal transport: the same correlation, the
`Sent:` / `Received:` log lines and therefore the
[trace export](trace-format.md#producing-records), and the
one-CALL-in-flight queue (§4.1.1; OCPP 1.6, and 2.0.1 / 2.1 since #708) and,
on 1.6, the boot gate (§4.2). The frame is
`[2, <messageId>, <action>, <payload>]`, and the answer carries it back
verbatim as `sentFrame`.

Only **station-initiated** actions of the station's own version are accepted:

- **1.6J** — Authorize, BootNotification, DataTransfer,
  DiagnosticsStatusNotification, FirmwareStatusNotification, Heartbeat,
  MeterValues, StartTransaction, StatusNotification, StopTransaction; from the
  Security Whitepaper: LogStatusNotification, SecurityEventNotification,
  SignCertificate, SignedFirmwareStatusNotification.
- **2.0.1** — Authorize, BootNotification, ClearedChargingLimit, DataTransfer,
  FirmwareStatusNotification, Get15118EVCertificate, GetCertificateStatus,
  Heartbeat, LogStatusNotification, MeterValues, NotifyChargingLimit,
  NotifyCustomerInformation, NotifyDisplayMessages, NotifyEVChargingNeeds,
  NotifyEVChargingSchedule, NotifyEvent, NotifyMonitoringReport, NotifyReport,
  PublishFirmwareStatusNotification, ReportChargingProfiles,
  ReservationStatusUpdate, SecurityEventNotification, SignCertificate,
  StatusNotification, TransactionEvent.
- **2.1** — every 2.0.1 action, plus BatterySwap, ClosePeriodicEventStream,
  GetCertificateChainStatus, NotifyDERAlarm, NotifyDERStartStop,
  NotifyPriorityCharging, NotifySettlement, OpenPeriodicEventStream,
  PullDynamicScheduleUpdate, ReportDERControl, VatNumberValidation.

The 2.1-only messages are all sent as CALLs the CSMS answers; their answers are
returned as for any expert call (and, without `applyResponse`, kept away from the
station's state). `payload` may be left out (#1097): the station then sends the
**schema-valid default payload** of the action — only the required properties, each
at its smallest valid value (the first enum value, `0` or the schema minimum, the
current time for a `date-time`) — which a test pins for every action of every
version. Edit it before sending when the CSMS under test needs real values.

A test pins these lists to the vendored request schemas and to the inbound
(CSMS → station) handlers: every request schema of a version is either one the
station answers or one it sends, DataTransfer both. 2.1's
NotifyPeriodicEventStream is an OCPP-J SEND, not a CALL: it is sent through
[`send_ocpp_send`](#send-messages-ocpp-21), not here. Any other action — a CSMS-initiated one such as `Reset`, or an unknown name —
is refused.

**SOAP** stations (OCPP 1.2, 1.5, 1.6S) are refused: their envelopes are built
per operation, so there is no path for an arbitrary action
([OCPP versions & transports](ocpp-versions-and-transports.md)).

## Schema check and the per-call bypass

The payload is checked against the version's request schema — the same check
normal traffic runs (for normal traffic it only logs a warning). A
schema-invalid payload is **refused before anything is written**, unless the
call sets `skipValidation`. With it, that one payload is sent as given and the
usual warning is logged; the check is not switched off for anything else, and
the next call — expert or normal — is checked again. The console shows the
check's result while you type and keeps **Send** disabled until the skip box is
ticked; text that is not a JSON object is never sent.

The frame of an expert call is always well-formed; only the payload may be
invalid. Malformed frames are a separate method,
[raw frames](#raw-frames-level-c-393).

## Form and JSON editing modes (console, #1084)

The console's Expert tab edits the payload in one of two modes, chosen by a
**Form / JSON** switch above the payload (JSON is the default):

- **JSON** is the text box described above.
- **Form** builds controls from the action's request schema (the vendored OCA
  schema the check runs against; `OcppCallCatalog.requestSchema`): required and
  optional fields, nested objects and arrays, enum selects, booleans,
  `date-time` text with a **Now** button, numbers, and the schema's description
  and bounds (`minimum` / `maximum`, `minLength` / `maxLength`, `minItems` /
  `maxItems`, `multipleOf`) as hints. Each field shows its path
  (`transactionInfo.transactionId`). The validator's messages are shown next to
  the field they name; the form does not validate on its own.

The **JSON text is the single source of truth**. The form reads it and, on an
edit, rewrites only that one path (the text is re-serialised with two-space
indentation); nothing else is added, pruned or normalised, and switching modes
or sending never changes the text. So:

- **Unknown fields and `customData` extras** are listed read-only as "not in the
  schema" and kept; they can be removed or edited in JSON.
- **Deliberately invalid values** stay. A value of the right shape but out of
  bounds (too long, a negative count, a malformed timestamp) is shown in its
  control with the validator's message. A value the control cannot show (a
  string where the schema wants an integer, an enum value outside the list, a
  schema shape the form does not model such as the untyped `data` of a 2.x
  DataTransfer) is shown read-only with the reason, to be edited in JSON.
- **Absent and empty differ.** An optional field that is not in the payload
  is listed among the "optional fields" as a **+ name** button; **Remove** takes a field out (also a required one, to test a
  CSMS). An empty string, `null`, `0` or `[]` stays what it is. Adding a field
  or an array item inserts the smallest schema-valid value.
- A number field keeps what you type and changes the payload only while the text
  is a number.
- If the text is not a JSON object the form is disabled with an explanation and
  the text is left untouched.

`skipValidation`, `applyResponse` and the action catalogue behave as in JSON
mode, and the same schema-invalid payload still needs the skip tick to be sent.
Limits: the form cannot represent duplicate keys or numbers beyond JSON
`number` precision (it edits the parsed value, so a re-serialisation after an
edit normalises them), and it models the schema subset the OCA files use
(local `#/definitions` refs, objects, arrays, enums, scalars) rather than JSON
Schema at large.

## The answer, and `applyResponse`

A call resolves with the CSMS's answer:

```json
{ "kind": "callResult", "messageId": "…", "sentFrame": "[2,…]", "payload": { … } }
{ "kind": "callError", "messageId": "…", "sentFrame": "[2,…]", "errorCode": "…", "errorDescription": "…", "errorDetails": { … } }
```

A CALLERROR is an answer, not a failure: provoking one is often the point of
the test.

By default the answer is **only logged and returned**: the station's state does
not change. An accepted BootNotification sent this way does not re-announce the
connectors or restart the heartbeat, a StartTransaction answer does not start a
transaction, a CALLERROR to Authorize does not deny the tag. The one exception
is a BootNotification sent while the station is not registered (no accepted
boot yet, or after a reset or a reconnect that boots again): that is the
station's registration, as when a behavior drops the station's own boot and
sends one later with `ctx.send`, so its answer counts. `applyResponse: false`
turns that off. Set
`applyResponse` to run the answer through the station's normal response
handling as well. On OCPP 1.6 the transaction handlers act on a connector:
the payload's `connectorId`, or for StopTransaction the connector whose
transaction has that `transactionId` — connector 1 when no connector matches.
An answer that arrives after the caller gave up (below) is still kept away
from that handling unless `applyResponse` was set.

## Errors

| Outcome                                                                                                 | Error                             | Control-plane code |
| ------------------------------------------------------------------------------------------------------- | --------------------------------- | ------------------ |
| SOAP station                                                                                            | `OcppCallRejectedError`           | `invalid_params`   |
| Not a station-initiated action of the version                                                           | `OcppCallRejectedError`           | `invalid_params`   |
| Schema-invalid payload without `skipValidation`                                                         | `OcppCallRejectedError`           | `invalid_params`   |
| A payload that is not a JSON object, even with `skipValidation`                                         | `OcppCallRejectedError`           | `invalid_params`   |
| OCPP 1.6 boot gate closed (BootNotification not yet Accepted)                                           | `OcppCallRejectedError`           | `invalid_params`   |
| No answer within 25 s                                                                                   | `OcppCallNoAnswerError` (timeout) | `timeout`          |
| The CALL never reached the wire (not connected, socket closed, write failed) or the socket closed first | `OcppCallNoAnswerError` (dropped) | `disconnected`     |

A refused call writes nothing. The message says why — the unsupported-action
message lists the version's actions, the invalid-payload message carries the
schema errors. The 25 s wait is kept under the Socket.IO client's 30 s RPC
timeout, so a remote caller sees this error rather than the client's generic
one. On OCPP-J the wait starts when the call is queued: a call still waiting
behind an unanswered CALL when its 25 s are up is withdrawn and never sent, so
a caller told "no answer" never sees it go out later. A dropped call is never re-queued, including on OCPP 1.6, where a normal
StartTransaction / StopTransaction / MeterValues would be kept for a retry.

## SEND messages (OCPP 2.1)

OCPP 2.1 adds the RPC framework message type **SEND**, `[6, <messageId>, <action>, <payload>]` (Part 2 FR.07):
unconfirmed, so the CSMS never answers it and the sender never knows whether it was processed. The one
station-initiated SEND the schemas define is `NotifyPeriodicEventStream` (an open periodic event stream's data,
`id`, `pending`, `basetime`, `data[{ t, v }]`). `send_ocpp_send` ([control-plane](control-plane.md#cp-command-methods)
method, [MCP tool](../entities/mcp-endpoint.md), JSON-Lines command) and the `ocppCall` scenario node with
`messageType: "send"` (#1096) send one:

- It is **refused** (`invalid_params`) on a station that is not OCPP 2.1 (`unsupported_action`), on SOAP
  (`unsupported_transport`), for an action that is not a SEND (a CALL such as `Heartbeat`: use `send_ocpp_call`), on a
  closed socket (`not_connected`), and for a schema-invalid payload unless `skipValidation` is set.
- It goes out as a raw frame (same network simulation, `Sent:` log line and open-socket rule as
  [raw frames](#raw-frames-level-c-393)), outside the 1.6 CALL queue; nothing is waited for. The result is
  `{ messageId, sentFrame }`; the message id is a fresh UUID.
- Whether the CSMS received a SEND cannot be told from the station: look at the CSMS.

## Raw frames (level C, #393)

`ChargePoint.sendRawFrame` writes one text frame to the WebSocket exactly as
given, valid OCPP-J or not: a wrong message type id, a missing or extra
element, a non-string id, invalid JSON, any text. It is its own method, never
a side effect of `skipValidation`. Surfaces: the `send_raw_frame`
[control-plane](control-plane.md#cp-command-methods) method, the same command
in JSON-Lines mode, and the `send_raw_frame`
[MCP tool](../entities/mcp-endpoint.md). The scenario format has the
[`rawFrame` node](scenario-format.md#rawframe-and-stationreboot-notes) (#1169), which records what came back for an assertion.

- **Transport.** It goes through the same network-simulation pipeline, `Sent:`
  log line and settlement as normal traffic, but **outside** the OCPP 1.6
  one-CALL-in-flight queue (§4.1.1): a frame that is not a CALL may never be
  answered, and holding the slot for it would stall normal traffic. It may
  therefore overlap an in-flight CALL. No boot gate applies.
- **Correlation, best effort.** When the frame parses as an array with a
  string at index 1, that is its `messageId`. A frame that is cut off or not JSON but starts like `[2,"id",`
  has no `messageId` in the result, yet a reply that carries that id is matched too (#1169). The reply is the first incoming
  CALLRESULT or CALLERROR with that id, or a CALLERROR with id `""` or `"-1"`
  (how a CSMS answers a frame it cannot read), arriving after the frame is
  written, within `waitMs` (default 5000, at most 25000). The wait runs from
  the moment the transport takes the frame, so a network-simulation delay
  counts against it and the call always returns under the 30 s RPC deadline;
  a frame still queued when the wait ends is written later, and nothing
  cancels it. The reply is consumed: it never reaches the station's own
  handlers. Pick an id no normal CALL uses; normal CALL ids are UUIDs.
  A CALLERROR with another id is not consumed; it is listed in `unmatched` (`{ id, code }`) of the result, present only when there was one.
- **Result.** `{ sentFrame, messageId, reply, replies, correlationToken,
closed }`: `reply` is the frame as received, or `null` when nothing matched
  in time; `replies` is every matching reply that arrived before the call
  returned (the call returns at the first reply unless `collectMs` keeps it
  listening that many more milliseconds, within `waitMs`, so a CSMS that answers
  the same id twice shows both); `correlationToken` (`raw-<n>`) is unique per
  command on the charge point and ties the result to the command (#1094); `closed` is set when
  the connection ended during the wait, at once and with its cause:
  `network` (the CSMS or the network closed it), `manual` (a disconnect),
  `internal` (a reset), `simulated` (a network-simulation drop) or
  `disposed` (the charge point was removed); else `null`. No reply and a
  close are results, not errors. A close goes through the normal close and
  reconnect path, and the next session is unaffected.
- **Refusals** (`invalid_params`): a SOAP station (`unsupported_transport`),
  and a socket that is not open (`not_connected`); nothing is written.
- **Not written** (`disconnected`): the socket stayed open but the frame was
  dropped before the wire (a full network-simulation queue, a failed write).
  It is an error, not a `closed` result, since no connection ended.
- **Observability.** The frame appears in the log as `Sent: <frame>`. The
  trace export, the scenario verification transcript and `/metrics` read
  well-formed OCPP-J arrays only and skip a malformed frame.

## CALLRESULTERROR (2.1)

OCPP 2.1 adds the RPC framework message type 5, CALLRESULTERROR (Part 2 FR.06): the answer of the caller of a CALL to a
CALLRESULT it cannot accept (one that fails the response schema). `send_call_result_error`
(`{ messageId, errorCode?, errorDescription?, errorDetails? }`; control plane, CLI JSON mode, MCP, #1095) writes
`[5, messageId, errorCode, errorDescription, errorDetails]` for the CALL `messageId` (the result of `send_ocpp_call`
carries the id); `errorCode` defaults to `FormatViolation`, any string is sent. It is a raw frame under the hood: it
goes through the same pipeline as [`send_raw_frame`](#raw-frames-level-c-393) but waits for no reply. Other versions
have no type 5: `invalid_params`. To answer a CSMS CALL with such a frame, arm a `callResultError`
[response override](call-precedence.md#response-override-modes).

## Independence from the other fault-injection features

Expert calls are outbound only. The inbound call policies, response overrides
and certificate quirks of [scenario nodes](scenario-format.md#inboundpolicy-and-certificate-quirks-notes)
(#248, #249) and [network simulation](network-simulation.md) are untouched by
them, and they apply to expert calls exactly as to any other traffic.
