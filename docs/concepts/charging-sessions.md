---
title: Charging sessions
type: concept
summary: Version-independent read model of the transactions a charge point ran (OCPP 1.6 StartTransaction/StopTransaction and 2.x TransactionEvent map onto one ChargingSession), with derived duration and energy, the stop reason as sent, an outcome (active, completed, interrupted, failed), persistence in `charging_sessions` and restart reconciliation — read with `sessions.list`, the `list_charging_sessions` MCP tool or the console's Transactions tab.
sources:
  - packages/core/src/cp/domain/session/ChargingSession.ts
  - packages/core/src/cp/application/services/ChargingSessionRecorder.ts
  - packages/core/src/cp/domain/persistence/ChargingSessionRepository.ts
  - packages/core/src/cp/infrastructure/persistence/SqliteChargingSessionRepository.ts
  - packages/contracts/src/methods/daemonMethods.ts (sessions.list)
  - "issue #447"
  - "issue #491"
  - "issue #490"
  - "issue #488"
  - "issue #528"
  - "issue #549"
  - "issue #527"
  - packages/core/src/cp/domain/charge-point/ChargePoint.ts (evDisconnected delegate)
  - packages/core/src/cp/domain/charge-point/PlugInFlow.ts (evDisconnected, evPlugIn, evSetReady)
  - packages/core/src/cp/domain/connector/EvConnection.ts
  - packages/core/src/cp/domain/charge-point/resumeAfterEvseSuspension.ts
  - "issue #453"
related:
  - tariff-and-cost.md
  - operational-timeline.md
  - state-persistence.md
  - control-plane.md
  - ocpp-versions-and-transports.md
  - ../entities/mcp-endpoint.md
  - ../entities/web-console.md
  - ../entities/cli.md
  - local-vs-remote-mode.md
  - local-authorization.md
  - power-loss.md
  - smart-charging.md
updated: 2026-12-27
---

# Charging sessions

The [log](log-format.md) and the [operational timeline](operational-timeline.md)
show what happened on the wire and to the charge point, but neither answers
"which sessions ran, for how long, how much energy, how did each end?". OCPP
spells a session differently per version:

```text
OCPP 1.6:  StartTransaction → MeterValues → StopTransaction
OCPP 2.x:  TransactionEvent Started → Updated → Ended
```

