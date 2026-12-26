---
title: Socket.IO control plane
type: concept
summary: The one wire contract every client of the daemon uses — `rpc` acks for commands (CP-scoped and daemon-level methods), `event` push envelopes with room-scoped subscriptions, closed error codes, zod-validated schemas.
sources:
  - packages/contracts/src/transportConfig.ts
  - "issue #609"
  - packages/contracts/src/
  - packages/contracts/src/__tests__/importBoundary.test.ts (#578)
  - apps/cli/src/server/
  - scripts/poc/README.md
related:
  - ../entities/daemon.md
  - charger-presets.md
  - ../entities/cli.md
  - ../entities/mcp-endpoint.md
  - network-simulation.md
  - power-loss.md
  - cellular-modem.md
  - log-format.md
  - state-persistence.md
  - ../analyses/rest-to-socketio-migration.md
  - ../analyses/fleet-load-and-observability-roadmap.md
  - expert-ocpp-calls.md
  - vehicle-profiles.md
  - ../entities/open-ev-directory.md
  - operational-timeline.md
  - charging-sessions.md
  - local-authorization.md
  - fleet-templates.md
updated: 2026-12-24
---

# Socket.IO control plane

Clients connect to the [daemon](../entities/daemon.md)'s HTTP origin with
Socket.IO path `/socket.io/`. Browser Remote mode, the bundled CLI client,
the [MCP endpoint](../entities/mcp-endpoint.md) (internally) and external
agents all use the same contract. The feasibility of this design on
`Bun.serve` was gated by the [socket.io-on-Bun PoC](../sources/socketio-bun-poc.md).

## RPC

All request/response control calls use the `rpc` event:

```js
socket.emit("rpc", { cpId, method, params }, (ack) => {
  // ack is { ok: true, result } or
  //        { ok: false, error: { code, message, retryAfterSeconds? } }
});
```

`cpId` is required for CP commands and omitted for daemon-level methods. CP
command method names are the JSON-mode command IDs verbatim (see
[CLI → JSON Lines mode](../entities/cli.md#2-json-lines-mode)). The daemon
dispatches them to the registry's charge points itself; the standalone
`--json` mode has its own handler for the same names.

Error codes are closed over:
`not_found`, `invalid_params`, `internal`, `connect_failed`, `unauthorized`,
`timeout`, `disconnected`, `rate_limited` and `unavailable`. An error object
may also carry `retryAfterSeconds` (with `rate_limited` only, when the
daemon's bucket or the upstream said how long to wait).

| Code             | Means                                                                                                                                                                                                                                                                             |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `not_found`      | The registry has no such charge point, or the method does not exist. A statement about the registry, never about the envelope.                                                                                                                                                    |
| `invalid_params` | The call was malformed. A CP-scoped method called without a `cpId` answers this and says so — including when the `cpId` was placed inside `params`, which is where `cp.create` wants it.                                                                                          |
| `connect_failed` | The CSMS refused or dropped the connection (#286). The message carries the close code and reason; the daemon is fine and its reconnect loop is already running.                                                                                                                   |
| `internal`       | The daemon itself failed. If you see this for a connection problem, it is a bug.                                                                                                                                                                                                  |
| `unauthorized`   | The web-console Basic Auth gate ([Access control](access-control.md)) refused the Socket.IO handshake: the client sees a `connect_error` whose message is `unauthorized`, not an `rpc` ack. An `rpc` ack carries it when the vehicle catalog refused the daemon's API key (#458). |
| `timeout`        | The 30 s deadline elapsed. The server returns it when a handler exceeds the deadline (`withRpcDeadline`), and the Socket.IO client also synthesises it when no ack arrives at all.                                                                                                |
| `disconnected`   | Socket dropped before the ack (client-side), or a dropped [`send_ocpp_call`](expert-ocpp-calls.md#errors), first `get_15118_ev_certificate` or 2.x `security_event_notification` CALL.                                                                                            |
| `rate_limited`   | The daemon's own RPC limit refused the call (per-second bucket, with `retryAfterSeconds`, or the in-flight cap), or an upstream service the daemon calls for you (the [vehicle catalog](vehicle-profiles.md), #458) refused for now.                                              |
| `unavailable`    | That upstream service is not configured, unreachable, failed or answered nonsense (#458). The daemon is fine.                                                                                                                                                                     |

A scenario control (`stop_scenario`, `step_scenario`, the wait controls)
aimed at an unknown scenario, or at one that is not running, not parked on a
wait, or not loaded on that connector — or an extension of a wait that has no
timeout — answers
`invalid_params` with the reason (#240). It used to answer `internal`.

The protocol schemas live in `packages/contracts/src/` and are validated with `zod`.
`packages/contracts/src/` imports nothing from `packages/core/src/cp/` or any other part of the
repository (third-party packages only), at runtime or type-only, so it can
become a standalone package that the charge-point core depends on and never
the reverse (#578). The vocabularies the schemas share with the charge point
(connector statuses, transaction reasons, authorization statuses, timeline
kinds, scenario verdicts, the vehicle profile data model, `idTokenKey`, the
text redactor) are defined there; the `packages/core/src/cp` modules that used to define
them re-export them under their old paths.
`packages/contracts/src/__tests__/importBoundary.test.ts` fails on any new import from
outside `packages/contracts/src/`.
On the daemon, Socket.IO and MCP parse a method's params once, against its
`METHODS` schema, and the handler receives the parsed value, typed from that
schema (#383). A key the schema does not declare is refused with
`invalid_params`, and the message names it: `unknown param "tagid"`, or
`unknown params "a", "settings.b"` for several (a nested key is named with
its path). JSON Lines refuses the same keys for the command of the same name.
A misspelled optional field used to be dropped and the call went ahead without
it. A request that needs the old behaviour adds `"$lenient": true` to its
params: the unknown keys are then dropped as before, and the flag itself never
reaches the handler. Objects whose schema allows extra keys (free-form
`settings`, `config`, `labels` and payload objects) are not checked inside. A
`cpId` inside `params` of a method that does not take one is refused the same
way, with a hint that it belongs beside `method`. A handler no longer re-checks the params the schema describes: the
rules it used to repeat — a connector status or mode outside its vocabulary,
an unparseable timestamp, an empty string where a name is expected (`cpId`,
`tagId`, `vendorId`, `messageId`, `type`, `techInfo`, `csr`, `templateId`,
`scenarioId`, `runId`, `run_scenario_file`'s `file`), a `load_scenario`
naming neither `file` nor `scenario` — are the schema's, and a params refusal is
`invalid_params`, never `internal`. Checks that need more than the params
still run after the schema, and answer `invalid_params` too: `cp.create`'s
OCPP version, URL scheme and SOAP callback rules, the merged blueprint block
of `cp.create_many`, a `load_scenario` file that is not a scenario
definition, and the scope of `events.subscribe`.

Runtime packages for this control plane are `socket.io`,
`@socket.io/bun-engine`, `socket.io-client`, and `zod`.

Rate limiting: a token bucket (100 calls/s refill, 64 in-flight) and a
30-second per-call deadline apply to every RPC (the MCP endpoint has its own
bucket with the same numbers). A call refused by the bucket or the in-flight
cap answers `rate_limited`; the bucket adds `retryAfterSeconds` (older
versions answered `invalid_params` for both).

### CP command methods

| Method                            | Params                                                                                                                                                                                                                                                                                                 | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connect`                         | `{}`                                                                                                                                                                                                                                                                                                   | Connect to the CSMS. **Resolves when the socket opens and rejects on the first close**, with `connect_failed` carrying the close code and reason. It is not fire-and-forget, and it is not the whole story either: after a rejection the reconnect loop keeps trying, so a caller that cares about eventual success watches the `connected` event rather than re-calling. A refused upgrade also logs the HTTP status the CSMS answered with ([Security profiles](security-profiles.md), #288).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `disconnect`                      | `{ "stopTransactions"?: boolean, "reason"?: string }`                                                                                                                                                                                                                                                  | Disconnect from the CSMS. With `stopTransactions: true` the running transactions are stopped first and their answers waited for: see [Stopping transactions on close](#stopping-transactions-on-close). Default: they stay open and nothing is sent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `status`                          | `{}`                                                                                                                                                                                                                                                                                                   | Returns the redacted CP status snapshot.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `reset`                           | `{}`                                                                                                                                                                                                                                                                                                   | Reset the simulated CP the way an inbound `Reset` does: drain and drop the WebSocket, clear per-connection state (response overrides, timers, outbox), then reconnect; SOAP CPs fall back to disconnect + connect.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `heartbeat`                       | `{}`                                                                                                                                                                                                                                                                                                   | Send one Heartbeat.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `start_heartbeat`                 | `{ "interval": number }`                                                                                                                                                                                                                                                                               | Start periodic Heartbeat in seconds.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `stop_heartbeat`                  | `{}`                                                                                                                                                                                                                                                                                                   | Stop periodic Heartbeat.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `start_transaction`               | `{ "connector": number, "tagId"?: string, "triggerReason"?: string, "chargingState"?: string, "idTokenType"?: string }`                                                                                                                                                                                | `connector` must be `>= 1`. `tagId` is optional since #299 — omitted, the charge point draws from its [idTag pool](#idtag-pool). `triggerReason` / `chargingState` (#335) shape the OCPP 2.x `TransactionEvent(Started)` — see [Transaction event parameters](#transaction-event-parameters); `idTokenType` (#599) is the `IdToken.type` of the transaction's Authorize and TransactionEvents, default `ISO14443`; all ignored on 1.6. The result is `{ started, denialStatus?, refusal? }`, see [A start that waits for its authorization](charging-sessions.md#a-start-that-waits-for-its-authorization).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `stop_transaction`                | `{ "connector": number, "reason"?: string, "triggerReason"?: string }`                                                                                                                                                                                                                                 | `connector` must be `>= 1`. `reason` (#335) is one of the 1.6 `StopTransaction.req` or the 2.0.1 `stoppedReason` values, `triggerReason` the 2.x `TransactionEvent(Ended)` trigger — see [Transaction event parameters](#transaction-event-parameters).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `transaction_event`               | `{ "connector": number, "triggerReason": string, "chargingState"?: string, "meterValues"?: boolean, "context"?: string }`                                                                                                                                                                              | OCPP 2.x only (#335): a driven `TransactionEvent(Updated)` on the running transaction. On 1.6 the charge point logs a warning and sends nothing. See [Transaction event parameters](#transaction-event-parameters).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `authorize`                       | `{ "tagId"?: string, "idTokenType"?: string }`                                                                                                                                                                                                                                                         | Send Authorize. `tagId` is optional since #299 — see [idTag pool](#idtag-pool). `idTokenType` (#599) is the 2.x `IdToken.type`, default `ISO14443`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `diagnostics_status_notification` | `{ "status": DiagnosticsStatus }`                                                                                                                                                                                                                                                                      | Send `DiagnosticsStatusNotification.req` (1.6; a 2.0.1 station logs a warning instead). `status` is one of the four 1.6 values; since #377 anything else is `invalid_params` (it used to be sent as given).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `firmware_status_notification`    | `{ "status": FirmwareStatus, "requestId"?: number }`                                                                                                                                                                                                                                                   | Send `FirmwareStatusNotification.req`. On 2.0.1 — and on 2.1, whose inbound registry and outbound handler are the 2.0.1 ones — the station **accepts** `UpdateFirmware` (it used to answer `Rejected`) and remembers its `requestId`; a report sent without one carries that id (except `Idle`, which carries none unless given explicitly: it names no update, L01), an explicit one wins, and the status set is the full 2.0.1 `FirmwareStatusEnumType` (#345). Nothing is downloaded and, unlike 1.6, the 2.0.1 station does not walk the status machine on its own — the driver sends each report. On 1.6 `requestId` is dropped (the request has no such field) and the seven 1.6 statuses apply.                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `log_status_notification`         | `{ "status": UploadLogStatus, "requestId"?: number }`                                                                                                                                                                                                                                                  | Send `LogStatusNotification.req` (1.6 Security Whitepaper / 2.0.1 N01). On 2.0.1 the station **accepts** `GetLog` with a `filename` and remembers its `requestId`, used when the command gives none (except `Idle`, which carries none unless given explicitly, N01.FR.13); nothing is really uploaded (#345). Since #601 the station also sends `Uploading` and `Uploaded` itself after an accepted `GetLog` (a command-driven notification comes on top; `default.logs` with `auto: false` silences the automatic ones). Both reports are remembered as the last status sent, which a `TriggerMessage` for the same message repeats (#596). `PublishFirmware` stays refused with `reasonCode: NotLocalController` — the station is not a Local Controller, so `PublishFirmwareStatusNotification` is never sent.                                                                                                                                                                                                                                                                                                                                            |
| `update_connector_status`         | `{ "connector": number, "status": OCPPStatus, "errorCode"?, "info"?, "vendorErrorCode"?, "vendorId"?: string, "timestamp"?: string, "suppressChargingStateTransactionEvent"?, "allowInvalidTransition"?: boolean }`                                                                                    | Only this connector-taking method accepts connector `0`. `status` is one of `Available`, `Preparing`, `Charging`, `SuspendedEVSE`, `SuspendedEV`, `Finishing`, `Reserved`, `Unavailable`, `Faulted`; `timestamp` must be a date string. Since #383 anything else is `invalid_params` (it used to be `internal`). `allowInvalidTransition: true` sends the status even when the charge point's [capability profile](call-precedence.md#status-transitions-statustransitions) enforces the OCPP 1.6 §4.9 transition table (#618); it does not count as a StatusNotification field.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `ev_disconnected`                 | `{ "connector": number }`                                                                                                                                                                                                                                                                              | The EV side of the cable was unplugged (#488, #453). With a running transaction `StopTransactionOnEVSideDisconnect` stops it (`EVDisconnected`) or keeps it as `SuspendedEV`; without one a `Preparing` or `Finishing` connector goes `Available` (an `Unavailable`, `Faulted` or `Reserved` one keeps its status). See [EV-side disconnect](charging-sessions.md#ev-side-disconnect-and-connection-loss).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `ev_plug_in`                      | `{ "connector": number }`                                                                                                                                                                                                                                                                              | A cable was plugged into the EV side (#453). An idle `Available` connector with no transaction reports `Preparing` (2.x `Occupied`); a transaction an EV-side disconnect suspended resumes `Charging` (#846); in any other state (another transaction, `Unavailable`, `Faulted`, `Reserved`, no power) the cable is recorded and the status stays. Idempotent. See [EV and cable model](charging-sessions.md#ev-and-cable-model).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `ev_ready`                        | `{ "connector": number, "ready": boolean }`                                                                                                                                                                                                                                                            | The EV asks for energy or stops asking (#453). With a running transaction `false` suspends it (`SuspendedEV`, the energy register stops) and `true` resumes `Charging`; without one the readiness is only recorded. Fails when no cable is plugged in. See [EV and cable model](charging-sessions.md#ev-and-cable-model).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `set_meter_value`                 | `{ "connector": number, "value": number }`                                                                                                                                                                                                                                                             | `value` is Wh and must be a non-negative integer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `send_meter_value`                | `{ "connector": number, "context"?: string }`                                                                                                                                                                                                                                                          | Send current meter value to the CSMS. `context` (#335) is the `ReadingContext` the sampled values carry (default `Sample.Periodic`); on 2.x it is now emitted as `sampledValue.context`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `remove_connector`                | `{ "connector": number }`                                                                                                                                                                                                                                                                              | Remove a connector from the simulated CP. The 1.6 `NumberOfConnectors` key follows the new count.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `set_ev_settings`                 | `{ "connector": number, "settings": object }`                                                                                                                                                                                                                                                          | Store EV settings for a connector, as a merge patch (#458): an absent key keeps its value, `null` removes an optional key (a vehicle without a curve or an electrical model replacing one that has them). `null` on `modelName`, `batteryCapacityKwh`, `maxChargingPowerKw`, `initialSoc` or `targetSoc` is `invalid_params` and nothing is applied. A `null` is never read back.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `get_ev_settings`                 | `{ "connector": number }`                                                                                                                                                                                                                                                                              | Return EV settings for a connector.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `set_auto_meter_config`           | `{ "connector": number, "config": object }`                                                                                                                                                                                                                                                            | Configure automatic meter values.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `get_auto_meter_config`           | `{ "connector": number }`                                                                                                                                                                                                                                                                              | Return automatic meter-value config.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `set_auto_traffic_config`         | `{ "connector": number, "config": object }`                                                                                                                                                                                                                                                            | Configure seeded background traffic — see [Background traffic](#background-traffic).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `get_auto_traffic_config`         | `{ "connector": number }`                                                                                                                                                                                                                                                                              | Return the background-traffic config.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `set_auto_reset_to_available`     | `{ "connector": number, "enabled": boolean }`                                                                                                                                                                                                                                                          | Toggle auto-reset to Available.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `set_mode`                        | `{ "connector": number, "mode": "manual" \| "scenario" }`                                                                                                                                                                                                                                              | Set connector mode. Another mode is `invalid_params` since #383 (it used to be `internal`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `set_soc`                         | `{ "connector": number, "soc": number \| null }`                                                                                                                                                                                                                                                       | Set or clear SoC.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `set_soc_meter_sync`              | `{ "connector": number, "enabled": boolean }`                                                                                                                                                                                                                                                          | Toggle SoC-to-meter synchronization.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `get_charging_profiles`           | `{ "connector": number }`                                                                                                                                                                                                                                                                              | Return active charging profiles.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `get_state_history`               | `{ "options"?: object }`                                                                                                                                                                                                                                                                               | Return state history for the CP.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `security_event_notification`     | `{ "type": string, "techInfo"?: string }` (≤ 50 / ≤ 255 chars)                                                                                                                                                                                                                                         | Send SecurityEventNotification: 1.6 whitepaper, 2.x A04 (#537); SOAP logs it only. On 2.x, success means written, not answered (or queued, for a critical event sent offline, A04.FR.02), and a dropped CALL is `disconnected`; 1.6 succeeds once queued ([Security profiles](security-profiles.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `sign_certificate`                | `{ "csr"?: string }` (≤ 5500 chars)                                                                                                                                                                                                                                                                    | Send SignCertificate ([Security profiles](security-profiles.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `get_15118_ev_certificate`        | `{ "iso15118SchemaVersion", "action", "exiRequest", "maximumContractCertificateChains"?, "prioritizedEMAIDs"? }`                                                                                                                                                                                       | 2.0.1 / 2.1 only (#537): relay an EV's base64 EXI certificate request with Get15118EVCertificate (M01 / M02); the result is `{ responses, callError?, noAnswer? }`, the CSMS answers ([Security profiles](security-profiles.md#get15118evcertificate-relay)). 1.6 and SOAP: `invalid_params`; no answer: `timeout` / `disconnected`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `list_scenario_templates`         | `{}`                                                                                                                                                                                                                                                                                                   | List built-in [scenario templates](../entities/scenario-templates.md). Each entry: `id`, `name`, `description`, `targetType`, `ocppVersions`, `csmsExpectations` (the CSMS calls to send, answers to give and simulator steps — see [CSMS expectations](scenario-format.md#csms-expectations-schema-112)) and `assertions` (id, type, description).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `load_scenario_template`          | `{ "connector": number, "templateId": string, "evSettings"?: object }`                                                                                                                                                                                                                                 | Load a built-in template under the stable id `<templateId>-c<connector>`: loading it again replaces that instance and discards its in-flight run (#338).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `load_scenario`                   | `{ "connector": number, "file"?: string, "scenario"?: object }`                                                                                                                                                                                                                                        | Load a scenario from a file path or inline definition. An inline definition missing `id`, `name`, `targetType`, `nodes` or `edges` is rejected with `invalid_params`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `list_scenarios`                  | `{ "connector": number }`                                                                                                                                                                                                                                                                              | List loaded scenarios: `{ scenarioId, name, active, state, mode }`. `state` / `mode` mirror `scenario_status` and are `null` for a scenario that has never run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `run_scenario`                    | `{ "connector": number, "scenarioId": string, "strict"?: boolean, "awaitArmed"?: boolean }`                                                                                                                                                                                                            | Run a loaded scenario. `awaitArmed: true` holds the answer until the run has parked on its first expectation (for example a RemoteStartTransaction trigger) or ended without parking, so a caller that fires the CSMS-initiated call right after knows the scenario is listening. `strict` promotes warning-severity assertions to failures ([Scenario format → Severity](scenario-format.md#severity-conformance-vs-compatibility)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `run_scenario_file`               | `{ "connector": number, "file": string, "strict"?: boolean }`                                                                                                                                                                                                                                          | Load a scenario file and run it **with the options given**. The connector's auto-start gate is suppressed for this load, so `strict` always reaches the run this call starts; an id that was already running before the call is an error, never a silent success (#314).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `run_scenario_template`           | `{ "connector": number, "templateId": string, "evSettings"?: object, "strict"?: boolean, "once"?: boolean, "maxDurationSeconds"?: number }`                                                                                                                                                            | Load and run a built-in template. The load keeps the connector's auto-start gate out of the way and the explicit start carries `strict`, so a connect-triggered template on an Available charge point no longer fails with "already running" (#318). By default the instance stays enabled and **re-arms on every connect** ([#253](scenario-format.md#start-notes-triggeron-connect-fires-on-_every_-connect)); `once: true` loads it disabled, so the run this call makes is its only one (#352). `maxDurationSeconds` overrides the template's own bound (schema 1.13; `0` removes it): the run then ends normally at that station-clock time with `endedBy: "maxDuration"` and its assertions are evaluated. The answer is `{ scenarioId }` with the **instance id** `<templateId>-c<connector>` (one stable instance per template and connector; loading the template again replaces it). Every command that takes a `scenarioId` also accepts the **template id** when no scenario has that id, resolved against the `connector` of the call (`scenario_status`, `scenario_report`, `get_scenario`, `run_scenario`, `stop_scenario`, `scenario_reset`). |
| `scenario_status`                 | `{ "connector": number, "scenarioId": string }`                                                                                                                                                                                                                                                        | Return scenario execution status: the live context while a run is in flight, otherwise the **terminal** state (`completed` / `error`) and `runId` of the last run, until the scenario is removed. `null` only for a scenarioId with no run on record — which is how a poller tells "unknown scenario" from "already finished". While a run is parked, `waitDeadlineAt` (epoch ms; `null` without a timeout) is when the wait times out — it moves when the wait is extended or retried (#240). `transactionId` is the transaction running on the connector (OCPP 1.6: the CSMS's integer id; 2.x: the charge point's transaction UUID), else the last one the run started, else `null`; `transactionIds` lists every transaction the run has seen start, in order (also in the `scenario_report`). `endedBy: "maxDuration"` marks a run ended by its scenario's `maxDurationSeconds`.                                                                                                                                                                                                                                                                         |
| `scenario_report`                 | `{ "connector": number, "scenarioId": string, "runId"?: string, "format"?: "json" \| "junit" }`                                                                                                                                                                                                        | Machine-readable verdict of a finished run (`verdict`, `conformanceVerdict`, `compatibilityVerdict`, `assertions[]` with `frameRefs`, `transcript`, `interventions` (#240), `responseValidation` (#1167: the CSMS answers that break the protocol, [information only by default](scenario-format.md#csms-answers-are-checked-1167)), `simulatorVersion`). Used by the [Testcontainers harness](../sources/testcontainers-java-readme.md). Reads the [run history](#scenario-run-history) (#388): `runId` can be any recorded run of the charge point, and with `--state-db` a report survives a daemon restart. `format` other than `json` or `junit` is rejected with an error ("format must be one of: json, junit"), never answered with JSON. The JUnit text is redacted with the secrets of the charge point the report is about only (and those are dropped when it is removed).                                                                                                                                                                                                                                                                        |
| `get_scenario`                    | `{ "connector": number, "scenarioId": string }`                                                                                                                                                                                                                                                        | Return a loaded scenario definition.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `stop_scenario`                   | `{ "connector": number, "scenarioId": string }`                                                                                                                                                                                                                                                        | Stop one scenario.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `step_scenario`                   | `{ "connector": number, "scenarioId": string, "force"?: boolean }`                                                                                                                                                                                                                                     | Step a scenario.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `extend_scenario_wait`            | `{ "connector": number, "scenarioId": string, "seconds": number }`                                                                                                                                                                                                                                     | Push the timeout of the wait the run is parked on back by `seconds` (1–3600) (#240). JSON-Lines mode holds the same bound. See [Controls on a parked wait](scenario-format.md#controls-on-a-parked-wait).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `retry_scenario_wait`             | `{ "connector": number, "scenarioId": string }`                                                                                                                                                                                                                                                        | Withdraw the parked wait and arm it again with its full timeout (#240).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `continue_scenario_wait`          | `{ "connector": number, "scenarioId": string }`                                                                                                                                                                                                                                                        | Move past the parked wait without the awaited event (#240): nothing is captured from it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `scenario_reset`                  | `{ "connector": number, "scenarioId": string }`                                                                                                                                                                                                                                                        | Stop the scenario, return the connector to `Available` (emitting the StatusNotification so a CSMS stays in sync) and drop the persisted scenario position.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `stop_all_scenarios`              | `{ "connector": number }`                                                                                                                                                                                                                                                                              | Stop every scenario on a connector.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `remove_scenario`                 | `{ "connector": number, "scenarioId": string }`                                                                                                                                                                                                                                                        | Remove a loaded scenario.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `data_transfer`                   | `{ "vendorId": string, "messageId"?: string, "data"?: string \| object }`                                                                                                                                                                                                                              | Send a station-initiated `DataTransfer.req` and **return the CSMS's answer** `{ "status", "data"? }` as the result (#348). `data` is a string, or an object: passed through on 2.0.1, JSON-encoded on 1.6 and 1.6S (whose `data` is a string). A string is capped at 65,536 characters and an object at 65,536 characters once serialized — the same bounds in JSON-Lines mode; a string made of characters JSON escapes counts at its own length (#382). Rejects on CALLERROR, when the CALL is dropped (boot gate, socket closed, OCPP 1.2, which has no DataTransfer, and the simulator's 1.5 SOAP dialect, which does not send it), or after 25 s without an answer. Reachable over MCP through `call_method`.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `send_ocpp_call`                  | `{ "action": string, "payload"?: object, "skipValidation"?: boolean, "applyResponse"?: boolean }`                                                                                                                                                                                                      | Send any station-initiated OCPP-J CALL with the payload as given and **return the CSMS's answer** — `{ "kind": "callResult", "payload" }` or `{ "kind": "callError", "errorCode", "errorDescription", "errorDetails" }`, each with `messageId` and the `sentFrame` as written (#389). The payload must pass the OCPP schema unless `skipValidation`; the answer changes the CP's state only with `applyResponse`. A refused call (SOAP CP, action the CP does not send, invalid payload, boot gate) is `invalid_params`; no answer in 25 s is `timeout`, a dropped CALL `disconnected`. See [Expert OCPP calls](expert-ocpp-calls.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `send_ocpp_send`                  | `{ "action": string, "payload"?: object, "skipValidation"?: boolean }`                                                                                                                                                                                                                                 | Send an OCPP 2.1 **SEND** (RPC message type 6, Part 2 FR.07): `[6, messageId, action, payload]`, an unconfirmed message the CSMS never answers. The one SEND action is `NotifyPeriodicEventStream`. `payload` is schema-checked unless `skipValidation`; left out it is the schema-valid default. Returns `{ messageId, sentFrame }` once the frame is written. `invalid_params`: not a 2.1 station, not a SEND action, a schema-invalid payload, a closed socket, SOAP (#1096). See [Expert OCPP calls](expert-ocpp-calls.md#send-messages-ocpp-21).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `send_raw_frame`                  | `{ "frame": string, "waitMs"?: number, "collectMs"?: number }`                                                                                                                                                                                                                                         | Write one text frame to the WebSocket **as given**, valid OCPP-J or not, outside the 1.6 serial CALL queue, and return `{ sentFrame, messageId, reply, replies, correlationToken, closed }`: the CALLRESULT / CALLERROR with the frame's id, or a CALLERROR with id `""` / `"-1"`, within `waitMs` (default 5000, at most 25000), else `reply` null. `collectMs` (default 0, at most 25000) keeps listening after the first reply so duplicates land in `replies`; `correlationToken` is `raw-<n>`; `closed` is the close cause when the socket closed, else `null` (#393). A SOAP CP or a closed socket is `invalid_params`. See [Expert OCPP calls → Raw frames](expert-ocpp-calls.md#raw-frames-level-c-393).                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `wait_for`                        | `{ "event"?: string, "match"?: object, "scenario"?: { "connector": number, "scenarioId": string, "state": string }, "timeoutMs"?: number }`                                                                                                                                                            | Blocks until a CLI event (`event`, narrowed by `match`: shallow, deep-equal per key; only events arriving after the call count) or a scenario state (`scenario`; true at once if it already holds) occurs. Exactly one of `event` / `scenario`. `timeoutMs` default 20000, at most 25000 (an RPC is answered within 30 s: repeat to wait longer). Result `{ matched, timedOut, event?, data?, timestamp?, scenarioStatus? }`; a timeout is a result, not an error (#1090)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `wait_quiet`                      | `{ "quietMs"?: number, "timeoutMs"?: number }`                                                                                                                                                                                                                                                         | Resolves when every CALL the station sent has been answered and no frame crossed the socket for `quietMs` (default 250); `timeoutMs` default 10000, at most 25000. Result `{ quiet, reason: "quiet" \| "timeout" \| "offline" \| "virtual_clock", outstandingCalls }`. The same wait a scenario run does before it ends (#1077, #1091)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `set_response_override`           | `{ "action": string, "mode": "status" \| "callError" \| "callResult" \| "raw" \| "callResultError" \| "delay" \| "noAnswer", "status"?, "errorCode"?, "errorDescription"?, "errorDetails"?: object, "payload"?: any, "frame"?: string, "delayMs"?: number, "times"?: number, "persistent"?: boolean }` | Control what the station answers a CSMS CALL of `action` with, instead of its engine's answer (#1095): the same override as the [`responseOverride` node](scenario-format.md#responseoverride-notes), at step 2 of [who answers an inbound CALL](call-precedence.md). `mode`: `status` answers `{ status }`; `callError` a CALLERROR (`errorCode` required, description default empty, details default `{}`); `callResult` a CALLRESULT with `payload` as given, schema-valid or not; `raw` writes `frame` as given; `callResultError` an OCPP 2.1 CALLRESULTERROR (type 5) frame with the CALL's id; `delay` the engine's own answer `delayMs` (0–600000) late; `noAnswer` leaves the CALL unanswered. `delayMs` also holds back the answer of any other mode but `noAnswer`. Fires for the next `times` CALLs (default 1) or, with `persistent`, every one until cleared; one override per action, arming again replaces it. A mode missing its field is `invalid_params`. Returns `{ action, mode }`.                                                                                                                                                      |
| `clear_response_overrides`        | `{ "action"?: string }`                                                                                                                                                                                                                                                                                | Drop the armed response overrides, or only the one for `action` (under either action spelling on 2.x). Returns `{ cleared }`, how many were dropped (#1095). A `reset` drops them all too.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `send_call_result_error`          | `{ "messageId": string, "errorCode"?: string, "errorDescription"?: string, "errorDetails"?: object }`                                                                                                                                                                                                  | Send an OCPP 2.1 CALLRESULTERROR (RPC message type 5, Part 2 FR.06): `[5, messageId, errorCode, errorDescription, errorDetails]` for the CALL the CSMS answered with a CALLRESULT the station will not accept (a `send_ocpp_call` result carries the id). `errorCode` defaults to `FormatViolation`. 2.1 stations only (`invalid_params` otherwise); nothing is awaited. Returns `{ sentFrame, messageId }` (#1095).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `get_auth_cache`                  | `{}`                                                                                                                                                                                                                                                                                                   | Return the CP's Authorization Cache: `{ "enabled", "entries": [{ "idToken", "status", "expiresAt"?, "parentId"?, "insertedAt", "updatedAt" }] }`, times as ISO strings (#452). See [Local authorization](local-authorization.md#control-plane-seam).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `seed_auth_cache`                 | `{ "entries": [{ "idToken": string, "status": string, "expiresAt"?: string, "parentId"?: string }] }`                                                                                                                                                                                                  | Write cache entries as if the CSMS had answered them, whatever the cache switch says; nothing goes on the wire. Returns `{ "seeded" }`. 1–1,000 entries, each `idToken` once (case-insensitive); `idToken` and `parentId` up to 20 characters on 1.x, 36 on 2.0.1, 255 on 2.1; `status` a 1.6 or 2.x authorization status; `expiresAt` an ISO date-time with `Z` or an offset. One invalid entry is `invalid_params` and writes nothing (#452).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `clear_auth_cache`                | `{}`                                                                                                                                                                                                                                                                                                   | Empty the CP's Authorization Cache whatever its switch says; nothing goes on the wire (a CSMS ClearCache follows the OCPP rules instead). Returns `{ "cleared" }`, `false` when the stored copy could not be cleared (#452).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

> Scenario definitions (the `scenario` param above, and the file read by
> `load_scenario`'s `file` param / `run_scenario_file`) follow
> [Scenario format](scenario-format.md) and its published
> [JSON Schema](../../packages/core/schema/scenario.schema.json). Validation against that
> schema is advisory — a mismatch is logged, not rejected — with one exception:
> `id`, `nodes` and `edges` are a hard gate, because the runtime keys on them.
> Without `id` a definition used to load "successfully" and then be neither
> runnable nor removable. A file _without_ `name` / `targetType` (absent or
> `null`) loads with the id and `"connector"` filled in (logged, `--watch`
> reloads included), as the web console's import does. One that has them but
> wrong — a non-string `name`, a `targetType` other than `"chargePoint"` /
> `"connector"` — is still refused, with the daemon's old message
> (`scenario "targetType" must be one of …`); the browser loads it as written,
> with a warning. The inline `scenario` object still needs both, by its wire
> schema. See
> [Validating a scenario file](scenario-format.md#validating-a-scenario-file).

> `run_scenario` also takes `"awaitArmed": true`: the call then answers once the
> run has parked on a wait node (its state is `waiting`) or has ended without
> parking (`completed`, `error`, or stopped). "Armed" means the first wait of
> any kind is listening, not a particular one: in a scenario whose first wait
> is a `statusTrigger`, or with parallel branches, the `csmsCallTrigger` you
> mean to hit may not be listening yet; check `scenario_status`'s `expectation`
> before sending. A wait whose `hook` waits for station state first
> (`onHookReady`) attaches its listener after that state arrives.

> The exact zod schema of every method is retrievable at runtime through the MCP `list_methods`
> tool ([MCP endpoint](../entities/mcp-endpoint.md#generic-escape-hatch)) or
> by reading `packages/contracts/src/`.

#### `cp.create` parameters

The full set, shared by `cp.create` and `cp.update`, by `cp.create_many` (which
drops `cpId` and adds the batch fields), and — since #284 — by the MCP
`cp_create` / `cp_create_many` tools, which derive their input schemas from this
one rather than restating a subset.

| Field                                             | Type                                                                                                                                                                          | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cpId`                                            | string, **required**                                                                                                                                                          | Charge point identifier, at most 256 characters (the cap of the RPC envelope and of CP events; a longer id is refused with `invalid_params`). The subscription scope names `*`, `registry`, `config`, `scenario-definitions`, `file-reload` and the web console's `__library__` are reserved: `cp.create` answers `invalid_params` for them, since a charge point's events share the room of its id. A rename (`ChangeConfiguration` of `ChargePointIdentity`) onto one of them answers `Rejected`. A stored station under such an id keeps working.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `idTagPool`                                       | object                                                                                                                                                                        | Tags this CP draws from when a call names none — see [idTag pool](#idtag-pool).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `wsUrl`                                           | string \| string[], **required**                                                                                                                                              | CSMS endpoint. `ws(s)://` for OCPP-J, `http(s)://` for the SOAP versions. OCPP-J may pass several — see [Multiple supervision URLs](#multiple-supervision-urls).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `urlDistribution`                                 | string                                                                                                                                                                        | `round-robin` (default), `random`, `cp-affinity`. Only meaningful with several URLs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `ocppVersion`                                     | string                                                                                                                                                                        | `OCPP-1.6J` (default), `OCPP-2.0.1`, `OCPP-2.1`, `OCPP-1.2`, `OCPP-1.5`, `OCPP-1.6S`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `connectors`, `vendor`, `model`                   | number, string, string                                                                                                                                                        | Connector count and BootNotification identity.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `basicAuth`                                       | `{ username, password }` or `null`                                                                                                                                            | Legacy Basic Auth. Prefer `securityProfile` + `authorizationKey` for OCPP 1.6.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `bootNotification`                                | object                                                                                                                                                                        | Overrides for the BootNotification payload.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `centralSystemUrl`, `soapPath`, `soapCallbackUrl` | string                                                                                                                                                                        | SOAP only. `soapCallbackUrl` may be omitted when `server.info` reports a `soap.publicBaseUrl`: the daemon derives it and marks the CP's config `soapCallbackUrlDerived`. See [OCPP versions & transports](ocpp-versions-and-transports.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `securityProfile`, `authorizationKey`, `cpoName`  | `0`–`3`, string, string                                                                                                                                                       | OCPP 1.6 security profiles. See [Security profiles](security-profiles.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `txUpdatedMeterValues`                            | boolean                                                                                                                                                                       | OCPP 2.x: scheduler samples during a transaction ride `TransactionEvent(Updated)` (#347). Default `true` since #551 (a wire-behaviour change); `false` restores the standalone `MeterValues`. `cp.update` without it keeps it. See [Transaction event parameters](#transaction-event-parameters).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `capabilityProfile`                               | `{ disabledActions?, triggerMessageTargets?, disabledActionErrorCode?, statusTransitions? }`                                                                                  | Static capability profile (#618): `disabledActions` lists CSMS→CP actions the station does not implement (a CALL gets CALLERROR `NotImplemented`, or `NotSupported` with `disabledActionErrorCode: "NotSupported"`); `triggerMessageTargets` limits what `TriggerMessage` / `ExtendedTriggerMessage` may request (any other target: status `NotImplemented`; `[]` supports none); `statusTransitions` (`warn` default, `enforce`; 1.6J only) keeps a status change outside the OCPP 1.6 §4.9 table off the wire. A value outside either enum is `invalid_params`. A blueprint's `params` carry it too. `cp.update` without it keeps the current profile; omitted entirely means current behavior. See [Capability profile](call-precedence.md#capability-profile).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `chargerCapabilities`                             | `{ connectors: [{ connectorId, maxDeliveryPowerW, dcEfficiency?, meter? }], mainMeter?, powerSharing?, displayMessages?, externalLimits?, csmsUrlChange?, networkFailover? }` | What the charger hardware delivers per connector, in watts (#327), with the optional opt-in [meter realism](meter-realism.md) of a connector (`meter`: seeded fluctuation, ramp-up, per-phase detail, export, SampledValue overrides; #614–#616) and the station main meter on connector 0 / EVSE 0 (`mainMeter`, #617), plus the station power budget shared between connectors (`powerSharing`) and a DC connector's `dcEfficiency` ([Power sharing](power-sharing.md), #608), and OCPP 2.x `displayMessages: {}`, which gives the station a display for [display messages](display-messages.md) (absent: `SetDisplayMessage` is `Rejected`), and OCPP 2.x `externalLimits: {}`, which publishes the `SmartChargingCtrlr` switches that make the station report external limits (absent: the variables do not exist and nothing is reported), and `csmsUrlChange: {}` for a daemon-hosted OCPP 1.6J station, which gives it the `SimCsmsUrl` keys of [moving to another central system](ocpp-versions-and-transports.md) (absent: it has none), and OCPP 2.x `networkFailover: {}`, which publishes the `OCPPCommCtrlr` variables that make the station fail over between its stored network profiles ([Network profile failover](security-profiles.md#network-profile-failover-b10); absent: no such variable and the station connects to its own URL). It narrows the offered and accepted power and the energy register together, whatever the vehicle and the CSMS allow ([Scenario format → The operating point](scenario-format.md)). A connector not listed is uncapped; `connectorId` is unique and at least 1, `maxDeliveryPowerW` positive. Also a blueprint's `params`, so the built-in blueprints carry their rating here. `cp.update` without it keeps the current value. Stored in `charge_points.charger_capabilities` (schema v31). |
| `topology`                                        | `{ evses: [{ connectors: [{ connectorType? }] }] }`                                                                                                                           | How the connectors group into EVSEs, and the type of each (#628): [EVSEs with several connectors](evse-topology.md). It must list exactly `connectors` connectors, else the call is `invalid_params`. Omitted: one connector per EVSE. Also a blueprint's `params`. `cp.update` without it keeps the current value. Stored in `charge_points.topology` (schema v37).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `modem`                                           | object                                                                                                                                                                        | Cellular modem and SIM model (#928): omitted, the charge point has no modem and its BootNotification keeps the static `iccid` / `imsi`. State persisted for the id (`--state-db`) wins over this initial state, so `cp.update` does not reset a swapped card; change it with `modem.command`. See [Cellular modem and SIM](cellular-modem.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `inboundValidation`                               | `off` \| `warn` \| `enforce`                                                                                                                                                  | OCPP 1.6J: what to do with an inbound CALL whose payload breaks the request schema; default `warn` (#593). `cp.update` without it keeps the current value. See [Inbound CALL validation](ocpp-versions-and-transports.md#inbound-call-validation-on-ocpp-j-16).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `tlsCaPath`, `tlsCertPath`, `tlsKeyPath`          | string                                                                                                                                                                        | Paths to PEM material. `tlsCaPath` **replaces** the system trust store.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `tls`                                             | object                                                                                                                                                                        | The same material inline: `ca`, `cert`, `key`, `rejectUnauthorized`, `serverName`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `tlsTrust`                                        | `{ mode: "default" \| "custom-only", rootFingerprints?: string[] }`                                                                                                           | Trust anchors chosen from the [TLS root registry](#tls-root-registry-1143) (#1144): `default` is the runtime's own roots; `custom-only` verifies the CSMS against exactly the listed roots and never falls back. See [Per-charge-point TLS trust](security-profiles.md#per-charge-point-tls-trust-1144). `cp.update` without it keeps the choice.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `autoConnect`                                     | boolean                                                                                                                                                                       | Connect immediately after the call.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `labels`                                          | object of string values                                                                                                                                                       | Generic grouping metadata (`{ "site": "lyon-01", "env": "lab" }`) — see [Charge-point labels](#charge-point-labels).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `behaviors`                                       | array of strings                                                                                                                                                              | Ids of the loaded [behaviors](#behaviors) this charge point runs. Absent: every loaded behavior; `[]`: none. Ids only, never code. `cp.update` keeps an omitted list.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `transport`                                       | object                                                                                                                                                                        | `{ reconnect: { maxAttempts, mode, baseDelayMs, maxDelayMs, jitterMs, bootRetryLimit }, ws: { handshakeTimeoutMs, perMessageDeflate, maxPayloadBytes, proxy, localAddress } }` — every field optional, a typo or out-of-range value is refused. See [Reconnect policy](ocpp-versions-and-transports.md#reconnect-policy-and-retrybackoff-609) and [WebSocket client options](ocpp-versions-and-transports.md#websocket-client-options-611); a `ws` option the daemon's runtime cannot honour is refused. An update that omits it keeps the current value. `status` and `cp.list` return it as stored, with the `ws.proxy` URL's `user:pass@` removed (the stored value keeps it, and no other surface shows it).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `reservationAuthorizeIdTag`                       | boolean                                                                                                                                                                       | OCPP 1.6: authorize the `idTag` of a ReserveNow before accepting it; default `false` (#595). `cp.update` without it keeps the current value. See [Default behaviors](../entities/default-behaviors.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `meterValueDecimalSeparator`                      | `"."` \| `","`                                                                                                                                                                | OCPP 1.6 (JSON and SOAP): the decimal separator of every `SampledValue.value` the station sends; default `"."` (#1133). `","` is refused with `invalid_params` for any other version, also on a `cp.update` that switches to 2.x while keeping it. `cp.update` without it keeps the current value. See [Meter realism](meter-realism.md#wire-quirks-1133-1134).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `emptyMeterValues`                                | boolean                                                                                                                                                                       | Negative testing: the periodic and clock-aligned samples of a running transaction go out with `sampledValue: []` (deliberately non-conformant); default `false` (#1134). `cp.update` without it keeps the current value. See [Meter realism](meter-realism.md#wire-quirks-1133-1134).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

A `chargerCapabilities` connector entry takes one more optional field,
`bidirectional` (`{ maxDischargePowerW, derControls? }`, #1159): the connector
can discharge a vehicle, and the station's OCPP 2.1 V2X and DER handlers
switch on ([Bidirectional charging](bidirectional-charging.md)).

Unknown properties are refused with `invalid_params` naming them, like every
method's params (see [RPC](#rpc)); `"$lenient": true` in the params drops them
instead.

`chargerCapabilities.tariffCost` (`{ currency?, tariffFallbackMessage?,
totalCostFallbackMessage? }`, OCPP 2.x) gives the station a tariff and cost
display: it publishes the `TariffCostCtrlr` variables and shows the fallback
texts ([Tariff and cost](tariff-and-cost.md#tariffcostctrlr)). Absent, no
`TariffCostCtrlr` variable exists.

##### idTag pool

Every place an idTag was needed took a literal. That is fine for one scripted
run and wrong for anything with more than one session: a fleet where every
charge point presents the same tag is not exercising the CSMS's authorization
cache, its local auth list, or its per-tag concurrency rules.

`idTagPool` gives a charge point tags to draw from when a call names none:

```jsonc
"idTagPool": { "tags": ["RFID-001", "RFID-002"], "distribution": "connector-affinity" }
"idTagPool": { "file": "./tags.json" }   // a JSON array of strings
"idTagPool": { "tags": ["RFID-001", { "idToken": "DE*ABC*E1234", "type": "eMAID" }] }
```

An entry is a string, or an object `{ "idToken": string, "type"?: string }`
(NEED-34). `type` is one of the OCPP 2.x `IdToken.type` values the
`idTokenType` parameter takes (`Central`, `eMAID`, `ISO14443`, `ISO15693`,
`KeyCode`, `Local`, `MacAddress`, `NoAuthorization`, and on 2.1 `DirectPayment`,
`EVCCID`, `VIN`). Strings and objects mix in one list, in an inline `tags` list
and in a `file` alike. A token with a declared `type` presents it on 2.x in its
Authorize and TransactionEvents, whoever drew it (a control-plane call without
`tagId`, a scenario transaction node, background traffic); an explicit
`idTokenType` on the call still wins. A bare string, and every token on OCPP
1.6, behave as before: the default type (`ISO14443` for a hexadecimal token,
`Local` for any other, #1198) on 2.x and the string only on
1.6, byte for byte. One token may not be declared with two types, and an entry
object takes no other key: a `groupIdToken` is not accepted, because the
station never sends one (it learns the group from the CSMS's `idTokenInfo`).
The types are persisted inside `charge_points.id_tags` as the same objects, so
no schema version changed and a database written by an older build still reads.

Exactly one of `tags` or `file` — naming both, or neither, is refused.

| `distribution`       | Behaviour                                                                                 |
| -------------------- | ----------------------------------------------------------------------------------------- |
| `round-robin`        | Default. The next tag per draw, across the whole charge point.                            |
| `random`             | Drawn from a stream seeded by the `cpId`, so a run replays and a fleet does not lockstep. |
| `connector-affinity` | A connector always presents the same tag — the captive-fleet model, and assertable.       |

**An explicit `tagId` always wins.** The pool only fills a gap, so
`start_transaction` and `authorize` take `tagId` as optional now, and a scenario
transaction node without one draws from the pool. A charge point with no pool
keeps the historical `123456` fallback, so nothing changes for a caller that
never configured one.

**`file` is resolved at creation.** What the charge point stores and persists is
the list itself, so a bad path fails the create rather than the first
transaction. A relative path is resolved against the daemon's working directory
at that moment and stored **absolute**, so a restart from another directory
still names the same file. By default a file edited later does not change a
running charge point; a daemon started with
[`--watch`](../entities/daemon.md#file-hot-reload) (#314) re-reads it and
replaces the pool live, which is safe because the pool is drawn from once per
session. The pool holds at most 1000 tags and is persisted in
`charge_points.id_tags` / `id_tag_distribution` (schema v9) plus the source path
in `id_tag_file` (schema v13), so a restart does not bring the charge point back
drawing nothing — or, under `--watch`, watching nothing.

An unrecognised `distribution` is refused rather than defaulted.

##### Background traffic

"Run plausible charging traffic against this CSMS for an hour" was
unexpressible. [Scenarios](scenario-format.md) are deterministic node graphs
that terminate in a verdict — exactly what makes them good for conformance and
bad for open-ended load — so a non-terminating random construct does not belong
inside them.

Background traffic is instead a **per-connector runtime behaviour**, modelled
on auto-meter: set by RPC, stored beside it, and independent of whether a
scenario is loaded.

| Method                                 | Params                          |
| -------------------------------------- | ------------------------------- |
| `connector_settings.auto_traffic.get`  | `{ cpId, connectorId }`         |
| `connector_settings.auto_traffic.save` | `{ cpId, connectorId, config }` |
| `set_auto_traffic_config` (CP command) | `{ connector, config }`         |
| `get_auto_traffic_config` (CP command) | `{ connector }`                 |

```jsonc
{
  "enabled": true,
  "seed": 42,
  "minDurationSec": 60,
  "maxDurationSec": 300,
  "minGapSec": 30,
  "maxGapSec": 120,
  "probabilityOfStart": 0.8,
  "requireAuthorize": true,
  "stopAfterSec": 3600,
  "stopAt": "2026-11-09T18:00:00Z", // optional, absolute (#603)
  "idTagStrategy": "random", // optional (#603)
  "cpIndex": 12, // optional (#603)
  "sessionModel": "duration", // optional: "duration" (default) | "intent" (#327)
  "vehiclePool": [
    // optional (#627): a weighted pool, one vehicle drawn per session
    {
      "weight": 3,
      "profileId": "small-ac",
      "vehicle": {
        "modelName": "City AC",
        "batteryCapacityKwh": 40,
        "maxChargingPowerKw": 7,
        "currentType": "AC",
        "phases": 1,
      },
    },
    {
      "weight": 1,
      "vehicle": {
        "modelName": "Fast DC",
        "batteryCapacityKwh": 90,
        "maxChargingPowerKw": 120,
        "currentType": "DC",
        "chargingCurve": [
          { "socPercent": 0, "powerFraction": 1 },
          { "socPercent": 100, "powerFraction": 0.2 },
        ],
      },
      "vehicleBehavior": { "preset": "ev-pause-resume" }, // optional (#835): wins over the traffic's
    },
  ],
  "vehicleBehavior": { "preset": "target-soc" }, // optional (#835)
}
```

The loop is: wait a drawn gap, roll `probabilityOfStart`, check the start
preconditions, optionally Authorize, start a session, wait a drawn duration,
stop, repeat.

**Stop time.** `stopAfterSec` counts from when the traffic starts; `stopAt`
(#603) is an absolute ISO 8601 time. Whichever comes first ends the traffic,
checked at the start of each cycle: a session open then runs to its end. A
`stopAt` already past leaves the traffic idle.

**idTags come from the pool** (#603). A session presents one tag, for its
Authorize and its start. With an [idTag pool](#idtag-pool) the traffic reads
the pool's tags and, unless `idTagStrategy` names another, its `distribution`
(`round-robin`, `random` or `connector-affinity`), and draws with **its own**
cursor and stream, seeded by `seed`, the charge point and the connector. That
is deliberate: `ChargePoint.nextIdTag` draws from state the whole charge point
shares, which scenarios and control-plane calls advance too, so the same seed
would not give the same sequence. A `--watch` reload of the pool is seen at
the next draw. The charge point index (`cpIndex`, else a stable hash of the
`cpId`) is mixed into the start offset of `round-robin`, the shift of
`connector-affinity` and the seed of `random`, so the charge points of a fleet
sharing one tag list do not all present the same tag first. For that reason the
tag AutoTraffic presents for a connector can differ from the one
`ChargePoint.nextIdTag` gives, which has no `cpIndex` shift, and the
per-connector round-robin cursors of one charge point can present the same tag
at the same time. Reconfiguring a connector's traffic rebuilds the stream from
the new `idTagStrategy`, `cpIndex` and `seed`. Without a pool the
traffic presents `123456`, as before.

**Session model** (#327). `sessionModel` decides what ends a session.
`"duration"` (the default, and what an absent field means) is the loop above and
its seeds replay byte for byte. `"intent"` also draws a `SessionIntent` per
cycle, an opening and a target SoC, from `initialSocMin`..`initialSocMax`
(default 10..50) and `targetSocMin`..`targetSocMax` (default 70..100), all
percent; a target at or below the opening SoC is raised to one point above it
(capped at 100). The session starts with `initialSoc` and `targetSoc` written on
the transaction and `stopAtTarget` set, so the connector's target-SoC auto-stop
(`EnergyLimitReached`, the clamp of #105) ends it when the vehicle gets there,
and the drawn duration is the **ceiling** for a vehicle that never does (a
low-power or schedule-capped session). The vehicle is the connector's current EV
settings, the same one MeterValues are built from. The intent is drawn after the
duration and before the roll, so under `"intent"` a seed keeps the gaps and
durations it gives under `"duration"`; the intent ends the session through
`completed` without a `stopAccepted`. Only that target-SoC auto-stop counts as
`completed`: a session the station ends some other way (a RemoteStop, an
EV-side unplug, a power loss, a Reset) counts neither `completed` nor
`stopAccepted`, and the next cycle follows (#846). Validation:
`sessionModel must be "duration" or "intent"`, and each bound a number from 0 to 100
with min not above max.

**Vehicle pool** (#627). `vehiclePool` replaces the connector's one fixed
vehicle with a mix of cars. Each entry is a `weight` (a finite number above 0,
relative to the others: `[3, 1]` draws the first three times in four), an
optional `profileId` (a label for counters and logs) and a `vehicle`: a
**copy** of what a [vehicle profile](vehicle-profiles.md) resolves to
(`modelName`, `batteryCapacityKwh`, `maxChargingPowerKw` and optionally
`currentType`, `phases`, `chargingCurve` as `powerFraction`s, `attribution`),
taken by the caller when it saves the pool. Nothing reads a profile or the
catalog while the traffic runs, so the pool works offline and editing a profile
does not change it. Every cycle draws one entry, whether or not the attempt
fires, from a stream of its own keyed on `seed:cpId:connectorId:vehicle`: the
same seed gives the same vehicle sequence, and a pool changes which car a
session is and nothing else, so the gaps, durations, intents and rolls of a
seed are the ones it gives without a pool. Before the start the connector
**becomes** the drawn vehicle (a merge patch that replaces the previous
vehicle whole: a field the entry lacks is removed, not inherited), so the
transaction (battery capacity, opening SoC) and every MeterValues of the
session read the vehicle the traffic drew, and the connector shows the last
drawn vehicle afterwards. A start that does not begin (refused or failed)
gives the connector back the vehicle it had, and its EV-settings override only
if it had one (#846). It composes with both session models: under
`"intent"` the SoC targets are drawn as before and the vehicle decides how fast
they are reached. `connector.autoTraffic` counters gain `vehicles` (sessions
begun per label), present once a pooled session has begun. Validation:
`vehiclePool must not be empty` (omit it instead), `vehiclePool[i].weight must
be a finite number above 0`, and a `vehicle` needs a non-empty `modelName`,
positive `batteryCapacityKwh` and `maxChargingPowerKw`, `currentType` `AC` or
`DC`, `phases` 1 or 3 and curve points within 0–100 % and 0–1.

**Vehicle behavior** (#835). `vehicleBehavior` (on the config, or on a pool
entry, which wins) is a [vehicle behavior](vehicle-behavior.md) every session
of the traffic follows: a `preset` or a `policy`, as in
`EVSettings.vehicleBehavior`. It is set on the connector with the drawn
vehicle, before the start, and stays there afterwards like the vehicle. Each
session is a new vehicle: the cable state is recorded as plugged in and ready
at the start (no status is written and nothing is sent), so the behavior's
clock counts from that session, not from the first. A vehicle that does not
ask yet (a delay, outside its window) is recorded not ready, so its transaction
opens `SuspendedEV` rather than `Charging` first (1.6 §4.9 B4). A start that does not
begin also takes back that plug-in. It draws nothing, so a seed gives the same
gaps, durations, intents and vehicles with or without it. Absent on both, the
traffic leaves the connector's own behavior alone, as before. Validation: the
same as `set_ev_settings` (`vehicleBehavior: …` or
`vehiclePool[i].vehicleBehavior: …`).

**Start preconditions** (#603). A cycle starts only when the charge point's
BootNotification was `Accepted` (and the connection has not closed since), the
connector is `Available` and has no running transaction. Any other cycle is
counted as skipped, with a log line, and the loop goes on.

**Seeded, and that is the point.** Every draw comes from the same PRNG
[network simulation](network-simulation.md) uses, keyed on
`seed:cpId:connectorId` so two connectors — and two charge points — do not step
in lockstep. A CI failure that only shows up under an hour of background load
is worthless if it cannot be replayed.

The seed fixes the **draws, not the clock**: the timer path is `setTimeout` and
`Date.now()`, so wall-clock timestamps still vary between runs. Assert on the
drawn values, or on observed times within a stated tolerance — never on exact
timestamps. The duration is drawn before the probability roll, so the sequence
a seed produces does not depend on which attempts happened to fire.

**A scenario taking control suspends it.** While any scenario is running the
attempt is _skipped_, not queued: queuing would burst the moment the scenario
ended, which is the interference the rule exists to prevent. A run's verdict
must never depend on whether background traffic fired.

Per-connector counters are the assertion surface for a load run:
`attempted` (cycles that ran), `skipped` (a roll below `probabilityOfStart` or
a failed start precondition), `started`, `rejected` and `completed`, plus
`authorizeAccepted` / `authorizeRejected`, `startAccepted` / `startRejected`
(`startAccepted` counts the start when `StartTransaction.req` goes out; a
`StartTransaction.conf` whose idTagInfo is not Accepted moves it to
`startRejected`, once per session; on 2.x only the answer to the `Started`
TransactionEvent does, a refusal in the answer to a later `Updated` does not), `stopAccepted` / `stopRejected` (the stop that ends a
session on its own timer; the stop issued by turning the traffic off or by
`stopAt` is not counted, and `stopRejected` is a stop that failed),
`consecutiveSkips` (cycles skipped since the last session begun, so it
returns to 0 on a start) and `firstRunAt` / `lastRunAt` (epoch ms, `null` before the
first cycle). A refused Authorize or a failed start is counted and the loop
continues; surviving those is what a load run is for. The daemon sums them
into [`/metrics`](../entities/daemon.md#metrics) (#603).

Config is persisted in `connector_settings.auto_traffic` (schema v10), and every
runner's timers are stopped when the charge point is deleted.

Only the daemon runs background traffic. In the browser's local mode, setting
or saving a config rejects with `UnsupportedFeatureError`
(`browser_auto_traffic_unsupported`) rather than reporting a success that
would generate nothing (#374); reading one returns the stored row, if any.

##### Multiple supervision URLs

`wsUrl` accepts a list so a charge point can survive one CSMS node going away.
The list stays in the charge point's config and **one URL is resolved per
connection attempt**, so `cp.list`, the persisted `charge_points.ws_url` and
every log line keep reporting a single string — the one currently in play.

| `urlDistribution` | Behaviour                                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------------------- |
| `round-robin`     | Default. Moves to the next URL on every connection attempt, so a dead node drains after one attempt.        |
| `random`          | Draws per attempt from a stream seeded by the `cpId`, so a run replays.                                     |
| `cp-affinity`     | Hashes the `cpId` to a **primary** and stays on it. Deterministic — a test can assert which node saw a run. |

`cp-affinity` is **sticky, with a failover threshold**, because the two obvious
readings of "affinity" contradict each other once the primary is down: always
return the primary and never connect, or rotate like round-robin and lose the
determinism that is the point. So: the primary is retried while consecutive
failures are below the threshold (3); on reaching it the pool advances one URL;
and **any successful connection resets it to the primary**, so the next
disconnect episode starts from the assigned node again. Only a close the charge
point did not ask for counts as a failure: a `disconnect`, a `reset`, and an
injected [network-simulation](network-simulation.md) disconnect all say nothing
about the node and must not push a charge point off its primary.

**Every URL in the list is validated at creation**, not just the first. A later
entry is only reached on reconnect, where the URL is parsed synchronously
inside a timer callback — a malformed one would throw there, uncaught, and take
the daemon down instead of failing over to the next node.

An unrecognised `urlDistribution` is **refused**, not defaulted — a typo that
silently produced round-robin when affinity was asked for would take away the
determinism affinity exists to provide.

A list is an **OCPP-J** feature. The SOAP versions post to the Central System
service and are called back on one advertised address, with no reconnect loop
to rotate, so `cp.create` refuses a list for them rather than accepting one and
ignoring it.

The list and the policy are **persisted** (`charge_points.supervision_urls` /
`url_distribution`, schema v7) and restored with the charge point. They are the
failover configuration: a restart that brought the charge point back on
`ws_url` alone would silently disable the one thing the list exists to provide.
See [State persistence](state-persistence.md).

##### Behaviors

[Behavior code](charger-engine.md#behavior-api) enters a
process in one way: `--behavior <file>` on the command line, which loads the files into a
library ([CLI](../entities/cli.md#behavior-code---behavior-and-behavior-build)). The control plane
only **selects from that library by id**; no method takes source text, a path or a URL, and no
method loads, uploads or evaluates anything (`behaviorCodeIsNotRemote.bun.test.ts`,
`behaviorAssignment.bun.test.ts`).

| Method / parameter                                                                      | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `behaviorParams` on the same, and on `cp.behaviors.set`                                 | `{ [behaviorId]: { …params } }`: the knobs of the selected behaviors and of the built-in `default.*` ones (`default.firmware`: `stepMs`, `failAt`, `startAt`; see [Default behaviors → Params](../entities/default-behaviors.md#params)). **JSON only, never code**: each object is checked against the params schema `behavior.list` reports; a value of the wrong type, a key the schema does not know, an id that is neither built in nor selected is `invalid_params` naming the reason, before anything is created or changed, and nothing is converted. `cp.update` keeps the params when omitted; `cp.behaviors.set` replaces the whole selection (omitted = none). Stored with the station (`charge_points.behavior_params`, schema v29). |
| `behaviors` on `cp.create`, `cp.create_many`, `cp.update` and in a blueprint's `params` | `string[]` of behavior ids. Absent: **every loaded behavior** (what a daemon did before the parameter existed). `[]`: none. `cp.update` keeps the selection when the list is omitted; a blueprint's list is replaced by a request's.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `cp.behaviors.set { cpId, behaviors }`                                                  | Change the selection **in place**: no rebuild, the connection and any transaction stay. Unselected behaviors are unloaded (their `ctx.state` goes with them), newly selected ones are loaded after those already running. `behaviors: null` goes back to "every loaded behavior". Answers `{ cpId, behaviors }`, the ids now running.                                                                                                                                                                                                                                                                                                                                                                                                             |
| `behavior.list {}`                                                                      | `{ behaviors: [{ id, file, params? }], watching, defaults: [{ id, actions, params? }] }` (`params` = `{ schema, defaults }` for a behavior that has knobs): the library, whether `--watch-behaviors` is on, and the built-in [default behaviors](../entities/default-behaviors.md) with the actions each answers (the ones `mode: "extend"` works for).                                                                                                                                                                                                                                                                                                                                                                                           |
| `behavior.reload {}`                                                                    | **Only with `--watch-behaviors` or `--allow-behavior-reload`** (else `unavailable`). Re-read **the files given at start** and apply the changed ones (below). Takes no parameters at all: a `file`, a `source` or any other field is refused (`strict`), so neither a path nor code can come from the caller. Answers `{ files: [{ file, ids, ok, unchanged, error?, applied, failures }] }`.                                                                                                                                                                                                                                                                                                                                                     |

An id that names no loaded behavior is `invalid_params` with the loaded ids in the message
(`Unknown behavior id "x"; loaded behaviors: a, b`), before anything is created or changed.
`behaviors` is stored with the charge point (`charge_points.behaviors`, schema v24, JSON array;
`NULL` = all) and restored with it. A selection is checked against the station's version (`requires`, `beforeSend` on SOAP)
before it is written: `cp.create`, `cp.update` and `cp.behaviors.set` that a station cannot take answer `invalid_params` and change
nothing (no row, no ghost id; `cp.update` keeps the old station). On restore, an id the restarted daemon does not have and a
behavior the station cannot run are left out of memory with a warning, **the stored list stays as it was** (a later run with the
file brings them back), one such station never stops the others or the daemon, and a stored value that cannot be read selects none.
MCP: `cp_behaviors_set`, `behavior_list` and `behavior_reload`; `cp_create` takes `behaviors` and `behaviorParams` from the schema.

The same selection has four spellings, and they are one thing ([table in the engine
contract](charger-engine.md#assignment-reload-and-the-library)): `--use-behavior <id>` on the command line for the
charge points it starts, `behaviors` at `cp.create` / `cp.update`, `cp.behaviors.set` at run time, and a scenario's
`useBehavior` node for the length of a run. Which of a scenario, a policy and a behavior answers a CALL when they
disagree is [Who answers an inbound CALL](call-precedence.md).

**Reload.** `behavior.reload` and `--watch-behaviors` (which watches the directories of the files and
calls the same code after a 150 ms debounce) rebuild each file and compare its bundle with the one in
use. An unchanged bundle is left alone (`unchanged: true`). A file that does not build or load, or
whose set of behavior ids changed (or repeats an id), keeps its old version: the error is logged and returned (`ok:
false`); a reload is all or nothing per file. Otherwise every charge point running a behavior of the file
switches to the new version: exchanges in flight finish on the old code, a CALL that arrives later gets the
new one, `ctx.state` stays, hooks and `beforeSend` use the new version at once. A running `main` sees
`ctx.stopping` and has 5 s (on the station's clock) to return before its waits are cut off; the new `main`
starts when the old one returned or the grace time is over. A charge point whose station cannot take the
new version (`requires`, `beforeSend` on SOAP) keeps the old one and is named in `failures`.

##### Charge-point labels

`labels` is free-form `key → value` metadata for grouping charge points — by
site, tenant, environment, lab, hardware family, or anything else an operator
needs — without the simulator modelling any of those concepts (#446). Nothing
in the charge point reads them: they exist for the control and query surfaces.
The schema is [`packages/contracts/src/labels.ts`](../../packages/contracts/src/labels.ts).

| Rule  | Contract                                                                                                                             |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Key   | 1–63 ASCII characters: letters, digits, `.`, `_`, `-`, `/`, starting and ending with a letter or digit (`site`, `example.com/tier`). |
| Value | Any string up to 256 characters, the empty one included.                                                                             |
| Map   | At most 32 entries. An invalid map refuses the whole call with `invalid_params`; nothing is created or changed.                      |
| Empty | `{}` and an absent map mean the same thing: no labels. `cp.list` and `status` omit the field.                                        |

**Write semantics.**

- `cp.create`, `cp.create_many` and a [blueprint](#blueprints)'s `params`
  accept `labels`. In `cp.create_many { blueprintId }`, a request's `labels`
  **replaces** the blueprint's whole map, like every other field — the two are
  not merged key by key.
- `cp.update` **keeps** the current labels when it omits `labels`, and
  **replaces** the whole map when it gives one; `{}` clears them. But
  `cp.update` rebuilds the charge point — its WebSocket closes and a new
  instance takes over (keeping a running transaction, the cable and the
  connector status when the CSMS URLs, connector count, topology and OCPP
  version are unchanged and a state database is in use; otherwise it starts
  clean, see
  [Charging sessions](charging-sessions.md#persistence-and-restarts)) — and requires `wsUrl`, resetting most omitted fields to
  their defaults: the wrong price for changing metadata.
- `cp.labels.set { cpId, labels }` replaces the map **in place**: no rebuild,
  the connection and transactions are untouched. It is persisted before the
  live charge point changes, and pushes a registry `updated` event carrying the
  new list item. `{}` clears; an unknown `cpId` answers `not_found`.
- The daemon's startup bootstrap takes them from a repeated
  `--label key=value` and gives them to every charge point of the
  `--cp-count` fleet ([CLI](../entities/cli.md)) — validated with the same
  schema, but refused at startup rather than with `invalid_params`. A charge
  point restored from `--state-db` keeps its stored labels: like every other
  bootstrap option, the flag only reaches the charge points this start-up
  creates, and the `reusing` line of the startup log adds
  `--label not applied` with the stored map when the two differ (#472).

**Read and select.** `cp.list`, `status` (`config.labels`) and every registry
push return the labels. `cp.list { labels: { … } }` returns only the charge
points carrying **every** given pair, compared exactly and case-sensitively; a
charge point without labels matches only an absent or empty selector. Unlike
the create parameters, `cp.list`'s params are **strict**: a misspelled
`label` is refused with `invalid_params` rather than ignored, because ignoring
it would silently list the whole fleet. The MCP `cp_list` and `cp_labels_set`
tools take the same schemas ([MCP endpoint](../entities/mcp-endpoint.md)), and
the web console shows and filters labels, sets them in the Add form and
relabels a charge point in place with `cp.labels.set` from its page header
(#471; [Web console](../entities/web-console.md#charge-point-page)).

**Group operations.** `cp.bulk { labels, action }` runs one lifecycle action —
`connect`, `disconnect` or `reset` — on every charge point the selector
matches, with the same matching rules as `cp.list` (#470). Each charge point
goes through the same call as the per-CP method of that name.

- The selector is **required and must not be empty**: `{}`, a missing
  `labels`, an unknown `action` or any extra field (a `cpId` included) answers
  `invalid_params` before anything runs. `cp.list` treats `{}` as "every
  charge point"; a mutating call does not.
- The targets are picked from each charge point's own labels, without building
  the status snapshot of the ones that do not match. `cp.list { labels }`
  resolves its selector the same way and only builds snapshots for the matches.
- Partial success is the **result**, not an error, like `cp.create_many`:
  `{ matched, succeeded, failed: [{ cpId, reason }] }`. Every matched id is in
  exactly one of the other two lists, in the same order. A selector that
  matches nothing answers `{ matched: [], succeeded: [], failed: [] }`, not
  `not_found`.
- Every charge point runs at once, and each is waited for **at most 10 s**
  (`CP_BULK_WAIT_MS`; `--cp-bulk-wait-ms` changes it, #622), well under the 30 s RPC deadline. A per-CP `connect`
  can take the full 30 s. A `connect` still pending at 10 s is reported as
  failed (`no outcome within 10000 ms; still running`) and keeps trying. A
  refused connection fails right away, with the reason the per-CP `connect`
  would have given.
- A selector matching more than 1,000 charge points (the result arrays' cap) is
  refused with `invalid_params` before acting. Narrow it.
- Only `cp.bulk`, `cp.scenario.run` and `cp.network_sim.save` take a selector.
  Other per-CP methods have no group form: list the group with
  `cp.list { labels }` and call the method on each id.

The MCP `cp_bulk` tool takes the same schema
([MCP endpoint](../entities/mcp-endpoint.md)).

**Scenario on a group.** `cp.scenario.run { labels, connector, templateId,
evSettings?, strict?, once?, maxDurationSeconds? }` (#486) starts one scenario template on the same
connector of every charge point the selector matches. It is a method of its own
rather than a `cp.bulk` action: a scenario carries a connector, a template and
options, and adding them to `cp.bulk` would turn its params into a union, which
the MCP schema derivation avoids. Each charge point goes through the same call
as the per-CP `run_scenario_template`; the
other rules are `cp.bulk`'s: a required non-empty selector (`invalid_params`
otherwise), labels resolved without status snapshots, every charge point at
once with a 10 s wait each, more than 1,000 matches refused before acting, and
partial success as the result:
`{ matched, started: [{ cpId, scenarioId }], failed: [{ cpId, reason }] }`.
Every matched id is in `started` or `failed`. Follow a run with
`scenario_status { cpId, connector, scenarioId }` or `scenario.runs.list`. A
charge point where the template cannot start (unknown template, no such
connector, already running) is in `failed` with the reason the per-CP method
would give; a run still being started at 10 s is reported as failed and keeps
going. `load_scenario` has no selector form.

**Network simulation on a group.** `cp.network_sim.save { labels, config }`
(#487) is `network_sim.cp.save` on every charge point the selector matches:
`config` becomes each one's own layer, or `null` deletes those layers (back to
the global layer). It is a **one-shot fan-out**, like `cp.bulk`: it writes the
layers of the charge points that match now and stores no rule, so a charge
point that gains the label later is not affected (apply again, or set its layer
with `network_sim.cp.save`). The rules are `cp.bulk`'s: a required non-empty
selector, every charge point at once with a 10 s wait each, more than 1,000
matches refused before acting, and the result
`{ matched, succeeded, failed: [{ cpId, reason }] }`. An invalid `config` is
refused with `invalid_params` for the whole call before any layer is written.
A SOAP charge point is not network-simulated: it is in `failed` with
`soap_unsupported` and no layer is stored for it, while the WebSocket charge
points of the same selector still succeed. A charge point removed between
selection and action is in `failed` as well. `succeeded` means the layer was **stored** (validated and persisted): a
live charge point that fails to take the new layer up is only logged by the
simulator, not reported in `failed`; read `network_sim.cp.get` for what a charge
point resolves to. The call writes the per-CP layer
only; SIM-scoped cellular policies
([network simulation](network-simulation.md#sim-scoped-service-and-throttling-930))
are a separate persistent layer that it does not touch or override.

**Persistence.** Stored as JSON in `charge_points.labels` (schema v16) and
restored with the charge point. A stored map that no longer passes the schema
is dropped with a warning on restore rather than breaking every `cp.list`
([State persistence](state-persistence.md)).

**Never a metric label.** Labels are operator-chosen and unbounded, so they are
**never** used as Prometheus label values — for the same reason metrics carry
no `cpId` ([Daemon → Metrics](../entities/daemon.md#metrics)). Select with
`cp.list` and aggregate client-side instead.

##### Blueprints

A **blueprint** is a named, reusable _hardware_ description — what a charge
point is — where a [scenario](scenario-format.md) is the _behaviour_ half: what
it does. They compose, and neither knows about the other.

| Method                  | Params                                                     | Returns                                            |
| ----------------------- | ---------------------------------------------------------- | -------------------------------------------------- |
| `blueprint.list`        | `{}`                                                       | Built-ins, then stored and `--blueprint` file ones |
| `blueprint.save`        | `{ blueprint }`                                            | `{ id }`                                           |
| `blueprint.delete`      | `{ id }`                                                   | `{ ok: true }`                                     |
| `blueprint.import_oecs` | `{ document, ocppVersion?, id?, name?, uri?, overwrite? }` | `{ id, replaced, warnings, unmapped }`             |

A blueprint carries an `id`, a `name`, an optional `description`, the
`cp.create` parameter block (minus `cpId`, which is generated), optional
default `evSettings`, an optional `scenarioTemplateId`, an optional
`schemaVersion` and an optional `source` (#331).

**`schemaVersion` is optional and absent means 1.** Every blueprint stored
before the field existed is version 1 and keeps being listed exactly as it was
saved; the field is not added on read. A version this build does not know is
refused by `blueprint.save` (`invalid_params`) and by `--blueprint` (exit 1,
`schemaVersion 2 is not supported by this build (supports 1)`), and a stored
row written by a newer build is left out of `blueprint.list` but **kept** in
the database, with one startup log line per row:
`blueprint <id>: schemaVersion <n> is newer than this daemon (1); not loaded`.

**`source` is provenance**: the public documents a blueprint's values come
from (each identified by the SHA-256 of its bytes), the path of a per-value
sources file, and the documented facts the blueprint cannot express
(`unmapped`). It changes no behaviour; the format and the sourcing rules are
on [Documented charger presets](charger-presets.md#provenance-source-and-the-sources-file).

**`--blueprint <file>`** loads blueprints from JSON files at startup (one
blueprint or an array per file, the same schema as `blueprint.save`). They are
listed and instantiated like stored ones and win over a stored blueprint of
the same id; `blueprint.save` and `blueprint.delete` refuse their ids with
`invalid_params`. A file that cannot be read, is not JSON, fails the schema,
reuses a built-in id or an id another file defines exits the daemon with code
1 and a message naming the file and the JSON path. The vendor-modelled samples
in [`docs/examples/blueprints/`](../examples/blueprints/) are loaded this way
([Documented charger presets](charger-presets.md)).

**`wsUrl` is optional on a blueprint and required at instantiation.** A
blueprint describes hardware; the CSMS a fleet points at is a property of the
run, which is why the built-in profiles carry no URL at all. The merged result
is validated against `cp.create_many`'s own schema, so a blueprint without a
URL still cannot produce a charge point without one.

Instantiate with `cp.create_many { blueprintId, count }`; `idPattern` is
optional here and defaults to `<blueprintId>-{n:03}`. Any
parameter given alongside `blueprintId` **overrides** the blueprint's, so a
fleet can share hardware and differ in one field. A `blueprintId` that names
nothing is `not_found` before anything is created.

A blueprint is more than its `cp.create` block: `evSettings` are applied to
**every** connector of each created charge point, and `scenarioTemplateId` is
loaded onto each. A charge point whose defaults could not be applied is
reported in `failed` rather than left half-configured in `created` — a station
that came up with generic EV settings while the caller asked for a 150 kW
profile is the kind of wrong that only shows up in the meter readings.

Five read-only built-ins ship with the daemon (`ac-22kw`, `ac-22kw-x2`,
`dc-50kw`, `dc-150kw`, `dc-350kw`) — the authoritative mapping is
[`packages/core/src/utils/blueprints/README.md`](../../packages/core/src/utils/blueprints/README.md).
Saving or deleting a built-in id is refused:
`blueprint.delete` cannot restore one, so an accidental overwrite would be
permanent for that daemon.

At most 995 blueprints can be stored, `--blueprint` file ones included.
`blueprint.list` returns the built-ins, the file ones and the stored ones under one result cap, so an unbounded store would make the
call fail validation for everyone rather than refuse the one save that crossed
the line. A stored row that no longer matches the schema is skipped rather than
returned, for the same reason.

A charge point whose blueprint defaults could not be applied is **rolled
back**, not left in `cp.list`: it is already registered and persisted by then,
so reporting it in `failed` and leaving it behind would put a half-configured
station in the registry and make the obvious retry fail with an already-exists
error.

`blueprint.import_oecs` converts one [OECS](../analyses/oecs-as-a-charger-model-source.md#the-importer-first-slice)
charger model document and stores the result like `blueprint.save` does. Its
rules:

- **The document comes in the call.** `document` is the JSON text, at most
  512 Ki characters. The daemon never fetches a URL. The provenance hashes
  the text's UTF-8 bytes.
- **The OCPP version must be unambiguous.** A document that declares several
  is `invalid_params`, with the candidates listed; `ocppVersion` picks one.
  An unsupported or invalid document is `invalid_params` too, with the JSON
  Pointer of each problem.
- **A same-id re-import is refused.** It needs `overwrite: true`
  (`replaced: true` in the result). Without that, a re-import would swap the
  hardware under every script that instantiates that id. A built-in id or one
  from a `--blueprint` file is refused, as by `blueprint.save`. The stored
  blueprint keeps `schemaVersion` and `source`.
- **The result reports what was left out.** `warnings` and `unmapped` (JSON
  Pointers) are the same report that `ocpp-cp-sim blueprint import-oecs`
  prints.

Blueprints are stored in `charge_points`' sibling table `blueprints`
(schema v8) when `--state-db` is given, and **in memory otherwise** — the
daemon's default is no database, and a save that answered success while storing
nothing would be worse than either.

##### `cp.create_many` — the batch fields

`cp.create_many` takes the table above **without `cpId`** (ids are generated),
plus:

| Field                 | Type                        | Notes                                                                                                                                                                                                                |
| --------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `count`               | number, **required**        | How many to create. `1`–`200` (`CP_CREATE_MANY_MAX`), enforced by the schema.                                                                                                                                        |
| `idPattern`           | string                      | Id template. `{n}` is the index, `{n:03}` zero-pads it — `CP{n:03}` → `CP001`, … **Required, unless `blueprintId` is given** — a blueprint batch defaults it to `<blueprintId>-{n:03}` ([Blueprints](#blueprints)).  |
| `startIndex`          | number                      | First index substituted (default `1`).                                                                                                                                                                               |
| `stationValues`       | array of objects of strings | Optional. Row _i_ belongs to the _i_-th station; `count` must not exceed the number of rows. Keys match `[A-Za-z0-9_.-]{1,64}`, values are at most 1024 characters, at most 200 rows. Implies `expandStationFields`. |
| `expandStationFields` | boolean                     | Optional, default `false`. Expand placeholders per station in the fields listed under "Per-station values" below; off, those fields are sent as written.                                                             |

##### Per-station values (credentials and serial numbers)

By default every station of a batch shares every field but the id. With
`expandStationFields: true`, or with `stationValues`, the id pattern's own
placeholders (`{n}`, `{n:03}`) are also expanded in `wsUrl`,
`basicAuth.username`, `basicAuth.password`, `authorizationKey`, `vendor`,
`model`, every string value of `bootNotification` (`chargePointSerialNumber`,
`chargeBoxSerialNumber`, `meterSerialNumber`, `iccid`, …) and `soapCallbackUrl`.
With `stationValues`, `{v:key}` in those fields is replaced by `key` of the
station's row. A substituted value is never scanned again. A key the row lacks,
too few rows, or a field that expands past 65,536 characters fails the whole
call with `invalid_params` before any charge point is created; the message
names the field and key, never the expanded text, so passwords and
`authorizationKey` values do not appear in errors, results or logs. The rows
are sent inline: the daemon never reads a file named in params. With the CLI,
`--send '{"command":"cp.create_many","params":{...}}' --cp-id x --station-values
rows.csv` reads a CSV (header row = keys) or a JSON array of string objects on
the client and adds it as `stationValues`.

Two guarantees worth relying on:

- **Partial success is the result, not an error.** One id that collides with an
  existing CP, or a CSMS only some of them can reach, does not roll back the
  rest. The ack is `{ created: string[], failed: { cpId, reason }[] }` and is
  `ok: true` even when `failed` is non-empty; the call itself fails only when
  the parameters are unusable. A `reason` falls back to the error code when the
  daemon blanks the message (an "already exists" message could carry a CSMS
  URL).
- **Creation is sequential**, so `registry` events arrive in id order.

The `count` ceiling is enforced rather than merely documented: this is the one
control-plane method that allocates unbounded resources from a single request.
The `{n:0W}` width is capped at two digits for the same reason, and — because a
pattern may repeat the placeholder, so the width cap alone bounds nothing — each
**expanded id** is capped at 256 characters. Every id and callback route in the
batch is checked before the first charge point is created, so a bad pattern is
refused outright rather than leaving a partial fleet behind.

**SOAP batches need a placeholder in the callback URL too.** The daemon routes
inbound CS→CP calls on `<soapPath>/<cpId>/ChargePointService` and advertises
`soapCallbackUrl` verbatim, so one address shared across a batch would send
every station's callbacks to the first station's route — while every create
reported success. `cp.create_many` therefore parses each **expanded** `soapCallbackUrl` with the
router's own pattern and requires the charge point segment to equal the
generated id. A placeholder alone is not enough: `SOAP{n}` against ids
generated as `SOAP{n:03}` registers `SOAP001` while advertising a route for
`SOAP1`, and every inbound call 404s while all the creates report success.
Matching the way the router does — rather than by substring — also accepts a
percent-encoded id such as `/SITE%20A-1/` and rejects an extra path segment
that would 404. Expanded URLs are capped at 2048 characters. The CLI applies
the same rule to `--soap-callback-url`.

A `failed[].reason` is truncated to 2000 characters. An error message that
repeated a long input would otherwise push the batch's ack past the result
schema and turn the promised per-item report into an opaque `internal` — after
every charge point had already been created.

#### `cp.probe` — connection check before creating (#1132)

`cp.probe` answers "would a station with these settings get in?" without
creating one. It takes the [cp.create parameters](#cpcreate-parameters) (so a
caller can probe with the body it is about to create) plus
`timeoutMs?` (100–15000, default 8000; `transport.ws.handshakeTimeoutMs`
stands in when omitted). Only the connection fields are read: `cpId`, `wsUrl`,
`ocppVersion`, `basicAuth`, `securityProfile` / `authorizationKey`,
`tls` / `tls*Path` and `transport.ws`; the rest is accepted and ignored.

It opens **one** WebSocket handshake exactly as the charge point would (the
same `openOcppWebSocket` path: id appended as the last path segment,
`Sec-WebSocket-Protocol` of the version, Basic Auth / security-profile header,
TLS material, `transport.ws` options) and closes it with 1000 as soon as it
opens. **No OCPP message is sent; nothing is created, persisted or logged
against a charge point.** A `wsUrl` list is cut to its first URL, with a
warning. When the client hides the status of a refused upgrade (Bun), the
probe makes the same one diagnostic GET as the charge point's refusal log
(#288); when Bun reports a refused port and an unknown host alike, it
resolves the name to tell them apart.

A refused connection is the **result** (`ok: false`), not an RPC error. Only
params that cannot describe an OCPP-J station answer `invalid_params`: a SOAP
or unknown `ocppVersion`, an unreadable `tls*Path` (or a key file readable by
group / other without `--insecure-tls-key-perms`), or a `transport.ws` option
the daemon's runtime cannot honour. The result
(`packages/contracts/src/connectionProbe.ts`):

| Field                 | Meaning                                                                                                                                                                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ok`                  | `true` only for `code: "ok"`                                                                                                                                                                                                   |
| `code`                | Stable machine-readable outcome, table below                                                                                                                                                                                   |
| `stage`               | How far it got: `config`, `dns`, `tcp`, `tls`, `upgrade`, `subprotocol`, `handshake` (cannot tell), `open`                                                                                                                     |
| `url`                 | The URL dialled (id and `pathSuffix` included); a `user:password@` password reads `[redacted]`                                                                                                                                 |
| `message`, `hint?`    | What happened, and the operator's next move                                                                                                                                                                                    |
| `httpStatus?`         | Status of a refused upgrade                                                                                                                                                                                                    |
| `location?`           | Target of a redirect, redacted                                                                                                                                                                                                 |
| `offeredSubprotocols` | The `Sec-WebSocket-Protocol` values offered                                                                                                                                                                                    |
| `subprotocol?`        | The one the CSMS agreed to (`ok` only)                                                                                                                                                                                         |
| `durationMs`          | Wall-clock time of the check                                                                                                                                                                                                   |
| `warnings`            | Configuration warnings: a `ws://` promoted to `wss://` (profiles 2/3), profile 1 over `ws://`, a disabled certificate check, a URL that already ends with the charge point id (the id would be appended twice), a cut URL list |

| `code`                      | `stage`       | When                                                                                                                                                                                                       |
| --------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ok`                        | `open`        | The WebSocket opened with an offered subprotocol                                                                                                                                                           |
| `invalid_url`               | `config`      | `wsUrl` does not parse, or is not `ws://` / `wss://`                                                                                                                                                       |
| `invalid_security_profile`  | `config`      | Profile 1/2 without `authorizationKey`, profile 3 without client certificate and key                                                                                                                       |
| `dns_failure`               | `dns`         | The host name does not resolve                                                                                                                                                                             |
| `connection_refused`        | `tcp`         | Nothing accepted the TCP connection                                                                                                                                                                        |
| `host_unreachable`          | `tcp`         | No route to the host (`EHOSTUNREACH` / `ENETUNREACH`)                                                                                                                                                      |
| `timeout`                   | `handshake`   | No handshake completed within `timeoutMs`                                                                                                                                                                  |
| `tls_untrusted_certificate` | `tls`         | The CSMS certificate did not verify (reported by the Node `ws` path and Bun 1.4.4+ as a certificate error code)                                                                                            |
| `tls_failed`                | `tls`         | Any other TLS failure, or a reset during a `wss://` handshake (a refused client certificate). Bun 1.4.3 and earlier do not say why a TLS handshake failed, so an untrusted certificate reads as this there |
| `credentials_refused`       | `upgrade`     | HTTP 401 / 403                                                                                                                                                                                             |
| `path_not_found`            | `upgrade`     | HTTP 404: the CSMS does not know the id at this path                                                                                                                                                       |
| `csms_busy`                 | `upgrade`     | HTTP 429 / 503                                                                                                                                                                                             |
| `redirected`                | `upgrade`     | HTTP 3xx; `location` names the target                                                                                                                                                                      |
| `upgrade_refused`           | `upgrade`     | Any other refusal status, or a refusal whose status could not be learned                                                                                                                                   |
| `not_websocket`             | `upgrade`     | A 2xx answer, or a reply that is not HTTP: the URL reaches a web server, not a WebSocket endpoint                                                                                                          |
| `subprotocol_not_agreed`    | `subprotocol` | The CSMS agreed to no offered subprotocol, or to one that was not offered                                                                                                                                  |
| `connection_failed`         | `handshake`   | Anything the transport cannot classify                                                                                                                                                                     |

The MCP tool is `cp_probe` ([MCP endpoint](../entities/mcp-endpoint.md)); the
CLI runs the same check in-process or on a daemon with
[`ocpp-cp-sim cp probe`](../entities/cli.md#cp-probe).

#### TLS root registry (#1143)

The daemon keeps a shared registry of **public CA certificates**, by the
SHA-256 fingerprint of the DER certificate. It is the pool a charge point's
trust anchors are chosen from (design: [Per-charge-point TLS
trust](../analyses/per-charge-point-tls-trust.md)); on its own it changes how
no charge point connects. It is separate from the certificates a CSMS installs
over OCPP (`InstallCertificate`, [Security profiles](security-profiles.md)).

| Method            | Params                               | Returns                                         |
| ----------------- | ------------------------------------ | ----------------------------------------------- |
| `tls_root.list`   | `{}`                                 | `TlsRoot[]`, ordered by fingerprint             |
| `tls_root.import` | `{ pem }` or `{ der }` (exactly one) | `{ imported: TlsRoot[], duplicates: string[] }` |
| `tls_root.delete` | `{ fingerprint }`                    | `{ ok: true }`; `not_found` when unknown        |

A `TlsRoot` is `{ fingerprint, subject, issuer, notBefore, notAfter,
selfSigned, expired, createdAt }`. The listing never carries the PEM.

- **`pem`** is one or more certificates (a bundle), at most 64 and 256 KiB per
  call; **`der`** is one base64 DER certificate.
- Refused as `invalid_params`, storing nothing from that call: any private key
  anywhere in the input, a PEM block other than `CERTIFICATE`, a malformed or
  unterminated block, a certificate without `basicConstraints cA`, a
  `keyUsage` without `keyCertSign`, both or neither of `pem` and `der`, and an
  import that would take the registry past 256 roots.
- **Deduplicated by fingerprint**: the same certificate as PEM, DER or in a
  bundle is one root; the fingerprints that were already stored come back in
  `duplicates`.
- An **expired or not-yet-valid root is stored** and reported (`expired:
true`): it is a useful negative fixture. A CA that is **not self-signed**
  (an intermediate) is stored with `selfSigned: false`; whether a runtime
  accepts it as a trust anchor is up to its TLS stack.
- Persisted in the state database (`tls_roots`, schema v41); without
  `--state-db` it lives in memory for the life of the daemon, like
  [blueprints](#blueprints). `state.reset` clears it.
- Deleting a root that a charge point's `tlsTrust` selects is refused
  (`invalid_params`, naming the charge points); change them first.

#### Transaction event parameters

Since #335 the OCPP 2.0.1 `TransactionEvent` builder no longer fixes
`triggerReason`, `stoppedReason` and `chargingState` per command. A caller
names them; the wire carries them verbatim; every existing caller that names
nothing gets the historical values. The vocabularies are the 2.0.1 enums in
full — one definition in `packages/contracts/src/transactionVocabulary.ts`, from which
the RPC schema, the JSON-Lines parser and the MCP tool schemas all derive.

| Parameter       | On                                                           | Values                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Default                                                               |
| --------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `triggerReason` | `start_transaction`, `stop_transaction`, `transaction_event` | `TriggerReasonEnumType`: `Authorized`, `CablePluggedIn`, `ChargingRateChanged`, `ChargingStateChanged`, `Deauthorized`, `EnergyLimitReached`, `EVCommunicationLost`, `EVConnectTimeout`, `MeterValueClock`, `MeterValuePeriodic`, `TimeLimitReached`, `Trigger`, `UnlockCommand`, `StopAuthorized`, `EVDeparted`, `EVDetected`, `RemoteStop`, `RemoteStart`, `AbnormalCondition`, `SignedDataReceived`, `ResetCommand`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `Authorized` (Started), `StopAuthorized` (Ended); required on Updated |
| `chargingState` | `start_transaction`, `transaction_event`                     | `ChargingStateEnumType`: `Charging`, `EVConnected`, `SuspendedEV`, `SuspendedEVSE`, `Idle`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `Charging` (Started); omitted on Updated                              |
| `idTokenType`   | `start_transaction`, `authorize`                             | `IdTokenEnumType` (#599): `Central`, `eMAID`, `ISO14443`, `ISO15693`, `KeyCode`, `Local`, `MacAddress`, `NoAuthorization`; plus `DirectPayment`, `EVCCID` and `VIN`, the values `IdTokenEnumStringType` adds on 2.1 (2.1 Part 2 Appendices ch. 7.1; a 2.0.1 station sends the default type instead, with a warning). **Default (#1198):** when none is given, a token made of hexadecimal digits is sent as `ISO14443` (Part 2, 3.43 IdTokenEnumType: "4 or 7 bytes in hexadecimal representation") and any other token as `Local` ("No format defined"); an explicit type is never changed. The same type is sent in the transaction's Authorize, `Started` and `Ended` events (2.x: `Ended` carries no `idToken` when a `RequestStopTransaction` or a `Reset` ends the transaction). `NoAuthorization` sends an empty `idToken` ("IdToken field SHALL be left empty") and no Authorize, also not for the local-start authorize gate. A remote start (`RequestStartTransaction`) uses the `idToken.type` the CSMS sent, in its Authorize (`AuthorizeRemoteTxRequests`) and in the TransactionEvents (F01.FR.04); a parked `remoteStartTrigger` scenario hands it to the next `transaction` start node, whose own `idTokenType` wins when set. Certificate-based authorization (`iso15118CertificateHashData`) is not covered |
| `reason`        | `stop_transaction`                                           | The 1.6 `StopTransaction.req` reason (`DeAuthorized`, `EmergencyStop`, `EVDisconnected`, `HardReset`, `Local`, `Other`, `PowerLoss`, `Reboot`, `Remote`, `SoftReset`, `UnlockCommand`) **or** the 2.0.1 `ReasonEnumType` (`EnergyLimitReached`, `GroundFault`, `ImmediateReset`, `LocalOutOfCredit`, `MasterPass`, `OvercurrentFault`, `PowerQuality`, `SOCLimitReached`, `StoppedByEV`, `TimeLimitReached`, `Timeout`, plus the eight names both spell the same)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `Local`                                                               |
| `meterValues`   | `transaction_event`                                          | boolean — attach the connector's current sampled values (`MeterValuesSampledData`, i.e. `SampledDataCtrlr/TxUpdatedMeasurands`) to the Updated event                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `false`                                                               |
| `context`       | `transaction_event`, `send_meter_value`                      | `ReadingContext`: `Sample.Periodic`, `Sample.Clock`, `Transaction.Begin`, `Transaction.End`, `Trigger`, `Interruption.Begin`, `Interruption.End`, `Other`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `Sample.Periodic`                                                     |

How the two `reason` vocabularies meet: a 1.6 name sets the 1.6 `reason`
and, when 2.0.1 spells it identically, the explicit `stoppedReason` too; a
1.6-only name (`HardReset`, `SoftReset`, `UnlockCommand`) is mapped by the
2.0.1 encoder as before (`ImmediateReset`, `Reboot`, `Other`); a 2.0.1-only
name is sent verbatim on 2.x and becomes `Other` on a 1.6 `StopTransaction.req`,
which has no closer value. A value outside both vocabularies is an
`invalid_params` error that lists the accepted spellings.

The station-initiated status vocabularies are defined in
`packages/contracts/src/firmwareLogStatus.ts` (re-exported by
`packages/core/src/cp/domain/types/FirmwareLogStatus.ts`), shared by this schema,
JSON-Lines mode and the `ChargePointService` port (#377):

- `DiagnosticsStatus`: `Idle`, `Uploaded`, `UploadFailed`, `Uploading`.
- `FirmwareStatus`: the 2.0.1 `FirmwareStatusEnumType` — `Downloaded`,
  `DownloadFailed`, `Downloading`, `Idle`, `InstallationFailed`, `Installing`,
  `Installed` (the seven 1.6 ones), then `DownloadScheduled`, `DownloadPaused`,
  `InstallRebooting`, `InstallScheduled`, `InstallVerificationFailed`,
  `InvalidSignature`, `SignatureVerified`.
- `UploadLogStatus`: `BadMessage`, `Idle`, `NotSupportedOperation`,
  `PermissionDenied`, `Uploaded`, `UploadFailure`, `Uploading`,
  `AcceptedCanceled` (2.0.1-only).

A status outside them is an `invalid_params` error in every runtime: the
daemon's schema refuses it, and the browser's local mode, which has no daemon
in front of it, throws the same `RpcFailure` (`invalid_params`) before anything
is sent. A 2.0.1-only firmware or log status sent to a 1.6 station goes on the
wire as given, and the codec logs a warning.

Guarantees a conformance driver can rely on:

- `transaction_event` shares the per-transaction `seqNo` with the
  status-driven events, and a `chargingState` it names becomes the state the
  next status-driven `Updated` is de-duplicated against — a following
  `update_connector_status` to the same state sends nothing.
- `transaction_event` with no running transaction on the connector sends
  nothing and logs a warning; it never opens a transaction.
- `start_transaction { "triggerReason": "RemoteStart" }` is treated as a
  CSMS-initiated start and **bypasses the `AuthorizeBeforeLocalStart` gate**
  (#181) — the station sends no `Authorize` first. Every other trigger
  reason, `CablePluggedIn` included, is a local start and is gated.
- By default (#551) the periodic meter-value scheduler sends the samples
  taken during a 2.x transaction in `TransactionEvent(Updated)`. This flipped
  the opt-in of #347 and is a wire-behaviour change for existing 2.0.1 / 2.1
  integrations; `txUpdatedMeterValues: false` (or `--no-tx-updated-meter-values`)
  restores the standalone `MeterValuesRequest`. With the option on, while a transaction runs, each
  scheduler sample is a `TransactionEvent(Updated)` with `triggerReason`
  `MeterValuePeriodic`, `MeterValuesSampledData` values in `Sample.Periodic`
  context, the shared `seqNo`, and the E13 transaction-message retries; a
  sample with no value in it sends nothing. Outside a transaction the sample
  stays a `MeterValuesRequest`. "Scheduler" means the per-connector
  auto-meter generator, including the one a scenario meter-value node with
  `autoIncrement` starts. The option never touches a one-off sample:
  `send_meter_value`, a scenario meter-value node's single send and a CSMS
  `TriggerMessage(MeterValues)` still produce `MeterValuesRequest`. On 2.x a
  triggered MeterValues carries the `MeterValuesAlignedData` measurands (the
  sampled list when that is empty) with context `Trigger` (F06.FR.06, #692).
  1.x ignores
  it. Clock-aligned samples have their own path
  ([`MeterValueClock`](ocpp-versions-and-transports.md#clock-aligned-meter-values-clockaligneddatainterval)),
  independent of the option. `transaction_event { "meterValues": true }`
  remains the explicit way to produce one such frame on demand.
- The register reading of `TransactionEvent(Started)` carries
  `context: "Transaction.Begin"` and that of `Ended`
  `context: "Transaction.End"` (#347), signed or not; on 2.x `Ended` repeats the
  begin reading before it (E06.FR.11). With the transaction-end
  settings set they carry more samples; see
  [Transaction-end meter data](ocpp-versions-and-transports.md#transaction-end-meter-data-607).

### Daemon methods

| Method                                                               | Params                                                                                                                                                        | Result / purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cp.list`                                                            | `{ "labels"?: object }`                                                                                                                                       | Array of redacted CP registry items; `labels` keeps only the CPs carrying every pair ([Charge-point labels](#charge-point-labels)).                                                                                                                                                                                                                                                                                                                                                         |
| `cp.create`                                                          | See [cp.create parameters](#cpcreate-parameters) below                                                                                                        | Create a CP; `autoConnect: true` connects it after creation.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `cp.create_many`                                                     | See [cp.create_many](#cpcreate_many--the-batch-fields) below                                                                                                  | Create N CPs sharing every parameter but the generated id. Partial success is a normal result.                                                                                                                                                                                                                                                                                                                                                                                              |
| `cp.probe`                                                           | See [cp.probe](#cpprobe--connection-check-before-creating-1132) below                                                                                         | One handshake with the station's settings, then closed; no OCPP message, nothing created. The verdict `{ ok, code, stage, url, message, hint?, … }` is the result.                                                                                                                                                                                                                                                                                                                          |
| `cp.snapshot.export`                                                 | `{ "cpId": string, "includeSecrets"?: boolean }`                                                                                                              | The charge point's state as one snapshot file `{ "file": object }`, from the live station. Secrets are left out unless `includeSecrets`; idTags never are. See [State persistence → Snapshots](state-persistence.md#snapshots-moving-a-charge-points-state-1085) (#1085).                                                                                                                                                                                                                   |
| `cp.snapshot.import`                                                 | `{ "cpId": string, "file": object, "replace"?: boolean, "keepOpenSession"?: boolean, "keepWaitingMessages"?: boolean }`                                       | Writes a snapshot file into an existing, disconnected charge point after checking everything; one transaction. Refused (`invalid_params`, with its own message, nothing changed) for another OCPP version or topology, a newer schema, a connected station, or a station that holds state without `replace`; `not_found` for an unknown id; `unavailable` without `--state-db`. Returns `{ cpId, missingSecrets, notRestored, droppedOpenSessions, appliedAvailability, droppedMessages }`. |
| `blueprint.list` / `.save` / `.delete`                               | See [Blueprints](#blueprints) below                                                                                                                           | Named, reusable CP hardware descriptions; instantiate with `cp.create_many { blueprintId }`.                                                                                                                                                                                                                                                                                                                                                                                                |
| `fleet.template.list` / `.get` / `.save` / `.delete`, `fleet.create` | See [Fleet templates](fleet-templates.md)                                                                                                                     | Describe a heterogeneous fleet once (blueprint, scenario, EV, network simulation, labels per charge point) and instantiate it; partial success is a normal result of `fleet.create`.                                                                                                                                                                                                                                                                                                        |
| `cp.update`                                                          | Same as `cp.create`, except that `basicAuth.password` may be left out to keep the stored one                                                                  | Replace an existing CP config and **rebuild** the CP (its socket closes; with `--state-db` and an unchanged CSMS URL, connector count, topology and OCPP version the open transaction, cable and status carry over, else the CP starts clean and its open sessions end `interrupted`); `autoConnect: true` reconnects it after update. Omitted `labels` are kept.                                                                                                                           |
| `cp.labels.set`                                                      | `{ "cpId": string, "labels": object }`                                                                                                                        | Replace a CP's labels in place, without the rebuild `cp.update` does ([Charge-point labels](#charge-point-labels)).                                                                                                                                                                                                                                                                                                                                                                         |
| `cp.behaviors.set`                                                   | `{ "cpId": string, "behaviors": string[] \| null, "behaviorParams"?: object }`                                                                                | `{ cpId, behaviors }`: change which loaded behaviors a CP runs, in place; ids only ([Behaviors](#behaviors)).                                                                                                                                                                                                                                                                                                                                                                               |
| `behavior.list`                                                      | `{}`                                                                                                                                                          | `{ behaviors: [{ id, file }], watching, defaults: [{ id, actions }] }` ([Behaviors](#behaviors)).                                                                                                                                                                                                                                                                                                                                                                                           |
| `behavior.reload`                                                    | `{}` (no other field is accepted)                                                                                                                             | `{ files: [...] }`: re-read the files given at start and apply the changed ones ([Behaviors](#behaviors)).                                                                                                                                                                                                                                                                                                                                                                                  |
| `cp.scenario.run`                                                    | `{ "labels": object, "connector": number, "templateId": string, "evSettings"?: object, "strict"?: boolean, "once"?: boolean, "maxDurationSeconds"?: number }` | `{ matched, started: [{ cpId, scenarioId }], failed }`: `run_scenario_template` on every CP carrying every pair; a non-empty selector is required ([Scenario on a group](#charge-point-labels)).                                                                                                                                                                                                                                                                                            |
| `cp.network_sim.save`                                                | `{ "labels": object, "config": NetworkSimLayerConfig \| null }`                                                                                               | `{ matched, succeeded, failed: [{ cpId, reason }] }`: `network_sim.cp.save` on every CP carrying every pair; a non-empty selector is required; a SOAP CP fails with `soap_unsupported` ([Network simulation on a group](#charge-point-labels)).                                                                                                                                                                                                                                             |
| `cp.bulk`                                                            | `{ "labels": object, "action": "connect" \| "disconnect" \| "reset" }`                                                                                        | `{ matched, succeeded, failed }`: run the action on every CP carrying every pair; a non-empty selector is required ([Charge-point labels](#charge-point-labels)).                                                                                                                                                                                                                                                                                                                           |
| `cp.delete`                                                          | `{ "cpId": string, "stopTransactions"?: boolean, "reason"?: string }`                                                                                         | Remove a CP from the registry and delete its rows from every `cp_id`-keyed table, stored logs included ([State persistence](state-persistence.md)). With `stopTransactions: true` its running transactions are stopped first ([Stopping transactions on close](#stopping-transactions-on-close)).                                                                                                                                                                                           |
| `logs.get`                                                           | `{ "cpId": string, "limit"?: number, "offset"?: number, "order"?: "asc" \| "desc" }`                                                                          | Return persisted logs, or the in-memory log buffer when no state DB is configured. `limit` takes the **most recent** N; see [Log format → Log windowing](log-format.md#log-windowing).                                                                                                                                                                                                                                                                                                      |
| `logs.clear`                                                         | `{ "cpId": string }`                                                                                                                                          | Delete persisted logs for the CP.                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `state.reset`                                                        | `{}`                                                                                                                                                          | Drop in-memory CPs and clear simulator-owned state DB tables while preserving schema ([State persistence → Reset](state-persistence.md#reset)).                                                                                                                                                                                                                                                                                                                                             |
| `server.shutdown`                                                    | `{}`                                                                                                                                                          | Request daemon shutdown.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `server.info`                                                        | `{}`                                                                                                                                                          | Daemon facts a client needs before shaping a request: `version` and the SOAP public base (`soap.publicBaseUrl`, `soap.path`, `soap.tunnel`) a SOAP CP created without `soapCallbackUrl` derives one from (#183).                                                                                                                                                                                                                                                                            |
| `clock.get`                                                          | `{}`                                                                                                                                                          | The shared simulated clock of the daemon: `{ kind: "real" \| "scaled", scale, now, wallNow, origin }` (ISO 8601 UTC). `kind: "real"` is a daemon without `--time-scale` / `--time-origin`. See [Simulated time](simulated-time.md).                                                                                                                                                                                                                                                         |
| `clock.set`                                                          | `{ "scale"?: number, "now"?: ISO string \| epoch ms }` (one at least)                                                                                         | Change the pace and/or move the time of the shared clock for every charge point at once; answers like `clock.get`. Time stays continuous across a `scale` change; a `now` jump forward fires every timer it passes, in due order. `invalid_params` on a daemon on the platform clock. See [Simulated time](simulated-time.md).                                                                                                                                                              |
| `events.subscribe`                                                   | `{ "scope": "*" \| "registry" \| "config" \| "scenario-definitions" \| "file-reload" \| "<cpId>" }`                                                           | Join event rooms and return an atomic snapshot; see [Event push and rooms](#event-push-and-rooms) for what each scope delivers.                                                                                                                                                                                                                                                                                                                                                             |
| `events.unsubscribe`                                                 | `{ "scope": "*" \| "registry" \| "config" \| "scenario-definitions" \| "file-reload" \| "<cpId>" }`                                                           | Leave an event room.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `config.get`                                                         | `{}`                                                                                                                                                          | Daemon-wide simulator config (the global settings the web console edits), or `null`.                                                                                                                                                                                                                                                                                                                                                                                                        |
| `config.save`                                                        | `{ "config": object \| null }`                                                                                                                                | Replace the daemon-wide simulator config; `null` clears it.                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `scenario.templates`                                                 | `{}`                                                                                                                                                          | Built-in template catalogue (`id`, `name`, `description`, `targetType`) — the daemon-level twin of the CP-scoped `list_scenario_templates`; what the MCP `scenario_templates` tool calls.                                                                                                                                                                                                                                                                                                   |
| `scenario.definitions.list` / `.save` / `.replace` / `.delete`       | `{ "cpId", "connectorId" }` (`connectorId` is `null` for a charge-point-level scenario) plus `definition` / `definitions[]` / `definitionId`                  | CRUD over persisted scenario definitions for one connector — the web console's scenario library; `list_scenarios` / `load_scenario` are the run-time view of the same rows.                                                                                                                                                                                                                                                                                                                 |
| `scenario.runs.list`                                                 | `{ "runId"?, "cpId"?, "connectorId"?, "scenarioId"?, "verdict"?, "executionState"?, "limit"?, "offset"? }`                                                    | Finished scenario runs across charge points, newest first, filtered and paged — see [Scenario run history](#scenario-run-history) (#388).                                                                                                                                                                                                                                                                                                                                                   |
| `timeline.get`                                                       | `{ "cpId": string, "connectorId"?, "runId"?, "incidentId"?, "kinds"?, "limit"?, "offset"?, "order"? }`                                                        | A charge point's [operational timeline](operational-timeline.md) as `{ version, entries, total }`, filtered and windowed like `logs.get`; an unknown `cpId` is `not_found` (#448).                                                                                                                                                                                                                                                                                                          |
| `sessions.list`                                                      | `{ "cpId"?: string, "labels"?: object, "startedFrom"?, "startedTo"?, "connectorId"?, "outcomes"?, "limit"?, "offset"?, "order"? }`                            | A charge point's, or without `cpId` every charge point's ([fleet-wide](charging-sessions.md#reading-it), `labels` narrows it, #489), [charging sessions](charging-sessions.md) as `{ sessions, total }` by start time, newest first by default; `limit` 1–500 (default 50) takes the newest, `offset` pages back, `order` orders the page only, like `logs.get`; an unknown `cpId` is `not_found` (#447).                                                                                   |
| `cp.config_keys.get`                                                 | `{ "cpId": string, "keys"?: string[] }`                                                                                                                       | [Configuration keys](#configuration-keys-612) of a running charge point as `{ keys: [{ key, value, type, readonly, component?, variable?, instance?, mutability? }], unknown }`; `keys` absent or empty lists all (#612).                                                                                                                                                                                                                                                                   |
| `cp.config_keys.set`                                                 | `{ "cpId": string, "key": string, "value": string }`                                                                                                          | Write one [configuration key](#configuration-keys-612); answers `{ key, status }` with `Accepted` or `RebootRequired`; `not_found` for an unknown key, `invalid_params` for a read-only key or a refused value (#612).                                                                                                                                                                                                                                                                      |
| `cp.monitors.get`                                                    | `{ "cpId": string }`                                                                                                                                          | Read-only view of a running charge point's [variable monitoring](variable-monitoring.md#local-view-1156): `{ supported, level, base, monitors[] }`; `supported` is false (and `monitors` empty) on a 1.6 station; `not_found` for an unknown charge point (#1156). Reachable through MCP `call_method` only.                                                                                                                                                                                |
| `connector_settings.auto_meter.get` / `.save`                        | `{ "cpId", "connectorId" }` (+ `config` on save)                                                                                                              | Persisted automatic-meter-value config per connector (`connector_settings` table); `set_auto_meter_config` is the CP-scoped live equivalent.                                                                                                                                                                                                                                                                                                                                                |
| `connector_settings.auto_traffic.get` / `.save`                      | `{ "cpId", "connectorId" }` (+ `config` on save)                                                                                                              | Persisted [background-traffic](#background-traffic) config per connector (`connector_settings` table, schema v10); `set_auto_traffic_config` is the CP-scoped live equivalent.                                                                                                                                                                                                                                                                                                              |
| `connector_settings.soc_meter_sync.get` / `.save`                    | `{ "cpId", "connectorId" }` (+ `enabled` on save)                                                                                                             | Persisted SoC↔meter sync flag: one simulator-wide value in `kv`; `cpId` / `connectorId` are accepted but not used.                                                                                                                                                                                                                                                                                                                                                                          |
| `ev_settings.apply_default`                                          | `{ "settings": object }`                                                                                                                                      | Push default EV settings onto every connector of every CP that has no explicit / scenario override (issue #105). Distinct from the per-CP `set_ev_settings`, which always marks an override.                                                                                                                                                                                                                                                                                                |
| `network_sim.*`                                                      | see [Network simulation → RPC methods](network-simulation.md#rpc-methods)                                                                                     | Global / per-CP fault-injection config and manual disconnect trigger.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `network_sim.cellular.*`                                             | see [Network simulation → SIM-scoped service](network-simulation.md#sim-scoped-service-and-throttling-930) (`get`, `save { policies }`, `status`)             | SIM-scoped service and throttling policies (#930).                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `modem.get` / `modem.command`                                        | see [Cellular modem and SIM](cellular-modem.md) (`cpId`, `command`, `sim?`, `networkInterface?`)                                                              | Read and change a charge point's SIM (#928).                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `power.loss` / `power.restore`                                       | see [Power loss and transaction recovery](power-loss.md) (`cpId`, `restoreAfterMs?`, `transactions?`, `txResumptionTimeoutSeconds?`)                          | Simulate a power loss and its recovery (#455).                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `fault.raise` / `fault.clear` / `fault.list`                         | see [Hardware faults](hardware-faults.md) (`cpId`, `connectorId?`, `mrec?`, `errorCode?`, `severity?`, ...)                                                   | Raise, clear and list stateful hardware faults (#1154).                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `vehicle_profiles.list` / `.save` / `.delete`                        | see [Vehicle profiles and catalog](#vehicle-profiles-and-catalog)                                                                                             | Saved [vehicle profiles](vehicle-profiles.md) (#458).                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `vehicle_catalog.*`                                                  | see [Vehicle profiles and catalog](#vehicle-profiles-and-catalog)                                                                                             | Search and read the vehicle catalog through the daemon, with the daemon's API key ([Open EV Directory](../entities/open-ev-directory.md)).                                                                                                                                                                                                                                                                                                                                                  |
| Method                                                               | Params                                                                                                                                                        | Result / purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------             | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------                                                                                   |
| `cp.list`                                                            | `{ "labels"?: object }`                                                                                                                                       | Array of redacted CP registry items; `labels` keeps only the CPs carrying every pair ([Charge-point labels](#charge-point-labels)).                                                                                                                                                                                                                                                                                                                                                         |
| `cp.create`                                                          | See [cp.create parameters](#cpcreate-parameters) below                                                                                                        | Create a CP; `autoConnect: true` connects it after creation.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `cp.create_many`                                                     | See [cp.create_many](#cpcreate_many--the-batch-fields) below                                                                                                  | Create N CPs sharing every parameter but the generated id. Partial success is a normal result.                                                                                                                                                                                                                                                                                                                                                                                              |
| `cp.probe`                                                           | See [cp.probe](#cpprobe--connection-check-before-creating-1132) below                                                                                         | One handshake with the station's settings, then closed; no OCPP message, nothing created. The verdict `{ ok, code, stage, url, message, hint?, … }` is the result.                                                                                                                                                                                                                                                                                                                          |
| `blueprint.list` / `.save` / `.delete`                               | See [Blueprints](#blueprints) below                                                                                                                           | Named, reusable CP hardware descriptions; instantiate with `cp.create_many { blueprintId }`.                                                                                                                                                                                                                                                                                                                                                                                                |
| `tls_root.list` / `.import` / `.delete`                              | See [TLS root registry](#tls-root-registry-1143) below                                                                                                        | Public CA certificates, by SHA-256 fingerprint; nothing connects differently yet (#1143)                                                                                                                                                                                                                                                                                                                                                                                                    |
| `fleet.template.list` / `.get` / `.save` / `.delete`, `fleet.create` | See [Fleet templates](fleet-templates.md)                                                                                                                     | Describe a heterogeneous fleet once (blueprint, scenario, EV, network simulation, labels per charge point) and instantiate it; partial success is a normal result of `fleet.create`.                                                                                                                                                                                                                                                                                                        |
| `cp.update`                                                          | Same as `cp.create`                                                                                                                                           | Replace an existing CP config and **rebuild** the CP (its socket closes); `autoConnect: true` reconnects it after update. Omitted `labels` are kept.                                                                                                                                                                                                                                                                                                                                        |
| `cp.labels.set`                                                      | `{ "cpId": string, "labels": object }`                                                                                                                        | Replace a CP's labels in place, without the rebuild `cp.update` does ([Charge-point labels](#charge-point-labels)).                                                                                                                                                                                                                                                                                                                                                                         |
| `cp.behaviors.set`                                                   | `{ "cpId": string, "behaviors": string[] \| null, "behaviorParams"?: object }`                                                                                | `{ cpId, behaviors }`: change which loaded behaviors a CP runs, in place; ids only ([Behaviors](#behaviors)).                                                                                                                                                                                                                                                                                                                                                                               |
| `behavior.list`                                                      | `{}`                                                                                                                                                          | `{ behaviors: [{ id, file }], watching, defaults: [{ id, actions }] }` ([Behaviors](#behaviors)).                                                                                                                                                                                                                                                                                                                                                                                           |
| `behavior.reload`                                                    | `{}` (no other field is accepted)                                                                                                                             | `{ files: [...] }`: re-read the files given at start and apply the changed ones ([Behaviors](#behaviors)).                                                                                                                                                                                                                                                                                                                                                                                  |
| `cp.scenario.run`                                                    | `{ "labels": object, "connector": number, "templateId": string, "evSettings"?: object, "strict"?: boolean, "once"?: boolean }`                                | `{ matched, started: [{ cpId, scenarioId }], failed }`: `run_scenario_template` on every CP carrying every pair; a non-empty selector is required ([Scenario on a group](#charge-point-labels)).                                                                                                                                                                                                                                                                                            |
| `cp.network_sim.save`                                                | `{ "labels": object, "config": NetworkSimLayerConfig \| null }`                                                                                               | `{ matched, succeeded, failed: [{ cpId, reason }] }`: `network_sim.cp.save` on every CP carrying every pair; a non-empty selector is required; a SOAP CP fails with `soap_unsupported` ([Network simulation on a group](#charge-point-labels)).                                                                                                                                                                                                                                             |
| `cp.bulk`                                                            | `{ "labels": object, "action": "connect" \| "disconnect" \| "reset" }`                                                                                        | `{ matched, succeeded, failed }`: run the action on every CP carrying every pair; a non-empty selector is required ([Charge-point labels](#charge-point-labels)).                                                                                                                                                                                                                                                                                                                           |
| `cp.delete`                                                          | `{ "cpId": string, "stopTransactions"?: boolean, "reason"?: string }`                                                                                         | Remove a CP from the registry and delete its rows from every `cp_id`-keyed table, stored logs included ([State persistence](state-persistence.md)). With `stopTransactions: true` its running transactions are stopped first ([Stopping transactions on close](#stopping-transactions-on-close)).                                                                                                                                                                                           |
| `logs.get`                                                           | `{ "cpId": string, "limit"?: number, "offset"?: number, "order"?: "asc" \| "desc" }`                                                                          | Return persisted logs, or the in-memory log buffer when no state DB is configured. `limit` takes the **most recent** N; see [Log format → Log windowing](log-format.md#log-windowing).                                                                                                                                                                                                                                                                                                      |
| `logs.clear`                                                         | `{ "cpId": string }`                                                                                                                                          | Delete persisted logs for the CP.                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `state.reset`                                                        | `{}`                                                                                                                                                          | Drop in-memory CPs and clear simulator-owned state DB tables while preserving schema ([State persistence → Reset](state-persistence.md#reset)).                                                                                                                                                                                                                                                                                                                                             |
| `server.shutdown`                                                    | `{}`                                                                                                                                                          | Request daemon shutdown.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `server.info`                                                        | `{}`                                                                                                                                                          | Daemon facts a client needs before shaping a request: `version` and the SOAP public base (`soap.publicBaseUrl`, `soap.path`, `soap.tunnel`) a SOAP CP created without `soapCallbackUrl` derives one from (#183).                                                                                                                                                                                                                                                                            |
| `clock.get`                                                          | `{}`                                                                                                                                                          | The shared simulated clock of the daemon: `{ kind: "real" \| "scaled", scale, now, wallNow, origin }` (ISO 8601 UTC). `kind: "real"` is a daemon without `--time-scale` / `--time-origin`. See [Simulated time](simulated-time.md).                                                                                                                                                                                                                                                         |
| `clock.set`                                                          | `{ "scale"?: number, "now"?: ISO string \| epoch ms }` (one at least)                                                                                         | Change the pace and/or move the time of the shared clock for every charge point at once; answers like `clock.get`. Time stays continuous across a `scale` change; a `now` jump forward fires every timer it passes, in due order. `invalid_params` on a daemon on the platform clock. See [Simulated time](simulated-time.md).                                                                                                                                                              |
| `events.subscribe`                                                   | `{ "scope": "*" \| "registry" \| "config" \| "scenario-definitions" \| "file-reload" \| "<cpId>" }`                                                           | Join event rooms and return an atomic snapshot; see [Event push and rooms](#event-push-and-rooms) for what each scope delivers.                                                                                                                                                                                                                                                                                                                                                             |
| `events.unsubscribe`                                                 | `{ "scope": "*" \| "registry" \| "config" \| "scenario-definitions" \| "file-reload" \| "<cpId>" }`                                                           | Leave an event room.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `config.get`                                                         | `{}`                                                                                                                                                          | Daemon-wide simulator config (the global settings the web console edits), or `null`.                                                                                                                                                                                                                                                                                                                                                                                                        |
| `config.save`                                                        | `{ "config": object \| null }`                                                                                                                                | Replace the daemon-wide simulator config; `null` clears it.                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `scenario.templates`                                                 | `{}`                                                                                                                                                          | Built-in template catalogue (`id`, `name`, `description`, `targetType`) — the daemon-level twin of the CP-scoped `list_scenario_templates`; what the MCP `scenario_templates` tool calls.                                                                                                                                                                                                                                                                                                   |
| `scenario.definitions.list` / `.save` / `.replace` / `.delete`       | `{ "cpId", "connectorId", … }` plus `definition` / `definitions[]` / `definitionId`                                                                           | CRUD over persisted scenario definitions for one connector — the web console's scenario library; `list_scenarios` / `load_scenario` are the run-time view of the same rows.                                                                                                                                                                                                                                                                                                                 |
| `scenario.runs.list`                                                 | `{ "runId"?, "cpId"?, "connectorId"?, "scenarioId"?, "verdict"?, "executionState"?, … }`                                                                      | Finished scenario runs across charge points, newest first, filtered and paged — see [Scenario run history](#scenario-run-history) (#388).                                                                                                                                                                                                                                                                                                                                                   |
| `timeline.get`                                                       | `{ "cpId": string, "connectorId"?, "runId"?, "incidentId"?, "kinds"?, … }`                                                                                    | A charge point's [operational timeline](operational-timeline.md) as `{ version, entries, total }`, filtered and windowed like `logs.get`; an unknown `cpId` is `not_found` (#448).                                                                                                                                                                                                                                                                                                          |
| `sessions.list`                                                      | `{ "cpId"?: string, "labels"?: object, "startedFrom"?, "startedTo"?, "connectorId"?, "outcomes"?, "limit"?, "offset"?, "order"? }`                            | A charge point's, or without `cpId` every charge point's ([fleet-wide](charging-sessions.md#reading-it), `labels` narrows it, #489), [charging sessions](charging-sessions.md) as `{ sessions, total }` by start time, newest first by default; `limit` 1–500 (default 50) takes the newest, `offset` pages back, `order` orders the page only, like `logs.get`; an unknown `cpId` is `not_found` (#447).                                                                                   |
| `cp.config_keys.get`                                                 | `{ "cpId": string, "keys"?: string[] }`                                                                                                                       | [Configuration keys](#configuration-keys-612) of a running charge point as `{ keys: [{ key, value, type, readonly, component?, variable?, instance?, mutability? }], unknown }`; `keys` absent or empty lists all (#612).                                                                                                                                                                                                                                                                   |
| `cp.config_keys.set`                                                 | `{ "cpId": string, "key": string, "value": string }`                                                                                                          | Write one [configuration key](#configuration-keys-612); answers `{ key, status }` with `Accepted` or `RebootRequired`; `not_found` for an unknown key, `invalid_params` for a read-only key or a refused value (#612).                                                                                                                                                                                                                                                                      |
| `cp.monitors.get`                                                    | `{ "cpId": string }`                                                                                                                                          | Read-only view of a running charge point's [variable monitoring](variable-monitoring.md#local-view-1156): `{ supported, level, base, monitors[] }`; `supported` is false (and `monitors` empty) on a 1.6 station; `not_found` for an unknown charge point (#1156). Reachable through MCP `call_method` only.                                                                                                                                                                                |
| `connector_settings.auto_meter.get` / `.save`                        | `{ "cpId", "connectorId" }` (+ `config` on save)                                                                                                              | Persisted automatic-meter-value config per connector (`connector_settings` table); `set_auto_meter_config` is the CP-scoped live equivalent.                                                                                                                                                                                                                                                                                                                                                |
| `connector_settings.auto_traffic.get` / `.save`                      | `{ "cpId", "connectorId" }` (+ `config` on save)                                                                                                              | Persisted [background-traffic](#background-traffic) config per connector (`connector_settings` table, schema v10); `set_auto_traffic_config` is the CP-scoped live equivalent.                                                                                                                                                                                                                                                                                                              |
| `connector_settings.soc_meter_sync.get` / `.save`                    | `{ "cpId", "connectorId" }` (+ `enabled` on save)                                                                                                             | Persisted SoC↔meter sync flag: one simulator-wide value in `kv`; `cpId` / `connectorId` are accepted but not used.                                                                                                                                                                                                                                                                                                                                                                          |
| `ev_settings.apply_default`                                          | `{ "settings": object }`                                                                                                                                      | Push default EV settings onto every connector of every CP that has no explicit / scenario override (issue #105). Distinct from the per-CP `set_ev_settings`, which always marks an override.                                                                                                                                                                                                                                                                                                |
| `network_sim.*`                                                      | see [Network simulation → RPC methods](network-simulation.md#rpc-methods)                                                                                     | Global / per-CP fault-injection config and manual disconnect trigger.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `network_sim.cellular.*`                                             | see [Network simulation → SIM-scoped service](network-simulation.md#sim-scoped-service-and-throttling-930) (`get`, `save { policies }`, `status`)             | SIM-scoped service and throttling policies (#930).                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `modem.get` / `modem.command`                                        | see [Cellular modem and SIM](cellular-modem.md) (`cpId`, `command`, `sim?`, `networkInterface?`)                                                              | Read and change a charge point's SIM (#928).                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `power.loss` / `power.restore`                                       | see [Power loss and transaction recovery](power-loss.md) (`cpId`, `restoreAfterMs?`, `transactions?`, `txResumptionTimeoutSeconds?`)                          | Simulate a power loss and its recovery (#455).                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `fault.raise` / `fault.clear` / `fault.list`                         | see [Hardware faults](hardware-faults.md) (`cpId`, `connectorId?`, `mrec?`, `errorCode?`, `severity?`, ...)                                                   | Raise, clear and list stateful hardware faults (#1154).                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `electrical.limit.*`, `electrical.snapshot`                          | see [External electrical limits](#external-electrical-limits-931) (`cpId`, `connectorId`, `source`, `maxPowerW?`, `maxCurrentA?`, …)                          | Cap a connector from outside the CSMS, with a lease (#931).                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `vehicle_profiles.list` / `.save` / `.delete`                        | see [Vehicle profiles and catalog](#vehicle-profiles-and-catalog)                                                                                             | Saved [vehicle profiles](vehicle-profiles.md) (#458).                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `vehicle_catalog.*`                                                  | see [Vehicle profiles and catalog](#vehicle-profiles-and-catalog)                                                                                             | Search and read the vehicle catalog through the daemon, with the daemon's API key ([Open EV Directory](../entities/open-ev-directory.md)).                                                                                                                                                                                                                                                                                                                                                  |

`server.info` also reports `vehicleCatalog: { provider: "open-ev-directory",
configured, authenticated }` (#458): whether the daemon has a catalog URL and
an API key — never the key. A daemon older than #458 omits it.

`server.info` also reports `contractVersion` (#111), the version of the
control-plane contract as `MAJOR.MINOR` (currently `2.2`), independent of the
app `version`. A new method, a new optional parameter or a new result field
raises MINOR; a removal, a rename past its alias period or a parameter that
becomes required raises MAJOR, and so does a change that refuses input the daemon used to accept. A client compares the MAJOR part. A daemon older
than #111 omits it.

`server.info` also reports `clock`, the answer of `clock.get` (the stations' simulated
time, its pace and its origin), read when the call is made. A daemon older than contract
2.2 omits it.

What `2.0` changed: a request that carries a key its method does not declare
is refused with `invalid_params` naming the key (before, the key was dropped
without a word); `"$lenient": true` in `params` keeps the old behaviour. `1.1` was the first value, in v0.11.0.

### Machine-readable contract (JSON Schema)

`packages/contracts/schema/control-plane.schema.json` describes the whole
surface in JSON Schema (draft-07), generated from the zod contracts, so a
harness in any language can validate what it sends and receives (#111, #1162):

- `definitions["<method>.params"]` and `["<method>.result"]` for every method
  (a method whose parameters or result is a shared shape points at
  `input.*` / `output.*` instead; follow `x-methods`);
- `x-methods`: every method in contract order with `explicit` (daemon-level,
  no `cpId`), `socketOnly` (not reachable through MCP `call_method`) and the
  `$ref` of its parameters and result;
- `rpc.request`, `rpc.ack` and `event.envelope`, the Socket.IO envelopes;
- `x-contractVersion`, the same value `server.info` reports.

Parameters are described as a client sends them (defaults may be omitted),
results as the daemon answers. Refinements zod cannot express (cross-field
rules) are not in the file; the daemon still enforces them. The file is
regenerated with `bun run scripts/control-plane-schema.ts --write`;
`--check` exits 1 when it is stale, and a test fails on a stale file. A test
also validates a live daemon session against it.

`ev_settings.apply_default` merges its `settings` onto the built-in default EV
settings (#333), as `set_ev_settings` merges its patch onto the connector's
current settings. After a partial payload, `get_ev_settings` reads an omitted
required field (`modelName`, `batteryCapacityKwh`, `maxChargingPowerKw`,
`initialSoc`, `targetSoc`) back as its built-in value, and an omitted optional
field (`chargingCurve`, the electrical model) back as absent — nothing of an
earlier default or override carries over. Before #333 the payload replaced the
settings wholesale, so an omitted required field disappeared from the
connector. A connector with an explicit or scenario override still ignores the
call, and a `null` for a required field is still refused with `invalid_params`
and changes nothing.

### Stopping transactions on close

`cp.delete` and `disconnect` close a charge point with its transactions still open and send nothing about them,
as a station that loses power would. A CSMS then sees the sessions end only by their absence. With
`stopTransactions: true` the daemon first stops every running transaction of that charge point, as
`--shutdown-stop-transactions` does for all of them at shutdown ([Daemon](../entities/daemon.md#shutdown-and-restore)),
and waits for the answers before it closes it:

- OCPP 1.6: StopTransaction.req with `reason` (§6.48, §7.41 Reason); 2.x: TransactionEvent `Ended` with
  `transactionInfo.stoppedReason` = `reason` (2.0.1 E06, ReasonEnumType) and `triggerReason` `AbnormalCondition`,
  the trigger the shutdown stop uses: `StopAuthorized`, the `stop_transaction` default, would claim an EV driver
  asked.
- `reason` takes the values of `stop_transaction` (`STOP_REASONS`); default `Other`, the shutdown stop's. `Local`
  means "stopped locally on request of the user at the Charge Point" and `Remote` a CSMS stop; an operator taking
  the simulated station away is neither. Name either one if your CSMS should see it.
- The wait ends when every stop is answered (CALLRESULT or CALLERROR) or after the daemon's `--shutdown-wait-ms`
  (default 5000), whichever comes first; a transaction opened during the wait is stopped too. Then the charge
  point is removed or disconnected, answered or not. Only the answers to the stops this call sent count; a stop
  sent meanwhile by something else (a scenario, a replayed queue) does not end the wait. A stop of an offline
  charge point is queued and not waited for; on `cp.delete` it is removed with the charge point. A stop of an
  OCPP-S (SOAP) charge point is sent but not waited for: its answer is not observed.
- The wait and the close apply to the charge point registered when the call started. When a `cp.update` of the
  same `cpId` replaces it during the wait, the replacement is left as is (not stopped, removed or disconnected)
  and the call fails with `unavailable`.
- `--shutdown-stop-transactions` does not apply: per charge point the stop is asked for on each call.

`cp.bulk` with `action: "disconnect"` has no such option.

### Scenario run history

(Local mode keeps the same history in the browser's sql.js database, #394;
see [Local vs Remote mode](local-vs-remote-mode.md).)

Every finished scenario run — natural end, error or operator stop — leaves its
report (the object [`scenario_report`](#cp-command-methods) returns) in the
daemon's run history (#388). A run that is still in flight when its scenario
is deleted or replaced, or when the charge point is edited, is discarded
without a verdict and leaves no report. One history serves the whole daemon:

- **Storage.** With `--state-db` it is the `scenario_runs` table
  ([State persistence](state-persistence.md#tables)), so the history and every
  report survive a restart. Without it the history is in memory and lost on
  exit.
- **Retention.** At most **100 runs per charge point**: recording a run past
  the cap evicts that charge point's oldest run, never another charge point's.
  `cp.delete` drops the charge point's runs and `state.reset` drops them all.
  Deleting or replacing a scenario does not — a run outlives its definition.
- **`scenario.runs.list`** returns `{ runs, total }`. `runs` are summaries —
  `runId`, `cpId`, `connectorId`, `scenarioId`, `scenarioName`, `startedAt`,
  `endedAt`, `durationMs`, `executionState` (`completed` / `error`), `stopped`,
  `verdict`, `conformanceVerdict`, `compatibilityVerdict`, `timeoutNodeId`,
  `errorCount` and `assertions: { total, failed }` — newest first by start
  time. Every filter is an exact match and they combine; a filter never returns
  another charge point's, connector's or scenario's run. `runId` finds one run
  wherever it sits in the history (a run id is unique per charge point, so add
  `cpId` to be exact). `total` counts the filtered runs before paging. `limit`
  defaults to 50 and is capped at 200; `offset` skips the newest runs. An
  out-of-range `limit`, an empty `runId`, an unknown `verdict` /
  `executionState` or a `connectorId` below 1 is `invalid_params`.
- **Detail.** A summary carries no transcript; `scenario_report` with the
  run's `cpId`, `connector`, `scenarioId` and `runId` returns the full report.
  Without `runId` it still returns the scenario's latest recorded run.
- **Refresh signal.** Recording a run emits `scenario_run_recorded`
  (`connectorId`, `scenarioId`, `runId`) on the charge point's event stream
  ([CLI → Events](../entities/cli.md#events)) after the write, so a client that
  re-lists on it sees the run. A failed write never fails the run: the run's
  report is lost and an error lands on the charge point's log (`logs.get`).
- **`stopped`** is `true` when an operator stopped the run; a report recorded
  before the field existed has none, which reads as not stopped.

Local mode records the same runs in the browser database ([Local vs Remote mode](local-vs-remote-mode.md)).

### Vehicle profiles and catalog

Daemon-level methods (no `cpId`) behind the console's **Vehicle profiles**
card (#458); the model is described in [Vehicle profiles](vehicle-profiles.md),
the catalog in [Open EV Directory](../entities/open-ev-directory.md). Schemas
are in [`packages/contracts/src/vehicle.ts`](../../packages/contracts/src/vehicle.ts).

| Method                          | Params                             | Result                                                                                                            |
| ------------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `vehicle_profiles.list`         | `{}`                               | Every saved profile, by name then id.                                                                             |
| `vehicle_profiles.save`         | `{ "profile": VehicleProfile }`    | Insert or replace by `id`; returns what was stored (fields the schema does not name are dropped).                 |
| `vehicle_profiles.delete`       | `{ "id": string }`                 | `{ "ok": true }`; `not_found` when no profile has that id.                                                        |
| `vehicle_catalog.list_makes`    | `{}`                               | Every make: `{ id, name, modelCount }[]`.                                                                         |
| `vehicle_catalog.search_models` | `{ "makeId"?, "model"?, "page"? }` | A page of models (`{ items, page, totalPages, totalItems }`, `page` 0-based); `model` is an id or part of a name. |
| `vehicle_catalog.list_variants` | `{ "modelId": string, "page"? }`   | A page of variant summaries (sources, curve count).                                                               |
| `vehicle_catalog.get_variant`   | `{ "variantId": string }`          | The variant with every source record and every DC curve, side by side.                                            |

- **Bounds.** A profile's curve holds at most 512 points, and the store
  holds at most 1,000 profiles: saving a new one past the cap is
  `invalid_params` (replacing an existing id is not refused). `makeId`,
  `modelId` and `variantId` are letters, digits, `_` and `-` only; anything
  else (`..`, `/`) is `invalid_params` and reaches no catalog path.
- **Catalog errors.** With import turned off (`--oed-base-url none`) every
  `vehicle_catalog.*` call answers `unavailable` with a message naming
  `--oed-base-url none` / `OED_BASE_URL=none`. Otherwise a catalog failure keeps its meaning —
  `unauthorized`, `not_found`, `rate_limited` (with `retryAfterSeconds` when
  known), `timeout` — a request the catalog rejected is `invalid_params`, and
  an unreachable, failing or malformed catalog is `unavailable`
  ([full mapping](../entities/open-ev-directory.md#errors)). No message
  contains the API key.
- **No events.** These methods push nothing: a client re-lists after its own
  writes.
- **MCP.** Reachable through `call_method` only; there is no curated tool
  ([MCP endpoint](../entities/mcp-endpoint.md#generic-escape-hatch)).

### Configuration keys (#612)

`cp.config_keys.get` and `cp.config_keys.set` (MCP: `get_config_keys`,
`set_config_key`; console: the CP page's **Configuration** tab) read and write
the OCPP configuration of a running charge point without a scenario
`ConfigSet` node or a CSMS. A key is addressed by its `ConfigurationStore`
name, which for 1.6 is the 1.6 key. A write goes through
`ConfigurationStore.applyChange`, the path `ChangeConfiguration` and
`SetVariables` use, so the value is validated (type, bounds, allowed values),
persisted when a state database is configured and applied live.

| Version | What is listed and writable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.6     | Every store key; `readonly` is the key's flag, the `readonly` field of `KeyValue` (OCPP 1.6 §7.29): false if the value can be set with `ChangeConfiguration`.                                                                                                                                                                                                                                                                                                                                                                   |
| 2.x     | Only keys the [Device Model registry](../entities/device-model.md) registers, each with its `component`, `variable`, `instance` and `mutability`; the registry decides writability (`MutabilityEnumType`, 2.0.1 Part 2 §3.58; a ReadOnly variable is refused as in B05.FR.09). A store key outside the registry is `unknown` when a read names it, is left out of a read without `keys` (so `unknown` is empty then), and is `not_found` for a write (#569: a variable without simulated behavior is ReadOnly or unregistered). |

Failures use the existing closed codes: an unknown key (or charge point) is
`not_found`; a read-only key, or a value the key refuses, is `invalid_params`
with the reason in the message; a value longer than 500 characters (1.6, the `KeyValue.value` CiString500) or 1000 (2.x, `attributeValue`) is refused as `invalid_params`, because a longer one would break the next `GetConfiguration` / `GetVariables` answer. An accepted write answers `Accepted`, or
`RebootRequired` for the keys that only take hold after a reboot
(`SecurityProfile`, `ChargingScheduleMaxPeriods`; the 1.6 §5.3
`ChangeConfiguration` rule for a change that needs a reboot, 2.0.1 Part 2 §3.79 `SetVariableStatusEnumType`). A
write-only value (`AuthorizationKey`) is never returned: `value` is empty and `mutability` is `WriteOnly` (also on 1.6). A write is logged on the `Configuration` channel (`Operator set <key>='<value>' → <status>`, a write-only value replaced by `[redacted]`), as a CSMS `ChangeConfiguration` is.

### Configuration change events and monitors (#1156)

A configuration key that changes value pushes a `config_changed` event
(`{ key, value }`, see the [CLI event list](../entities/cli.md#events)) to the
charge point's room, whichever side wrote it: the CSMS, `cp.config_keys.set` or
a scenario. A write-only value is redacted, a refused write sends nothing, and
station runtime values are not configuration and send nothing. The station's
own monitors, monitoring level and base are read with `cp.monitors.get`; the
CSMS-side `SetVariableMonitoring` / `ClearVariableMonitoring` stay the only way
to change them.

### External electrical limits (#931)

A site energy or load management system that is not the CSMS caps a
connector with `electrical.limit.*` (MCP: `call_method`). The limit is one
more independent term of the connector's operating point, next to the
charging profile, the charger's hardware cap and the vehicle: the tightest
binds, and the profile, the EV settings and the OCPP configuration are never
written, so nothing changes on the wire except what the lower power itself
changes (`Power.Active.Import`, `Power.Offered`, `Current.Import`, the energy
register). With no limit the station behaves exactly as before. Design and
the deferred parts: [EMS / LMS co-simulation](../analyses/ems-lms-cosimulation-interop.md).

| Method                   | Params                                                                                                  | Answer                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `electrical.limit.set`   | `cpId`, `connectorId` (≥ 1), `source`, `maxPowerW?`, `maxCurrentA?`, `side?`, `ttlMs?` or `validUntil?` | `{ limit, effective }`                   |
| `electrical.limit.renew` | `cpId`, `connectorId`, `source`, `ttlMs?` or `validUntil?`                                              | `{ limit, effective }`                   |
| `electrical.limit.clear` | `cpId`, `connectorId`, `source?` (absent: every source)                                                 | `{ cleared, effective }`                 |
| `electrical.limit.get`   | `cpId`, `connectorId?`                                                                                  | `{ limits[], connectors[] }` (effective) |
| `electrical.snapshot`    | `cpId`, `connectorId?`                                                                                  | `{ version: 1, cpId, at, connectors[] }` |

- **Owners.** `source` (`[a-z0-9._-]{1,64}`) owns its limit; the same source
  writing again replaces it, other sources are untouched (at most 8 per
  connector). Several sources combine by the minimum, so the order of writes
  does not matter.
- **Units.** `maxPowerW` and `maxCurrentA`, at least one; with both the lower
  after conversion wins. Amperes convert with the connector's own voltage,
  active phases and power factor, so the reported `Current.Import` reads the
  limit back. `side: "grid"` (default) caps the AC input: on a DC connector
  with a conversion efficiency the output is the cap times the efficiency.
  `side: "vehicle"` caps the output. On DC a current cap always applies to the
  DC output. A cap of 0 stops delivery but does not change the connector
  status.
- **Lease.** `ttlMs` (default 60 000, at most a day) or `validUntil`
  (simulation-clock epoch ms). When it runs out the limit falls away and the
  connector recovers at once; renew before then to keep it. With
  `onExpiry: { maxPowerW?, maxCurrentA? }` the limit falls back to that cap
  instead (same side), shown with `validUntil: null` and `fallback: true`; it
  holds until cleared or set again, and `renew` refuses it. Limits are in
  memory: an OCPP `Reset` or a WebSocket outage keeps them, a daemon restart
  drops them. A controller that disconnects changes nothing by itself.
- **`effective`** is read from the connector's operating point:
  `externalCapW` (vehicle side) and `boundW` (the tightest of profile,
  charger and external), `null` for no cap, and `limitedBy`.
- **Read model and event.** While a limit is active the daemon status
  carries `connectors[].electricalLimit` (`externalCapW`, `boundW`,
  `limitedBy`, `limits[]`); without one the field is absent. The CP event
  `electrical_limit` (`connectorId`, `reason`: `set` / `renew` / `clear` /
  `expire`, `externalCapW`, `boundW`, `limitedBy`, `limits`) is pushed when a
  change of the limits moves the effective cap or bound; a renewal or a looser
  second source that moves nothing stays quiet.
- **Snapshot.** `electrical.snapshot` reads, per connector and from the same
  operating point the energy register and MeterValues read: `ocppStatus`,
  `state` (`disconnected`, `connected`, `ready`, `charging`, `suspended`),
  `requestedW` (the vehicle's demand, `null` when it takes all it can),
  `offeredW`, `deliveredW` (vehicle side), `gridInputW` (AC input, DC
  conversion losses included), `currentA`, `offeredCurrentA`, `voltageV`,
  `phases`, `soc`, `energyImportWh` (the register), `bounds` (`scheduleW`,
  `chargerW`, `externalW`, `vehicleW`: the lower of the vehicle's ceiling and
  its demand; `null` for none), `limitedBy` and `limits[]`. `at` is the
  station's simulation-clock time. A read never creates the limit store.
- **Errors.** Unknown charge point or connector, or `renew` of a limit that
  does not exist: `not_found`. A request that breaks a rule above:
  `invalid_params` with the reason.
- **Not yet:** a station-wide (EVSE 0) limit, phase switching, a pause below the minimum current, step-mode
  time.

## Event push and rooms

Server-to-client push uses one Socket.IO event:

```js
socket.on("event", (envelope) => {
  // envelope.kind is "cp", "registry", "config", "scenario-definitions"
  // or "file-reload"
});
```

Every OCPP-J CSMS CALL, and every dispatchable SOAP one, is pushed as a
correlated `csms_call_received` / `csms_call_completed` pair — see [CLI → CSMS call events](../entities/cli.md#csms-call-events) (#396).

CP event envelope (the `evt` payloads are the CLI [event list](../entities/cli.md#events)):

```json
{
  "kind": "cp",
  "cpId": "CP001",
  "evt": {
    "event": "transaction_started",
    "data": { "connectorId": 1, "transactionId": 1234, "tagId": "TAG001" },
    "timestamp": "2026-05-25T10:00:00.000Z"
  }
}
```

With `--event-seq` the daemon adds `"seq": N` to every `kind: "cp"` envelope: per
charge point, 1 for the first event published for it and one more for each later
one, so a client can order events and see a gap (a jump means events were missed;
the counter restarts at 1 when the daemon restarts). Without the flag the key is
absent and the envelope is byte for byte the one above. `server.info` reports
`eventSeq: true` when it is on and omits the key otherwise.

Commissioning state for an orchestrator — `Connecting → Booting → Online` —
reads two events and nothing else: `connected` means the WebSocket opened (the
station is booting), and `boot_notification` carries the CSMS's answer to
`BootNotification.req` once it has been processed (`status`: `Accepted`,
`Pending` or `Rejected`, plus `interval` and `currentTime`). It is emitted once
per `BootNotification.conf` — first boot, reconnect (OCPP 1.x and SOAP; a 2.x
reconnect after a connection loss sends no `BootNotification` and so emits no
`boot_notification`, see [Reconnect without
BootNotification](ocpp-versions-and-transports.md#reconnect-without-bootnotification-ocpp-2x-702)),
retry after `Rejected` —
after the `connected` of that socket and before the `connector_status` /
`status_change` events the answer causes. One exception: a `connect` on a
socket that is already open sends no new `BootNotification.req`, but still
emits `connected` so a caller waiting on it unblocks. That `connected` is not a
new boot, and no `boot_notification` follows it: an orchestrator must keep the
state the last `boot_notification` gave, not fall back to Booting. The
converse also holds: a second `boot_notification` on the same socket, with no
`disconnected` / `connected` between, is a real boot — a retry after
`Rejected` and a CSMS `TriggerMessage` for `BootNotification` both re-send
`BootNotification.req` on the open socket. On 2.0.1 / 2.1 a
`TriggerMessage(BootNotification)` after an `Accepted` boot is answered
`Rejected` and sends nothing (F06.FR.17, #690); it stays `Accepted` while the
boot is `Pending`, `Rejected` or not yet answered. Do not infer registration from
`status_change`: it fires twice per accepted boot and on changes that are not
boots at all (#395).

Registry event envelope:

```json
{
  "kind": "registry",
  "change": "added",
  "cp": {
    "cpId": "CP001",
    "status": "Available",
    "wsUrl": "ws://localhost:9000/ocpp",
    "connectors": 1,
    "vendor": "Server-Vendor",
    "model": "Server-Model",
    "basicAuth": null,
    "bootNotification": null
  }
}
```

File-reload event envelope, pushed only by a daemon started with `--watch`
(#314) — see [Daemon → File hot-reload](../entities/daemon.md#file-hot-reload):

```json
{
  "kind": "file-reload",
  "event": "file-reloaded",
  "target": "id-tags",
  "path": "/srv/fleet/tags.json",
  "cpId": "CP001",
  "connectorId": null,
  "scenarioId": null,
  "outcome": "applied",
  "error": null
}
```

`outcome` is the whole contract, and a consumer should branch on it rather than
assume a reload took effect:

| `outcome`  | Meaning                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `applied`  | The re-read copy is live.                                                                                                                                                                                                                                                                                                                                                                           |
| `deferred` | The file parsed, but the charge point is mid-session; the new copy is held and installed when that session ends — when the transaction stops, when the in-flight run's cleanup completes, or when a `cp.update` rebuilds the charge point. Never dropped: a `deferred` is always followed by an `applied` or a `rejected` for that path unless the scenario, or its charge point, is removed first. |
| `rejected` | The file could not be read or did not parse. The previous good copy is untouched, and `error` says why.                                                                                                                                                                                                                                                                                             |

`target` is `"id-tags"` or `"scenario"`. `connectorId` and `scenarioId` are
non-null only for `"scenario"`; an idTag reload is charge-point wide. `path` is
always the **resolved absolute** path, and both it and `error` are bounded the
same way the `file` params that produce them are (64 KiB), so a legal Linux path
longer than 1 KiB cannot make a reload that already happened arrive as silence.

Subscribe with `events.subscribe`:

```js
const ack = await socket.timeout(30_000).emitWithAck("rpc", {
  method: "events.subscribe",
  params: { scope: "CP001" },
});
```

Scopes:

| Scope                    | Push events received                                                                                                                                         | Subscribe result snapshot                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `"*"`                    | **Everything the daemon pushes**: CP events for every CP, all registry changes, `config-changed`, `scenario-definitions-changed`, and `file-reloaded` (#314) | `snapshot.cps` for the registry and `snapshot.perCp` for every CP.                         |
| `"registry"`             | Registry `added`, `removed`, `updated`, and `reset` changes                                                                                                  | `snapshot.cps` for the registry and `snapshot.perCp` for every CP.                         |
| `"<cpId>"`               | CP events for that CP                                                                                                                                        | `snapshot.cps` still includes registry entries; `snapshot.perCp` includes the selected CP. |
| `"config"`               | `config-changed` pushes for the shared simulator config                                                                                                      | `snapshot.cps` only; `snapshot.perCp` is empty for this scope.                             |
| `"scenario-definitions"` | `scenario-definitions-changed` pushes, including the ones a `--watch` scenario reload produces (#314)                                                        | `snapshot.cps` only; `snapshot.perCp` is empty for this scope.                             |
| `"file-reload"`          | `file-reloaded` pushes from a `--watch` daemon (#314)                                                                                                        | `snapshot.cps` only; `snapshot.perCp` is empty for this scope.                             |

The subscribe ack is atomic: the room join and snapshot capture happen together,
so clients can apply the snapshot before processing subsequent `event` pushes.
The result is `{ "subscribed": ["*"], "snapshot": { "cps": [], "perCp": {} } }`
(over `rpc` it is the `result` of the ack). A `<cpId>` the registry does not
hold, or a socket already in 256 rooms, answers `invalid_params`.

## Authentication

When the daemon is started with `--web-console-basic-auth-user/pass`, the
Socket.IO handshake must carry the same credentials in `socket.handshake.auth`
(`{ username, password }`; `{ user, pass }` is accepted too), or an
`Authorization: Basic` header on the handshake request. A refused handshake
fails `connect` with the message `unauthorized`. See
[Access control → Authenticating to a protected daemon](access-control.md#authenticating-to-a-protected-daemon).

## End-to-end example (socket.io-client)

```js
// agent.mjs
import { io } from "socket.io-client";

const socket = io("http://127.0.0.1:9700", {
  path: "/socket.io/",
  // Include only when the daemon was started with
  // --web-console-basic-auth-user/pass.
  // auth: { username: "admin", password: "secret" },
});

function connect() {
  return new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("connect_error", reject);
  });
}

function rpc(request) {
  return socket
    .timeout(30_000)
    .emitWithAck("rpc", request)
    .then((ack) => {
      if (!ack.ok) {
        const err = new Error(ack.error.message);
        err.code = ack.error.code;
        throw err;
      }
      return ack.result;
    });
}

socket.on("event", (envelope) => {
  console.log("event", JSON.stringify(envelope));
});

await connect();

console.log(await rpc({ method: "cp.list", params: {} }));

await rpc({
  method: "cp.create",
  params: {
    cpId: "CP001",
    wsUrl: "ws://localhost:9000/ocpp",
    connectors: 1,
    autoConnect: true,
  },
});

const sub = await rpc({
  method: "events.subscribe",
  params: { scope: "CP001" },
});
console.log("snapshot", sub.snapshot);

await rpc({
  cpId: "CP001",
  method: "start_transaction",
  params: { connector: 1, tagId: "TAG001" },
});

await rpc({
  cpId: "CP001",
  method: "set_meter_value",
  params: { connector: 1, value: 1200 },
});

await rpc({
  cpId: "CP001",
  method: "stop_transaction",
  params: { connector: 1 },
});

await rpc({ method: "server.shutdown", params: {} });
socket.disconnect();
```

For a JVM/Testcontainers harness that drives this same control plane (start the
container, `cp.create`, `run_scenario`, assert the machine-readable verdict), see
[`examples/testcontainers-java/`](../sources/testcontainers-java-readme.md) (issue #111).
Prefer not to write a client at all? The bundled CLI's
[client modes](../entities/cli.md#4-client-modes---send----events----stop) and
the [MCP endpoint](../entities/mcp-endpoint.md) cover the common cases.

## Limits & roadmap

- One Socket.IO connection per client; `rpc` ack for commands; `event` push
  for CP and registry updates; TCP only.
- Removed: REST control endpoints, native WebSocket event streams, Unix-domain
  socket control listener ([migration guide](../analyses/rest-to-socketio-migration.md)).
- Future: bearer token auth or mTLS can be added at the HTTP/socket boundary
  without changing CP command method names.