The charging-session history ([#447](https://github.com/shiv3/ocpp-cp-simulator/issues/447))
is one normalized record per transaction, whatever version carried it. It is a
**read model** of what the charge point did, not a CSMS transaction database:
it has no tariff, price or billing field, and never will.

## The model

| Field                         | Meaning                                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `sessionId`                   | The session's own id (a UUID). Never a transaction id — see below.                                         |
| `cpId`, `connectorId`         | Where it ran.                                                                                              |
| `evseId`                      | OCPP 2.x EVSE id (the simulator gives each connector its own EVSE); `null` for 1.x.                        |
| `ocppVersion`                 | The charge point's version, e.g. `OCPP-1.6J`, `OCPP-2.0.1`.                                                |
| `transactionId`               | 1.6: the CSMS-assigned integer, as a string. 2.x: the station-minted id. `null` until known.               |
| `idTag`                       | The idTag / idToken the transaction started with, or `null`.                                               |
| `startedAt`, `endedAt`        | ISO 8601. `endedAt` is `null` while active, and when the end was never observed.                           |
| `durationMs`                  | `endedAt − startedAt`; `null` when either is unknown.                                                      |
| `meterStartWh`, `meterStopWh` | The connector's energy register at start and end; `meterStopWh` is `null` when the end was never observed. |
| `energyWh`                    | `meterStopWh − meterStartWh`; `null` when the end is unknown or the register went backwards.               |
| `stopReason`                  | As sent: the 1.6 StopTransaction `reason` (`Local` when omitted), or the 2.x `stoppedReason`.              |
| `triggerReason`               | 2.x Ended-event `triggerReason`; `null` for 1.x.                                                           |
| `authorizationStatus`         | The last id status the CSMS answered other than `Accepted`, or `null`.                                     |
| `outcome`                     | `active`, `completed`, `interrupted` or `failed` (below).                                                  |
| `tariffCost`                  | 2.x, when sent: the [tariff and cost](tariff-and-cost.md) the CSMS sent, final cost included.              |

**Transaction ids.** 1.6 sends StartTransaction with no id and learns the
CSMS's integer from the conf; until then the domain holds a `0` placeholder,
and a start that times out never gets one. 2.x mints the id itself, at the
first TransactionEvent. A session is therefore keyed by its own `sessionId`,
and `transactionId` fills in when it is known.

**Energy.** Derived from the simulator's own energy register (`meterValue` of
the connector, in Wh), read when the transaction starts and stops. It does not
depend on MeterValues frames having been sent or answered, so it is known for
every session whose end was observed, and `null` otherwise — never estimated.

## Outcomes

`classifyEndedSession` decides the outcome of an ended session from the stop
cause the domain recorded (the 2.x `stoppedReason` when one was named, else
the 1.6 reason; not the wire value, which folds `UnlockCommand` into `Other`
for 2.x):

| Outcome       | When                                                                                                                                                                                                                                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `active`      | The transaction is still running.                                                                                                                                                                                                                                  |
| `failed`      | The CSMS refused the start: it did not accept the id on the start and the station stopped on it (`DeAuthorized`, see below). An id a 2.x `Updated` answer withdraws mid-session ends it `interrupted`. A CALLERROR is not a refusal (see below).                   |
| `interrupted` | It ended with `EmergencyStop`, `HardReset`, `SoftReset`, `ImmediateReset`, `Reboot`, `PowerLoss`, `UnlockCommand`, `GroundFault`, `OvercurrentFault`, `PowerQuality`, `Timeout`, or `DeAuthorized` without a CSMS rejection; or its end was lost across a restart. |

A [power loss](power-loss.md) (#455) that the station ends after the reboot closes the session `interrupted` with `PowerLoss`; one it resumes keeps the session `active`.
| `completed` | Any other end: `Local`, `Remote`, `EVDisconnected`, `Other`, `EnergyLimitReached`, `SOCLimitReached`, `StoppedByEV`, … |

A rejected id the station kept the transaction open for
(`StopTransactionOnInvalidId` / `TxCtrlr/StopTxOnInvalidId` false) still ends
`completed`; its `authorizationStatus` keeps the CSMS's answer. The station
delivers no more energy on it (see below).

### Rejections and failed starts (#447)

Two domain gaps were closed so these outcomes can be told apart:

- **1.6 StartTransaction CALLERROR.** From #447 to #527 the station closed
  the transaction, went back to Available, emitted `transactionStartFailed`
  and recorded the session `failed`; #491 then detached the closed
  transaction so no stop path sent a StopTransaction.req with the
  placeholder `transactionId: 0` for it. Since #527 a CALLERROR is no longer
  a failed start: the station follows §3.7.1, resends the message and
  finally discards it, and the transaction keeps running (below). The
  `transactionStartFailed` event is gone. `ChargePoint.stopTransaction` still
  ignores a transaction whose stop time is already set, such as one restored
  from a `connector_runtime` snapshot persisted before #491.
- **1.6 `StopTransactionOnInvalidId` false (#736).** A non-Accepted
  StartTransaction.conf `idTagInfo` keeps the transaction open and, per
  §4.8 (errata 3.17), only stops the energy delivery: the connector goes to
  `SuspendedEVSE` and the energy register stops rising until the CSMS or the
  user stops the transaction. `MaxEnergyOnInvalidId` > 0 delivers that many
  Wh first (the connector goes `Charging`, then `SuspendedEVSE` once the
  allowance is used up). The default (`true`) still stops with `DeAuthorized`.
- **2.x `idTokenInfo`.** TransactionEvent.conf `idTokenInfo` used to be
  ignored. A status other than `Accepted` for a running transaction now
  mirrors 1.6 (#181): with `TxCtrlr/StopTxOnInvalidId` (default true) the
  station ends it with `triggerReason: Deauthorized` and
  `stoppedReason: DeAuthorized`; with it false the transaction stays open but
  the energy delivery stops (#696, E05.FR.02, C15.FR.06): the connector goes
  to `SuspendedEVSE`, the energy register stops rising, and the station sends
  one `TransactionEvent(Updated)` with `triggerReason: ChargingStateChanged`
  and `chargingState: SuspendedEVSE`. `TxCtrlr/MaxEnergyOnInvalidId` (the 1.6
  key `MaxEnergyOnInvalidId`, default `0`) delivers that many more Wh first
  (E05.FR.03; the register stops at that allowance, `unit: Wh` in
  GetBaseReport), then the same suspension. The hold also applies when the EV
  side was `SuspendedEV`, and a later request for `Charging` is reported as
  `SuspendedEVSE` while the hold lasts. The hold ends with the transaction
  and is not persisted: with `--state-db` a restart restores the transaction
  but the energy flows again. 2.x only; 1.6 errata 3.17 is not applied
  yet (#736). Either way `startTransactionNotAccepted` reports it.

In both versions the CSMS's answer is written to the transaction
(`Transaction.authorizationStatus`, persisted with it) before the station
stops on it, so the stop already carries its cause.

A CALLERROR answering a transaction-related message is not a failed start,
on any version: a 2.0.1 / 2.1 TransactionEvent (`Started`, `Updated` or
`Ended`; OCPP E13, #490), an OCPP-J 1.6 StartTransaction.req,
StopTransaction.req or MeterValues.req of a transaction (Part 2 §3.7.1,
#527), or the same three over OCPP-S 1.6 answered with a SOAP Fault or an
HTTP error status (#585). All of them treat it as a failure to process the message: the station
resends the message and finally discards it, and leaves the transaction as
it was: still running, or already stopped for a StopTransaction.req or an
`Ended` event (see
[Transaction message retries](ocpp-versions-and-transports.md#transaction-message-retries-ocpp-2x)
and [its 1.6 counterpart](ocpp-versions-and-transports.md#transaction-message-retries-ocpp-j-16)).
A 2.x TransactionEvent left unanswered within `MessageTimeout` is handled the
same way (#529). `transactionMessageRejected` and
`transactionMessageDiscarded` report both, with `reason` `callError` or
(2.x only) `timeout`. The recorder does not listen to them, so the session
keeps its state: `active`, or already ended when the stop came first. A 1.6
transaction whose StartTransaction.req was discarded never gets a CSMS id:
its session keeps `transactionId: null`.

## Recording

`ChargingSessionRecorder` subscribes to the charge point's domain events, the
same way the [timeline projector](operational-timeline.md) does:
`transactionStarted` opens a session, the connector's `transactionIdChange`
fills in the 1.6 id, `transactionStopped` closes it (taking
`authorizationStatus` from the transaction), `startTransactionNotAccepted`
and sets `authorizationStatus` on a session that keeps charging. Each field is read from the
connector's `Transaction` when the event fires, never parsed from frames.
Every stored change is also pushed (below).

A session still open when the same connector starts another transaction lost
its end; it is closed as `interrupted`, and so is the running session of a
connector that is removed (removal does not stop the transaction). A stop
with no running session on its connector is ignored: the transaction already
ended.

## Persistence and restarts

There is one history per process, shared by every charge point:

- **Daemon with `--state-db`:** the
  [`charging_sessions`](state-persistence.md#tables) table (schema v17). The
  history survives restarts.
- **Daemon without `--state-db`:** a bounded in-memory store, which outlives a
  `cp.update` rebuild but not the process. With no database a rebuild starts
  clean, so its open sessions end `interrupted`.
- **Browser (Local mode):** the browser's sql.js database, persisted to
  IndexedDB like the other tables.

Retention: past 500 **ended** sessions per charge point, storing one evicts
that charge point's ended session with the oldest end (its start when the end
is unknown), so a long session that just ended is kept. An active session is
never evicted. Deleting a charge point, or `state.reset`, drops its sessions.

**Reconciliation.** Sessions stored without an end (`endedAt === null`) are
settled against the connectors once per charge point (re)build — on create,
on `cp.update`, on a browser reload, and on a daemon restart once the
connector runtime has been restored:

- a connector still running the transaction a session started (same start
  time) keeps it, `active` again, under the same `sessionId`;
- a restored running transaction with no session gets a new one (e.g. one
  started before this history existed);
- every other unended session becomes `interrupted`, with `endedAt`,
  `meterStopWh`, `energyWh` and `durationMs` left `null`.

So after a daemon restart with `--state-db`, an in-flight transaction resumes
with its session. A `cp.update` reads the connector rows back the same way
when the new station is the one they were written for: with `--state-db`, and
the same CSMS (`wsUrl`, `supervisionUrls`, SOAP `centralSystemUrl`, compared
as parsed URLs), connector count, topology (the EVSE grouping, compared by meaning; `connectorType` alone may change) and OCPP version. Credentials, TLS and
vendor may change. A `cp.update` that changes any of those, or runs
without `--state-db`, starts clean and leaves the session `interrupted`: the
transaction id is the old CSMS's, and a different station shape cannot read
the old rows. A browser reload restores none and leaves it `interrupted`.

## Reading it

- **Control plane:** [`sessions.list`](control-plane.md) — `cpId` selects one
  charge point; **omitted, it lists across the fleet** (#489, below). Filters
  `connectorId` and `outcomes`, `startedFrom` / `startedTo`, then a window like `logs.get`'s:
  `limit` takes the newest N (default 50, at most 500), `offset` skips the
  newest N first, and `order` (`"desc"`, newest first, by default; by start
  time) only orders the returned page.
  Answers `{ sessions, total }`; an unknown `cpId` answers `not_found`.
- **Fleet-wide (#489):** without `cpId`, `sessions.list` pages through every
  charge point's sessions together, so "which sessions failed in the last
  hour?" is one call: `{ outcomes: ["failed"], startedFrom: "<an hour ago>" }`.
  `labels` (the [label selector](control-plane.md#charge-point-labels); `{}` or
  omitted means every charge point, as in `cp.list`) narrows the fleet; it is
  refused with `invalid_params` together with `cpId`. `startedFrom` is
  inclusive and `startedTo` exclusive, ISO 8601 with a zone designator
  (`2026-11-08T00:00:00Z`, `+09:00` accepted; anything else is
  `invalid_params`), so adjacent windows never overlap. They also apply to a
  single charge point. The order is start time (newest first by default), then
  record order, newest record first, so charge points with equal start times
  keep a fixed place and `offset` paging never skips or repeats a session. Each
  session names its charge point in `cpId`; `total` counts the matches across
  the fleet; a selector matching no charge point answers
  `{ sessions: [], total: 0 }`, not `not_found`. The retention above is per
  charge point, so a fleet page can reach back further for a quiet charge point
  than for a busy one.
- **MCP:** the curated [`list_charging_sessions`](../entities/mcp-endpoint.md)
  tool.
- **Push:** every stored change is pushed to subscribers of the charge point
  as a [`charging_session`](../entities/cli.md#events) event carrying the whole
  session (in Local mode, a `charging-session` event of the browser service).
- **Console:** the charge point page's
  [Transactions](../entities/web-console.md#transactions-tab) tab.

## EV and cable model

Whether a cable is plugged in and whether the EV asks for energy is a small
physical model of its own on the connector (#453), separate from the OCPP
status it causes. `Connector.evConnection` is one of:

| State                 | Meaning                                                                          |
| --------------------- | -------------------------------------------------------------------------------- |
| `disconnected`        | No cable, or the EV side was unplugged. The state of a new connector.            |
| `connected-ready`     | A cable is plugged in and the EV asks for energy (right after a plug-in).        |
| `connected-not-ready` | A cable is plugged in and the EV does not ask for energy (a paused or full car). |

It is not a second state machine: three `ChargePoint` operations change it and
turn the change into status writes, transactions and wire messages the existing
handlers already own. They are reached by the `ev_plug_in`, `ev_ready` and
`ev_disconnected` [methods](control-plane.md), the console's **Plug in** /
**Unplug**, a scenario `connectorPlug` node, the behaviors' `ctx.plugIn` /
`ctx.unplug`. The state is observable as `evConnection` on each connector of
`status`; what a [vehicle behavior](vehicle-behavior.md) wants is beside it as
`vehicle` (#835).

| Operation                            | Idle `Available` connector                                                                                      | Running transaction                                                                                                                                                                                                                   | Other states (`Unavailable`, `Faulted`, `Reserved`, no power) |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `evPlugIn` (`ev_plug_in`)            | `Preparing` (1.6 §4.9 A2; 2.x `Occupied`), ConnectionTimeOut starts                                             | 1.x: `Charging` again after an EV-side disconnect (§4.10), else nothing sent. 2.x: `TransactionEvent(Updated)` `CablePluggedIn` / `EVConnected`, the EVConnectionTimeOut ends, the offer starts (`Charging`; E03, idToken first; E10) | Cable recorded, the status stays                              |
| `evSetReady(false)` (`ev_ready`)     | Recorded                                                                                                        | `Charging` → `SuspendedEV` (1.6 §4.9 C4), the energy offer stops (2.x: `TransactionEvent(Updated)`, `chargingState` `SuspendedEV`, `triggerReason` `ChargingStateChanged`, E01.FR.19)                                                 | Recorded                                                      |
| `evSetReady(true)`                   | Recorded                                                                                                        | `SuspendedEV` → `Charging` (1.6 §4.9 D3; 2.x: `Updated`, `chargingState` `Charging`, `ChargingStateChanged`)                                                                                                                          | Recorded                                                      |
| `evDisconnected` (`ev_disconnected`) | `Preparing`, `Finishing`, `SuspendedEV`, `SuspendedEVSE` → `Available` (1.6 §4.9 B1); `Available` sends nothing | [EV-side disconnect](#ev-side-disconnect-and-connection-loss)                                                                                                                                                                         | Status stays                                                  |

Rules:

- A plug-in is idempotent; readiness needs a cable (`ev_ready` without one
  fails with `Connector N has no EV plugged in`) and is idempotent.
- On 1.x a transaction implies an EV on the cable: a start without a prior plug-in, and
  a transaction restored after a restart, show `connected-ready`. On 2.x a start
  without a prior plug-in records no cable (idToken first, E03); only a restored
  transaction infers one.
- On 2.x a start that names no `chargingState` takes it from the cable (#846):
  `Started` reports `Idle` without one (ChargingStateEnumType: "no connection
  between EV and EVSE"; E02.FR.13 gives every `Started` a state), `Charging`
  with one in, `SuspendedEV` when the EV is not ready (#871, also on 1.6:
  `Preparing` to `SuspendedEV`, §4.9 B4). On 2.x a limit of 0 W already in
  force makes it `SuspendedEVSE`, whether or not the EV is ready (#1721). The
  plug-in that follows an `Idle` start reports `EVConnected`, then `Charging`.
- A 2.x session charges from its `Started` event on, also while the connector
  still shows `Preparing`. A pause then is reported like one from `Charging`
  (2.0.1 E02.FR.13): `ev_ready(false)` as `SuspendedEV` (#1717), a charging limit
  of 0 W, from a profile or a schedule period, as `SuspendedEVSE` (#1721). What
  counts is the `chargingState` last reported.
- `ev_ready(false)` during `SuspendedEVSE` is only recorded: "SuspendedEVSE
  SHALL have precedence over status SuspendedEV" (1.6 §4.9). When the charging
  limit then lifts from 0 (a schedule period crossing, or Set/Clear
  ChargingProfile on 1.6 and 2.x) the connector goes to `SuspendedEV`, not
  `Charging`, with the offer held so that `ev_ready(true)` resumes `Charging`
  (#871).
- The cable goes with the EV: the auto-reset to `Available` after a stop clears it,
  and whatever frees a connector with a cable in (ChangeAvailability back to
  Operative, a reservation that ends, the firmware hold, an accepted boot) shows
  `Preparing` (2.x `Occupied`) instead of `Available` (1.6 §4.9; 2.0.1 G01,
  H03.FR.10). After a boot a connector with a cable in that a reservation
  still holds stays `Reserved`; without a cable the boot reports `Available`.
  A plug-in on an idle `Available` connector always reports `Preparing`.
- The cable is **persisted** by the daemon with a state DB
  (`connector_runtime.cable_plugged`, schema v34) and a restart or reconnect
  invents no cable transition: the restored connector has the cable it had, also
  when its status does not show it (`Available`, `Unavailable`, `Reserved`,
  `Faulted`), and never sends a status for it. A connector restored as
  `Charging`, `Suspended*` or `Finishing` always has a cable; a row written
  before v34 also infers one from `Preparing` or a running transaction. Whether
  the EV is ready is not stored: it is not ready only on `SuspendedEV`. A reset of an idle plugged-in
  connector keeps `Preparing`.
- The connector lock and a partial plug are not modelled.

## Transaction start and stop points (#697)

On OCPP 2.x `TxCtrlr.TxStartPoint` and `TxStopPoint` (ReadWrite, 2.x only; the
accepted member sets are in [the device model](../entities/device-model.md))
time the TransactionEvents. The defaults reproduce the timing before they were
writable, so no existing transcript changes.

| Setting                                                   | Behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TxStartPoint` `Authorized` (default)                     | `Started` follows the authorization (local start or RequestStartTransaction).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `TxStartPoint` `EVConnected`, or `Authorized,EVConnected` | A plug-in of an idle, Operative `Available` connector (`evPlugIn`) sends `Started` (triggerReason `CablePluggedIn`, chargingState `EVConnected`, no `idToken`; the earlier of the two start points wins, which is the plug-in). The transaction is `awaitingAuthorization`. A later tag (after its Authorize when `AuthorizeBeforeLocalStart` is on) or RequestStartTransaction is an `Updated` event (triggerReason `Authorized` / `RemoteStart` with the `idToken`, the `remoteStartId`, chargingState `Charging`) and the energy starts. A denied Authorize keeps the transaction waiting. With `EVConnected` alone, a tag or RequestStartTransaction that comes **before** the plug-in does not start the transaction: a local tag is authorized (Authorize when `AuthorizeBeforeLocalStart` is on; a denial refuses it) and held, and the plug-in then sends `Started` followed by the `Updated` carrying the held idToken (no second Authorize). The held token is dropped when the cable is unplugged first. The RequestStartTransaction answer names the `transactionId` of a transaction the cable already started. With `Authorized,EVConnected` the authorization before the plug-in still starts it (the earlier wins). |
| `TxStopPoint` `Authorized,EVConnected` (default)          | A tag stop, RequestStopTransaction, a deauthorization and the cable unplug each end the transaction (`Ended`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `TxStopPoint` `EVConnected`                               | An authorization ending (a tag stop, RequestStopTransaction, a deauthorization: triggerReasons `StopAuthorized`, `RemoteStop`, `Deauthorized`; F03.FR.02, C15.FR.03) sends `Updated` with that triggerReason and chargingState `SuspendedEVSE`, and the energy stops; the transaction stays open and the cable unplug sends `Ended` (`EVCommunicationLost`, `EVDisconnected`). A second authorization ending while it waits sends nothing. A stop is an authorization ending only when its stop reason is `Local`, `Remote` or `DeAuthorized` (or absent) and its triggerReason is one of those; a stop with another reason (for example `EnergyLimitReached`, `EVDisconnected`) ends the transaction. Every other stop cause (timeout, power loss, EV disconnect, reset) still ends the transaction.                                                                                                                                                                                                                                                                                                                                                                                                                               |

Decisions: `EVConnectionTimeOut` also bounds the wait for an idToken after a
cable start (the timer runs while the connector is in `Preparing`; on expiry the
transaction ends with `EVConnectTimeout` / `Timeout`). An `Updated` event for an
authorization ending carries no `stoppedReason` (the transaction has not
stopped), and the `Ended` at the unplug carries the unplug's own. With
`StopTxOnEVSideDisconnect=false` an unplug does not end the transaction
whatever the stop point (it goes `SuspendedEV`, as before). `TxStartPoint` /
`TxStopPoint` sets that need a power-path, energy-transfer or parking-bay
signal the simulator does not model are not accepted. 1.6 has no start or stop
points.

### A start that waits for its authorization

From the moment a start asks for an authorization until the answer is in, the
connector is taken. Another `start_transaction` there is refused without an
Authorize of its own, a RemoteStartTransaction or RequestStartTransaction for it
is `Rejected` (2.x `reasonCode` `TxInProgress`), and a remote start that names no
connector goes to another one. When the answer is in, the start goes ahead only
if the connector has no transaction, is Operative and has not become `Faulted`
meanwhile. A cable that starts its own transaction (`TxStartPoint`
`EVConnected`) does not wait for the tag that is being authorized.

A start that is still waiting ends like this when the station is overtaken:

| Meanwhile                                                               | The start                                                                                                           |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Reset of the station or of its EVSE, a firmware reboot, or a power loss | Cancelled: whatever the answer is, nothing starts, and the connector is free for the next start                     |
| The WebSocket closes                                                    | Answered at once by the [offline rules](local-authorization.md): it starts, and is reported later, or it is refused |
| The simulator process stops                                             | Forgotten: it is not stored                                                                                         |

The caller is told. The answer of `start_transaction` (control plane, MCP, JSON
Lines) is `{ started, denialStatus?, refusal? }`, the REPL prints the reason, and
a scenario's Transaction node logs it and goes on. `denialStatus` is the
authorization status that was not `Accepted`; `refusal` is one of:

| `refusal`          | The connector                                                       |
| ------------------ | ------------------------------------------------------------------- |
| `inSession`        | has a transaction                                                   |
| `starting`         | has another start that waits for its authorization                  |
| `evseBusy`         | shares its [EVSE](evse-topology.md) with one that is in use         |
| `inoperative`      | is Inoperative                                                      |
| `faulted`          | became `Faulted` during the wait                                    |
| `cancelled`        | restarted, or lost the transaction the tag was for, meanwhile       |
| `reservedForOther` | is reserved for another tag                                         |
| `noConnectorLeft`  | is the last one a reservation without a connector keeps for its tag |

Neither is there for a start that another rule stopped (a master pass) or that waits for the cable; the log names those. A remote start that is
refused after it was `Accepted` sends nothing more, as before.

## EV-side disconnect and connection loss

What a running transaction does when the cable leaves the EV, or when the
WebSocket closes ([#488](https://github.com/shiv3/ocpp-cp-simulator/issues/488)):

- **EV-side disconnect** (`ChargePoint.evDisconnected`; the
  [`ev_disconnected`](control-plane.md) method, the
  [`ev_disconnected`](../entities/mcp-endpoint.md) MCP tool, the console's
  **Unplug**, and a scenario `connectorPlug` plug-out during a transaction).
  `StopTransactionOnEVSideDisconnect` (2.x `TxCtrlr.StopTxOnEVSideDisconnect`,
  default `true`) decides:

  | Key     | OCPP 1.6                                                                                         | OCPP 2.0.1 / 2.1                                                                                              |
  | ------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
  | `true`  | StopTransaction `reason` `EVDisconnected`, then Finishing (and Available while auto-reset is on) | E09: `Ended`, `triggerReason` `EVCommunicationLost`, `stoppedReason` `EVDisconnected`                         |
  | `false` | The transaction is kept; StatusNotification `SuspendedEV`                                        | E10: the transaction is kept; `Updated`, `chargingState` `SuspendedEV`, `triggerReason` `EVCommunicationLost` |

  With `false` the session stays `active` and the energy offer stops: the
  energy register no longer rises, while the periodic MeterValues keep going
  out, and the derived power is zero outside `Charging`. A second unplug
  while so suspended sends nothing. A vehicle that stopped asking for energy
  is `SuspendedEV` too but still on the cable: its unplug follows the table (on
  1.6 with `false` nothing is sent, the status does not change). Plugging the cable back in resumes the
  transaction: the connector goes `Charging` again (1.6 §4.10, "If the EV is
  reconnected, energy transfer is allowed again"; 2.x E10, after the
  `Updated` with `triggerReason` `CablePluggedIn`, then `chargingState`
  `Charging` with `ChargingStateChanged`, #846). The connector lock is not
  modelled. Without a running transaction an unplug (the console's
  **Unplug**, a scenario plug-out) returns a `Preparing` or `Finishing`
  connector to `Available`; a connector in another state keeps its status (#453).

- **EV connection timeout.** Starting a transaction before the cable is in
  puts the connector in `Preparing` and starts the `ConnectionTimeOut` timer
  (2.x `TxCtrlr.EVConnectionTimeOut`, default 60 s; `0` disables it). If the
  connector is still `Preparing` when it fires:

  | Situation                     | OCPP 1.6                       | OCPP 2.0.1 / 2.1                                                                                                                                                                         |
  | ----------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | No transaction started        | §4.9 B6: Preparing → Finishing | Preparing → Finishing (StatusNotification `Occupied`)                                                                                                                                    |
  | Transaction started           | Preparing → Finishing          | E03.FR.05: `Ended`, `triggerReason` `EVConnectTimeout`, `stoppedReason` `Timeout`; then Available while auto-reset is on ([#549](https://github.com/shiv3/ocpp-cp-simulator/issues/549)) |
  | Transaction started, cable in | The timer does not apply       | The timer does not apply: the EV connected, however long it waits for energy. A transaction the cable started (`TxStartPoint` `EVConnected`) still ends when no idToken comes            |

  On 1.6 an accepted StartTransaction moves the connector to `Charging`, so
  the timer is cleared before it can fire on a started transaction.

- **Connection loss.** A WebSocket close never ends a transaction, on any
  version, and no setting makes it (1.6 §3.7, 2.x E11). On OCPP-J 1.6 the
  transaction-related messages produced offline (StartTransaction,
  StopTransaction, MeterValues with a transaction) are queued (in
  [`pending_messages`](state-persistence.md) with `--state-db`, in memory
  otherwise) and replayed after the next accepted boot. So is a resend still
  waiting out its retry interval after a CALLERROR, which keeps its count of
  transmissions, and the transaction messages held behind it (#565). On 2.x the TransactionEvents
  (`Started`, `Updated`, `Ended`) go to the same queue (E11.FR.01): those
  produced offline, those written but unanswered when the socket closed, and
  a pending E13 resend. After the next accepted boot they are replayed in the
  order they were produced, with `offline: true` and the `seqNo` they were
  built with (E11.FR.02); see
  [E11 offline queue](ocpp-versions-and-transports.md#e11-offline-queue-for-transactionevent)
  ([#528](https://github.com/shiv3/ocpp-cp-simulator/issues/528)). The
  transaction itself survives, and its later events carry the same
  `transactionId`.
  A replayed row stays in the queue until the CSMS answers, the queue holds
  at most `OfflineQueueMaxEvents` TransactionEvents (`Updated` events are
  dropped first when it is full, never `Started` or `Ended`, #554), and
  `GetTransactionStatus` reports `messagesInQueue` from it (E14).

## Limits

- On 1.6, an Unplug while StartTransaction.conf is still pending stops the
  transaction; the StopTransaction.req takes the id of that conf when it is
  written (`-1` if the request is discarded, #565). This predates #488
  (`stop_transaction` does the same), but the Unplug button now reaches it.
- A 1.6 StartTransaction that is never answered, or that is discarded after
  `TransactionMessageAttempts` CALLERRORs, keeps `transactionId: null`.
- A CALLERROR answering a transaction-related message never marks the
  session `failed`, by design (2.x E13, 1.6 §3.7.1): the message is resent up
  to `OCPPCommCtrlr.MessageAttempts[TransactionEvent]` (1.6
  `TransactionMessageAttempts`) times, then discarded
  ([#490](https://github.com/shiv3/ocpp-cp-simulator/issues/490),
  [#527](https://github.com/shiv3/ocpp-cp-simulator/issues/527)). The
  transaction and its session stay as they are: a running one stays `active`,
  and one that already ended (a 1.6 StopTransaction.req, a 2.x `Ended` event)
  stays ended.
- On 1.6 a transaction stopped before its StartTransaction.req got a conf
  stops with the `transactionId` that conf assigns when it arrives while the
  request is resent or in flight (before its 30 s timeout): the
  StopTransaction.req waits behind a StartTransaction.req being resent, or in
  flight, and is built with the id when it is written (also when it is salvaged
  to the offline queue). If the request is discarded, it carries `-1` (1.6
  errata 3.18). So does a transaction whose StartTransaction.req timed out
  (the 30 s watchdog; 1.6 does not resend a timeout), and one restored after a
  restart or a resend lost when the link closed, with its StartTransaction.req
  neither queued nor in flight (#727): the transaction records that no conf
  assigned its id (`startUnanswered`, persisted with it) and its messages carry
  `-1` from then on. A conf that still arrives late gives the later messages
  its id. A stop requested while the connector goes to `Preparing` (a
  `connectorStatusChange` listener) waits until the StartTransaction.req is
  queued, so the StopTransaction.req follows it with its conf's id (§3.7,
  chronological delivery). A StartTransaction.req resend is never dropped because its transaction stopped
  ([#565](https://github.com/shiv3/ocpp-cp-simulator/issues/565),
  [order of transaction messages](ocpp-versions-and-transports.md#transaction-message-retries-ocpp-j-16)).
- The fleet-wide listing (#489) is a control-plane and MCP feature only: the
  console's Transactions tab and the `ChargePointService` client interface
  still read one charge point.
- Local mode does not drop a removed charge point's sessions until
  `state.reset`.
