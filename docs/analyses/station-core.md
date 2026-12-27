---
title: Station core re-architecture
type: analysis
summary: The plan that moves a station's state into one version-neutral document with OCPP 1.6 and 2.x as projections of it — the problem, the final decisions D1-D8, the target slices with today's owner, and the stages M0-M12 with what each has done.
sources:
  - packages/core/src/station-kernel/
  - packages/core/src/cp/domain/engine/ChargerState.ts
  - packages/core/src/cp/domain/connector/ConnectorRecord.ts
  - packages/core/src/cp/domain/connector/TransactionRecord.ts
  - packages/core/src/cp/domain/connector/Connector.ts
  - packages/core/src/cp/domain/charge-point/ChargePoint.ts
  - packages/core/src/cp/infrastructure/transport/OCPPMessageHandlerV201.ts
  - "issues #628, #978, #1085"
related:
  - ../concepts/station-state.md
  - ../concepts/charger-engine.md
  - ../concepts/state-persistence.md
  - charger-engine-migration.md
  - ocpp-protocol-stack.md
updated: 2026-12-27
---

# Station core re-architecture

This page is the plan and the record of the move from `ChargePoint` and
`Connector` as the holders of a station's state to one state document, a pure
reducer over it, and one protocol adapter per OCPP version. What a station
holds today, slice by slice, is in the
[Station state inventory](../concepts/station-state.md); the reducer it grows
out of is the [charger engine](../concepts/charger-engine.md).

## Problem

1. **The model has the shape of OCPP 1.6.** A connector's status is stored as
   one of the nine 1.6 values. `Preparing`, `Charging`, `SuspendedEV`,
   `SuspendedEVSE` and `Finishing` fold independent facts (cable,
   authorization, energy transfer, transaction) into one value, and the 2.x
   handler unfolds it again with flags.
2. **A station's state is not one value.** The engine's `ChargerState` holds a
   part; the rest is in fields of a few dozen classes, each restored on its own
   or not at all.
3. **Many writers.** A status can be written with three different scopes and
   from most layers.
4. **Timers and listeners have no owner,** so a replaced station can leave a
   timer behind and no deadline survives a restart.

## Target

- **Document.** Facts only (a cable is plugged, a session is open, energy
  flows), plain JSON, no OCPP wire value in it.
- **Kernel.** `step(document, command) → { document, events }`: pure, reads no
  clock and draws no random number.
- **Projections.** The 1.6 `ChargePointStatus` and the 2.x `ConnectorStatus`
  and `chargingState` are functions of the document. They are not stored.
- **Adapters.** One per version: events to CALLs, answers and inbound CALLs to
  commands. A version's own state (sequence numbers, CSMS-assigned ids) is the
  adapter's.
- **Runtime.** The only code with side effects: sending, storing, timers.

`ChargePoint` and `Connector` stay as facades over it until the last stage.

## Decisions

Final as of 2026-12-24.

| #   | Decision                                                                                                                                                                                       |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | The kernel drops the 1.6 shape. `ChargerState` becomes schema 2, and stored rows are migrated.                                                                                                 |
| D2  | "Set the status to X" (scenario node, console, control plane) maps to the facts that make X true. Sending an arbitrary status without changing the station stays available as the expert path. |
| D3  | The cable and the local authorization list become persistent. Everything else keeps today's restart behaviour.                                                                                 |
| D4  | While an EVSE is in use, OCPP 1.6 reports its other connectors `Unavailable`; OCPP 2.x leaves them `Available`.                                                                                |
| D5  | Today's 2.x notification cadence stays the default, as a named compatibility option.                                                                                                           |
| D6  | The code lives in `packages/core/src/station-kernel/`.                                                                                                                                         |
| D7  | A snapshot is not restored into a station of another OCPP version.                                                                                                                             |
| D8  | The 2.x device model is the source of truth for settings; the 1.6 configuration keys are a view of it.                                                                                         |

## Target slices

Where each part of the state goes. Whether a slice is stored today, in which
table and who restores it is the [inventory](../concepts/station-state.md#inventory);
the last column names its row.

| Slice                             | Holds                                                                                                                                      | Owner today                                                   | Inventory row                                             |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- | --------------------------------------------------------- |
| `identity`, `policy`              | Boot identity; the rules that differ by version                                                                                            | `BootLifecycle`; `isOcpp2Version` branches                    | Station definition                                        |
| `registration`                    | Boot phase, heartbeat interval, retry                                                                                                      | `BootStateStore`, `ChargePointHeartbeat`                      | Registration and heartbeat                                |
| `availability`, `evses[e]`        | Availability at the three levels with the change that waits; cable, EV readiness, presence, finishing, fault; energy holds; meter register | `ConnectorRecord`, `Connector` fields, `ConnectorWiring`      | Connector runtime, Availability, Cable / EV state, Meters |
| `sessions[id]`                    | Neutral id, EVSE, connector, token, authorization, energy transfer, collected samples                                                      | `TransactionRecord`                                           | Transactions                                              |
| `reservations[id]`                | Target, token, group, expiry                                                                                                               | `ReservationManager`                                          | Reservations                                              |
| `profiles`                        | Station, EVSE, session and external limits                                                                                                 | `ChargingProfileStore`, `ConnectorChargingProfiles`           | Charging profiles                                         |
| `variables`                       | Device model values and monitors; 1.6 keys as a view (D8)                                                                                  | `ConfigurationStore`, `MonitoringStore`, `DeviceModelTargets` | Configuration / overrides, Variable monitors              |
| `auth`                            | Authorization cache; local list and its version (D3)                                                                                       | `AuthorizationCache`, `LocalAuthListManager`                  | Authorization cache, Local authorization list             |
| `security`                        | Profile, certificate references, queued security events                                                                                    | `CertificateStore`, `ClientCertificateSwitch`                 | Certificates, Pending CSRs, OCSP responses                |
| `firmware`, `logs`, `diagnostics` | Status and request id                                                                                                                      | `ChargerState` already                                        | Engine record                                             |
| `power`, `modem`                  | Power loss; cellular state                                                                                                                 | `PowerLossController`, `CellularModem`                        | Power-loss state, Modem and SIM                           |
| `timers`                          | Name to deadline                                                                                                                           | platform timers in their classes                              | Timers                                                    |
| `behaviors`                       | `ctx.state` per behavior                                                                                                                   | `ChargerState` already                                        | Engine record                                             |

Certificates, logs, session history and scenario runs are referenced, not
copied into the document.

## Stages

One step per pull request. A step that moves a piece of state removes its old
owner; the wire does not change, and every golden wire fixture stays byte
identical. M2 is the one stage with a declared second copy of a fact.

| Stage | Content                                                                                                                        | Status |
| ----- | ------------------------------------------------------------------------------------------------------------------------------ | ------ |
| M0    | This page, the inventory, the decisions                                                                                        | done   |
| M1    | Document types, connector machine, the two status projections                                                                  | done   |
| M2    | The engine also writes the facts; the golden wire test compares their 1.6 projection with the stored status                    | done   |
| M3    | Cable, EV readiness and the energy holds move from `Connector` fields to the engine record; the cable is stored (D3)           | done   |
| M4    | The 2.x handler derives `chargingState` from facts                                                                             | done   |
| M5    | Status is computed from the facts; the three write scopes go away                                                              | done   |
| M6    | Session aggregate: neutral id, version ids in adapter state, the start as a state machine                                      | done   |
| M7    | EVSE records with more than one connector (#628)                                                                               | done   |
| M8    | The remaining slices, one at a time: local list (persistent, D3), cache, profiles, reservations, registration, power and modem | done   |
| M9    | Timers become state, one kind at a time (heartbeat, connection, reservation, sampling, boot retry, transaction resend done)    | done   |
| M10   | Outbound port takes events, one message family at a time (all families through `publish`; queries stay on the port)            | done   |
| M11   | One `StationStore` port; snapshot export and import (#1085)                                                                    | done   |
| M12   | `StationRuntime` in the daemon, the browser and k6                                                                             | done   |

M2 to M4 run in order, as do M5 to M7. M9 and M10 can start after M1, the
slices of M8 after M3.

### M1: vocabulary

`packages/core/src/station-kernel/` holds the facts of one connector
(`document.ts`), the functions that change them and read the version-neutral
phase out of them (`connectorMachine.ts`), and the two status projections
(`projections.ts`). It imports nothing outside itself; the boundary check
enforces that.

A connector has the first phase that applies:

| Phase         | When                                                                                          | 1.6 status                                                         | 2.x status    |
| ------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------- |
| `unavailable` | the station withdrew the connector                                                            | `Unavailable`                                                      | `Unavailable` |
| `faulted`     | a fault is present                                                                            | `Faulted`                                                          | `Faulted`     |
| `inUse`       | a session is open, or energy flows                                                            | by energy: `Preparing`, `Charging`, `SuspendedEV`, `SuspendedEVSE` | `Occupied`    |
| `unavailable` | station, EVSE or connector is Inoperative and the connector was not put into use all the same | `Unavailable`                                                      | `Unavailable` |
| `reserved`    | a reservation holds it                                                                        | `Reserved`                                                         | `Reserved`    |
| `finishing`   | a session or a presence ended and it has not been left                                        | `Finishing`                                                        | `Occupied`    |
| `occupied`    | a cable or a presence                                                                         | `Preparing`                                                        | `Occupied`    |
| `free`        | none of these, or it was given back with the cable in                                         | `Available`                                                        | `Available`   |

The phase of a connector whose sibling is in use (D4) comes with the EVSE
records in M7: before that nothing can put a connector in it.

### M2: shadow facts

Each `ConnectorRecord` in the engine carries `facts`, written by the same
reducer step as the status
([`connectorFacts.ts`](../../packages/core/src/cp/domain/connector/connectorFacts.ts)):
a status write sets the facts that make that status true, a transaction write
opens or ends the session, and the availability is read from the record. Until
M5 the status was stored beside them, and the golden wire test compared, on every
frame the CSMS sees, that status with the 1.6 projection of the facts.

With the facts as M1 had them, all 615 cases disagreed somewhere: 1,408 of
10,151 frames, 1,477 connector checks. Each class was a missing fact:

| Checks | Stored → projected                                   | What was missing                                                                                                                                    |
| ------ | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1,440  | `Unavailable` → `Available`, `Preparing`, `Reserved` | `withdrawn`: before the first boot is accepted, and while the CSMS is lost, an Operative connector is `Unavailable`; what was there stays behind it |
| 20     | `Available`, `Preparing` → `Unavailable`             | `inoperativeOverridden`: a status written on an Inoperative connector puts it into use                                                              |
| 8      | `Finishing` → `Preparing`                            | the input `finish`: a presence that times out (1.6 §4.9 B6) finishes without a session                                                              |
| 7      | `Preparing` → `Finishing`                            | a new presence ends the finishing one                                                                                                               |
| 2      | `Charging` → `Available`                             | energy apart from the session: a status write can start it without a transaction                                                                    |

With these the 615 cases agree on every frame.

Two things the comparison did not show, both solved in M5:

- **The facts change first.** Ending a transaction and writing `Finishing`, or
  opening one on an `Available` connector and writing `Preparing`, are two
  writes. Between them the facts are ahead of the status; no frame falls in the
  gap, but listeners run there.
- **Three statuses can deny an open session.** `Available`, `Finishing` and
  `Reserved` written while a transaction runs replace the status today, while the
  facts keep the session. No fixture does it. A station that comes back with a
  restored transaction on an `Available` connector, and a scenario's status or
  reserve node, can.

An open session comes before an Inoperative availability and a reservation in
the phase order. No fixture has either together with a session: a change of
availability is `Scheduled` until the session ends, and `ReserveNow` is refused.
`Unavailable` written during a session is the station withdrawing the
connector, which comes before the session.

### M3: the physical side

The cable, the EV's readiness, the suspended energy offer and the energy held
for a refused id were fields of `Connector`. They are facts now, changed by four
new `ConnectorWrite` kinds (`cable`, `evReady`, `energyOffer`, `energyHold`); the
getters of `Connector` read the record. The register value at which a
`MaxEnergyOnInvalidId` allowance runs out stays with the meter (M8).

- **A status no longer moves the cable.** `Available` or `Reserved` written with
  a cable in leaves it in. The status then disagrees with "a cable means
  `Preparing`", so the facts say it: `freedWithCable`, until the next cable
  change or presence.
- **The cable is stored** (D3), in `connector_runtime.cable_plugged` (schema
  v34), and a restart brings it back without an event. One inference stays:
  `Charging`, `SuspendedEV`, `SuspendedEVSE` and `Finishing` restore a cable
  whatever was stored. On 2.x a session begun by its id token can reach them
  without a plug-in, and a golden case (`201-restart-closed-attached`) pins that
  the next session after a restart starts as `Charging`, not `Idle`. The EV's
  readiness is not stored: a connector restored as `SuspendedEV` has an EV that
  is not ready, any other a ready one.

### M4: 2.x reads the facts

The 2.x `chargingState` is a projection of the facts (`project201ChargingState`:
the energy transfer, else `EVConnected` with a cable and `Idle` without), no
longer a translation of the 1.6 status. For that a status outside `Charging`,
`SuspendedEV` and `SuspendedEVSE` now says that no energy flows, also while a
session is open.

- **Two messages, two calls.** `sendStatusNotification` sends a
  StatusNotification and nothing else; `sendChargingState` announces the
  charging state when it changed. A status that is only sent, not taken, does
  not make the second call, so the internal flag that switched the event off is
  gone. The public parameter `suppressChargingStateTransactionEvent` of
  `update_connector_status` stays; `false` asks for the second call.
- **The cadence is an option** (D5): `ocpp2StatusCadence` of the transport
  options, `everyChange` by default. See
  [OCPP versions and transports](../concepts/ocpp-versions-and-transports.md#ocpp-2x-statusnotification-reports-connectors-only).
- **`Idle` is not reported everywhere yet.** An event the CSMS triggers, and
  `TxResumed`, say `EVConnected` for a session with no cable in, as before.

### M5: status from the facts

The record of a connector has no status any more. What it shows is computed from
its facts (`shownStatusOf`, the 1.6 projection), so the comparison M2 added to
the golden wire test is gone with the second copy. The groundwork came first,
one pull request each: steps, hidden sessions, the report, withdraw and offer,
the reported status. The nine values changed over in one pull request: with some
statuses computed and others stored, a connector would have had two sources of
truth.

**Facts and status change together.** The gaps between two writes that M2
found are closed in two ways:

- **A step.** A write can hold several changes (`{ kind: "step", changes }`,
  the `with` option of `updateConnectorStatus`): the plug-in and `Preparing`,
  the unplug and `Available`, a new availability and its status. Nobody sees the
  record between them; the listeners of each change run after the step, in the
  order of the changes.
- **A session shows with the status that follows.** Messages go out between the
  end of a transaction and `Finishing`, and between its start and `Preparing`,
  so those are not one step. Opening, closing or detaching a transaction does
  not change what the connector shows; the next status write does. The same
  holds for an availability and for a cable whose plug-in changes no status.

**A report is a command of its own.** `reportConnectorStatus` sends the status a
connector has once more, and its listeners hear it; nothing is written. A boot
and a link that comes back use it. They used to write the status over itself,
which computed facts would take for news.

**Withdrawn is a write of its own.** The station takes a connector out of offer
(`withdraw`) and gives it back (`offer`): the reset of one EVSE does both, a lost
connection the first. What goes on at the connector stays behind it, so a
withdrawal comes before a fault in the phases now. After a lost connection the
status is still put back by name, the one from before the loss, not by an
`offer`: something may have happened at the connector meanwhile, and today's
station does not show it. What the CSMS answered last is
`AcknowledgedStatuses`; it decides what a returning link has to report.

**Shown, reported, confirmed** are three things with three names: the status of
the record, what the CSMS has been told (`ReportedStatuses`: a change can wait
for `MinimumStatusDuration`, or be omitted), and what it answered
(`AcknowledgedStatuses`).

**An open session can be hidden** (`sessionHidden`): `Available`, `Finishing`
and `Reserved` written while a transaction runs show, and the session goes on
behind them, as before.

**Writing a status sets facts.** `updateConnectorStatus(status)` stays as the
facade for scenarios, the control plane and the console: the write sets the facts
that make the connector show that status. The one exception is `Charging` while
the energy is held for a refused id: the energy input itself turns it into a
suspended offer, and the connector shows `SuspendedEVSE`.

**The three scopes are one question**, `report`: is the CSMS told, or only the
listeners? A status put back while the link is still down must reach the
listeners without a StatusNotification, so the question stays. The third scope, a
bare `connector.status = …` that only the connector's own listeners heard, had
no caller left in production.

**The facts are stored** (`ChargerState` schema 2), in
`connector_runtime.facts_json` (database schema v36), without the cable, which
has its own column, and without what a restart forgets: the EV's readiness and
the energy holds. The `status` column is still written, for whoever reads the
table. A row from an older database has no facts and restores from its status, as
before; its next save stores them. The same goes for a row whose facts and transaction
disagree on whether a session is open (a stop that no status write had followed
yet): the transaction decides that.

### M6: the session

**A session has a name of its own** (`station-kernel/session.ts`). `sessionId`
is drawn from the station's `transaction-id` stream when the start has passed
its checks, on every OCPP version, and goes in with the write that opens the
session: the kernel draws nothing. On 2.x it is also the `transactionId` of the
wire, so a seeded run sends the ids it always sent; `cpTransactionId` appears on
the transaction, as before, with the `Started` event. A start that is refused
draws nothing.

A transaction stored before there was a `sessionId` gets one when it is
restored: its 2.x transaction id, else the connector and the start time.

**What only one version has is the adapter's** (`sessionWire.ts`). The numeric
id of 1.x and what became of its `StartTransaction.req` (`unanswered`,
`failed`), and the transaction id, the next `seqNo` and the last `chargingState`
of 2.x, are kept beside the session in the connector's record
(`ConnectorRecord.sessionWire`). They change by one kind of write,
`session.wire`, with three meanings: the start was answered, the start failed, an
event was sent. `Connector.patchTransaction` does not take them. `Transaction`
shows both parts under the old names (`id`, `cpTransactionId`, `cpNextSeqNo`,
`startUnanswered`, …), and that is also the stored form, so rows did not change.

**They are stored before the message goes out.** Each `session.wire` write is
announced (`sessionWireChange`) and stored at once. Before, the `Ended` event of
2.x was the exception: until the connector was given back, the stored
transaction was still open and its next `seqNo` was the one `Ended` had just
used. A daemon that died there came back to a running transaction and ended it a
second time.

**A start that waits is state** (`ConnectorRecord.pendingStart`). From the
moment a start asks for an authorization until the answer is in, its connector is
taken: another start is refused, a RemoteStartTransaction or
RequestStartTransaction for it is Rejected, and one that names no connector goes
to another. When the answer is in, the guards (`startRefusalOf`) run on what is
true by then: no session, Operative, no fault that was not there when the start
arrived. Before, the guards ran against a start that might have been overtaken,
and the last to wake lost. It is not stored: a restart of the process forgets a
start that waited, as it always did. A restart of the station or the EVSE and a
power loss end it as `cancelled` (`cancelPendingStarts`): a late answer finds its
start gone and opens nothing. A lost link does not cancel it, the offline rules
answer it. The caller gets the reason (`StartTransactionOutcome.refusal`). Two starts pass a pending one: the cable's own
(`TxStartPoint` `EVConnected`), and the token that was held for that cable. "The
same EVSE is free" is the same question as "this connector is free" until M7.

### M7: EVSEs with several connectors

**The grouping is an option** (`topology`, `stationTopologyConfig.ts`): the
connectors of a charge point listed EVSE by EVSE, each with an optional type.
The flat connector id stays what 1.6, the control plane, scenarios and the
stored rows use; `StationTopology` is the one place that maps it to an EVSE and
a connector of 2.x. Without the option every connector is an EVSE of its own,
and nothing on the wire differs. See
[EVSEs with several connectors](../concepts/evse-topology.md).

**One connector at a time** is one question of the kernel, `takesEvse(facts)`
(`station-kernel/evse.ts`), asked of the other connectors of the EVSE by
`domain/topology/evseExclusion.ts`. A cable (`EvseBusyError`), a start on arrival
and again after its wait (`startRefusalOf`, `evseBusy`), a remote start and a
reservation all go through it. The record of a connector has `blocked` while the
answer is yes, on 1.6 only: `connectorPhaseOf` reads it last, so a fault, a
reservation or an Inoperative of the connector itself shows first. The engine
sets it after a write to another connector of the EVSE (`blockSiblings`), so the
connector's own status goes out before the others'. It is not stored: a restore
computes it again.

**Availability has three levels** in the slice `availability`: what a
ChangeAvailability set on the station, an EVSE or a connector. The one function
that puts them together is `effectiveAvailability` (`station-kernel/
availability.ts`). What is in force at a connector is its record's `availability`,
which follows once no transaction holds it back; a scheduled change of the
connector itself waits in the slice. `latestRequestWins` is the only
difference between the versions: with it a request that names a connector
counts although the station is Inoperative. It is true on 1.6, which has no levels
(§5.2). The slice replaces the hold that `ConnectorWiring` kept beside the connectors.
Older builds let it be true on a 2.x station without a topology too; a connector
stored in service under an Inoperative station is read back as out of service
(`AvailabilityLevels.underLevels`).

**What an EVSE has once** (a reservation, its charging profiles) is stored under
one connector of it, `evseHolderOf` (`domain/topology/evseConnectors.ts`), and
read for all of them. The snapshot file names the grouping and imports only into
the same one.

**A TransactionEvent names the connector** of its transaction, also when it is
sent again, replayed after an outage or sent after a restart: the address is part
of the stored message and is not computed again.

**Still open after M7:**

- The meter register belongs to a connector, not to its EVSE.
- GetCompositeSchedule counts a Relative profile from the request. Whether it
  should count from the start of the transaction waits for a decision.
- The web console has no editor for the topology.

### M8: slices

The station's state is one JSON value, the `StationDocument`
(`station-kernel/stationDocument.ts`): `schema` and one key per slice that holds
something. A slice with nothing in it is absent, not empty (design S10), so a
station that never used one has no key for it. The one owner is `StationState`
(`cp/domain/services/StationState.ts`): it holds the value, which is immutable
(a change makes a new document), and changes a slice in one way, `apply(name,
step)` with a pure function of the kernel. `ChargePoint.stationDocument` yields
all of it; M11 stores and exports that value.

Each slice is moved the same way: its shape and its changes are pure functions
in `station-kernel/`; the class that used to own the data becomes a window that
reads the slice, changes it through `StationState.apply`, and persists what
changed exactly as before, keeping no copy of its own. `StationTimers` is the
window of the `timers` slice (M9). The charger engine's `ChargerState` joins the
document with the store in M11.

| Slice                   | Kernel file             | Window                                              | Stored in                                              |
| ----------------------- | ----------------------- | --------------------------------------------------- | ------------------------------------------------------ |
| `timers`                | `timers.ts`             | `StationTimers`                                     | not stored yet (M11)                                   |
| `localAuthList`         | `localAuthList.ts`      | `LocalAuthListManager`                              | `local_auth_list` (new, schema v35)                    |
| `authorizationCache`    | `authorizationCache.ts` | `AuthorizationCache`                                | `authorization_cache` (rows, as before)                |
| `chargingProfiles`      | `chargingProfiles.ts`   | `ChargingProfileStore`, `ConnectorChargingProfiles` | not stored (as before)                                 |
| `availability`          | `availability.ts`       | `AvailabilityLevels`                                | `connector_settings` (EVSE: new column, schema v38)    |
| `reservations`          | `reservations.ts`       | `ReservationManager`                                | not stored (as before)                                 |
| `registration`          | `registration.ts`       | `BootStateStore`                                    | not stored (as before)                                 |
| `power`                 | `power.ts`              | `PowerLossController`                               | not stored (as before)                                 |
| `modem`                 | `modem.ts`              | `CellularModem`                                     | `kv` row `modem:<cpId>` (as before)                    |
| `monitoring`            | `monitoring.ts`         | `MonitoringStore`                                   | `variable_monitors` rows (as before)                   |
| `displayMessages`       | `displayMessages.ts`    | `DisplayMessageStore`                               | `display_messages` rows (new, schema v40)              |
| `tariffCost`            | `tariffCost.ts`         | `TariffCostDisplay`                                 | not stored (the running view rides in the transaction) |
| `externalLimits`        | `externalLimits.ts`     | `ExternalLimitStore`                                | not stored (a lease does not outlive its holder)       |
| `derControls`           | `v2x.ts`                | `DerControlStore`                                   | not stored                                             |
| `allowedEnergyTransfer` | `v2x.ts`                | `allowEnergyTransfer` (v2xStationState)             | not stored                                             |
| `faults`                | `faults.ts`             | `FaultController`                                   | not stored (a restart or power loss keeps no fault)    |
| `variables`             | `variables.ts`          | `DeviceModelTargets`, `ConfigurationStore`          | not stored (as before)                                 |

**StationStore (M11).** The one port a station's state is read through when it
starts and written through when a slice changes (`domain/persistence/
StationStore.ts`). `load` reads the stored slices in one place and one order
(local list, cache, modem, configuration overrides) and `loadMonitoring` reads
the monitors when 2.x monitoring is wired; `changed` is told which slice changed
and how (a cache row upserted or deleted, the list saved or cleared, a modem
document, one override row, a monitor saved, deleted, its base or triggered
flag). The first implementation, `RepositoryStationStore`, is a facade over the
existing repositories: the same tables, the same rows, written at the same
moments as the windows used to write them (a failure is thrown to the window,
which logs it and carries on in memory as before). The windows
(`LocalAuthListManager`, `AuthorizationCache`, `CellularModem`,
`ConfigurationStore`, the monitor wiring) no longer touch a repository; each
takes the store, and the station restores them from what `load` read, in the
order it builds them (the configuration comes last because it needs its
definitions). A station without a database gets a store over no-op
repositories. The connectors' runtime rows and availability, the engine state
and the pending messages (the outbox) are behind it too (M11 B1). Not behind the
port yet: the certificates.

**Snapshot (M11).** `ChargePoint.snapshot()` returns the station as one JSON
value, `{ schema, station, protocol: { version, state }, outbox, connectors,
engine, withheld }` (`station-kernel/snapshot.ts`). `station` is the station
document; `protocol.state`, `outbox`, `connectors` and `engine` are named,
versioned parts (`{ v, data }`). `connectors` holds, per connector id, the
runtime exactly as its `connector_runtime` row stores it (status, stored facts,
availability, scheduled availability, the transaction with its history, cable,
meter, SoC, the auto-start key) and the error fields, which no row stores;
`engine` is `PersistedEngineState` as it is; `outbox` is the pending
messages in replay order, the payloads as JSON, read from the message queue
itself (the one being delivered included, as a stored row would show it), so a
station without a database exports what waits in its memory too; what a restart
of such a station keeps does not change. Every part comes from the live station,
not from its tables.
`protocol.state` stays null, on purpose, and a snapshot of this build says
so: the transaction ids and `seqNo` of a session are the connector's own
(`ConnectorRecord.sessionWire`, in the `connectors` part, since M6); what the
CSMS acknowledged of the statuses is forgotten at every boot (`acknowledged` is
cleared by the boot step) and so is not part of a state that a restart keeps;
the rest of the adapters' state is in flight (the CALL on the wire, the retry
timers, the outcome of a start request of this process) and is not portable.
Nothing a restart has is left for it, so nothing is invented. A restore refuses
a snapshot that carries one: it is from a build that knows more. Two things never go in. A value the station derived at run time
(`setRuntimeValue`, the base of a key that was changed since) is a `derived`
attribute of its variable, apart from the `actual` value that a change set: the
snapshot drops it and a restore never brings it back, so a derived value cannot
be frozen. A secret stays out unless the caller asks for secrets, and the
snapshot names what it left out in `withheld`.

**Secrets.** A secret is a property of a definition, not an entry in a list of
names. A configuration key says `secret: true` (today `AuthorizationKey`), a
device-model variable says `secret: true` (today `SecurityCtrlr.BasicAuthPassword`;
the registry refuses a variable that is `WriteOnly` without it and the other way
round), and the kernel declares the secret fields of a slice beside its type
(`SECRET_SIM_FIELDS`: the ICCID and the IMSI of the SIM card, which every read
surface already shows masked). The snapshot asks the configuration which keys are
secret. A test ties the flag to the names the text redactors know, both ways, so
a log line, an error text and a payload that go through the redactors agree with
what a snapshot withholds. Not in the snapshot yet, and so not
exported: the network profiles (their `basicAuthPassword` and the APN and VPN
passwords and the SIM pin of the connection data) and the certificates with
their keys; when they join, their secret fields are declared the same way.
Identifiers (the idTags of the cache and of the local list) are not credentials
and are kept.

**Restore (M11 B1).** `restoreSnapshot(store, snapshot, ocppVersion)`
(`domain/persistence/restoreSnapshot.ts`) reads the snapshot whole, then writes
it into the store as the rows a running station writes (local list, cache,
modem, the `actual` values as configuration overrides, monitors, connector
runtime and availability, engine state, outbox). It refuses, before writing
anything, a snapshot that is not one, one of a newer schema or with a part of a
newer version, and one of another OCPP version (D7: a station is not converted).
A station started over that store then comes back as it does after a restart,
no more and no less, so what a restart loses on purpose (D3) is lost here too,
and the report names it (`notRestored`): the slices no table holds (`timers`,
`registration`, `power`, `reservations`, `chargingProfiles`, `tariffCost`,
`externalLimits`, `faults`, `derControls`, `allowedEnergyTransfer`) and the error fields of
the connectors. A restore leaves out, unless asked to keep them, a connector's open transaction
(the connector comes back idle: Preparing with the cable in, else Available)
and the messages waiting for delivery: both belong to a transaction that the
CSMS of the restored station never saw, and replaying them would put another
station's traffic on its wire (`keepOpenSession`, `keepWaitingMessages`; the
report counts what was left out). With the session kept, `continueConnectors` then
puts what no row holds into the running station: the vehicle, the phase of the
periodic samples and the progress of the metering. Two of the slices no table holds can be kept (`keepReservations`, `keepChargingProfiles`):
`continueConnectors` then puts them into the running station through the managers a link loss uses (`ReservationManager.restore`, `applyChargingProfile`), so
their deadlines run on the station's clock and what has lapsed is gone.
`keepConnection` goes on with the `connection` part and the `registration` slice (`StationContinuation`): a loss of the network at the restore for a station that was connected, the attempt that was due for one that waited. The secrets a snapshot was taken without are not written and are
named in `missingSecrets`; the station keeps what it has for them.
The equivalence test (`snapshotEquivalence.bun.test.ts`) runs a station to a
point, snapshots it, restores it into a new station over a new database and goes
on, against the same run uninterrupted, for an idle, a plugged-in, a charging, a
reserved and a faulted connector and with messages waiting, on 1.6 and 2.0.1.
The frames are equal but for what a restart does not keep: a connector that is
Preparing only because its status was written, with no cable in, boots as
Available (so it reports Preparing again at the session start; with a cable in
the boot reports Preparing), the error code of a faulted connector is
gone, and a reservation is gone (the session start names none). The restored
station's own handshake is not in the compared frames; for the messages waiting,
the delivered messages are.

**Identifier keys.** The cache and the local list are records keyed by the
folded identifier with a `~` in front (`tokenKey`). A bare key would be listed
all-digit ones first and ascending, whatever order they were added in, which
changes both the order of a listing and which entry a full cache evicts on a
tie; the prefix keeps the insertion order the old maps had. The key is part of
what `local_auth_list` stores. The other records of the kernel are safe: timer
deadlines are ordered by their due time and sequence, never by key; the
charging profile layers are looked up by connector id and never listed across
connectors; reservations, power, registration and the modem are lists or plain
fields.

**Authorization cache.** The entries (by the folded identifier, each with the
spelling last received and its insertion and update times) are the
`authorizationCache` slice; insert or update with eviction (NOT-valid entries
first, then the oldest valid), removal and the restore that folds rows spelt
differently are pure functions in the kernel, with the time as an argument. The
function that says an Accepted entry past its expiry is `Expired` lives there
too, and the authorization resolver re-exports it. `AuthorizationCache` writes
the rows that a change names (the evicted ones and the old spelling are
deleted, the entry is upserted), as before; the table is unchanged.

**Charging profiles.** One slice with two layers: `station` (what a profile for
`connectorId` 0 is) and `connectors` (each connector's own list, by id). Install
by id or by slot (`replaceSameSlot` for 1.6), remove by criteria and set a whole
list are pure functions in the kernel; a layer that empties leaves the slice and
the last one takes the slice away. Which profile is in force and the limit it
gives (`ChargingScheduleResolver`, `ScheduleLimiter`, `getActive`) stay where
they were: the lists are what moved. `ChargingProfileStore` is the window of the
station layer and hands out `layer(connectorId)`, the same window onto one
connector's list, which `ConnectorChargingProfiles` uses (the only change in
`Connector.ts` is the connector id it passes). The events and the browser's own
saving of profiles are unchanged; a restart still loses them, as before.

**Reservations.** The list of active reservations, in the order they were made,
with the instants as epoch milliseconds (the window turns them into the `Date`s
its callers use). Storing in place of the same id, dropping, the lapsed ones at
a time, whether a session of a tag may use one (`reservationAdmits`) and whether
a new one is refused (a repeated id, a connector that has one, an expiry in the
past; with the log line the window writes for each) are pure functions in the
kernel. The expiry deadlines stay in the `timers` slice, armed by the window in
the order the manager always did. Not stored, as before: a reservation survives
a connection loss (the outage path puts it back) and a restart loses it.

**Registration.** What the station knows about its BootNotification: whether
the last answer was `Accepted`, the reason of the next one, the payload last
sent and the one the CSMS accepted, and whether one is still unanswered. Only
the facts that differ from their initial value are in the slice, so a station
that has not booted has no `registration` key. `BootStateStore` keeps the
`BootState` interface the boot and outage lifecycles use and turns each field
into a read or a write of the slice. The retry counter and the pending startup
event stay in `BootLifecycle`: they are working variables of the running
process, not facts to export. Not stored, as before: a restarted station boots
again.

**Power.** Whether the station is without power (the loss, with its instant
and the transactions it interrupted), what the armed timed restore restores
with, and the recovery of the interrupted transactions that waits for the next
accepted boot. Instants are epoch milliseconds. Losing power, arming the
restore, restoring and finishing the recovery are pure functions, as is the
choice between resuming and ending a transaction (`planRecovery`, by OCPP
version). The slice is absent while the station has power and nothing is
pending. Not stored, as before.

**Modem.** The modem or its absence, the card in the slot, the selected
interface, the reporting policy and the count of cards made so far (the next
`simId`). Inserting, removing and replacing a card, suspending and activating
its subscription, and selecting the interface and the reporting policy are pure
functions that return the next state or the code of the refusal; so are the
checks of a configuration and of a card. The slice is present only for a
station that has a modem model. The stored `kv` row is the same document as
before (the slice with a version field), so no migration is needed; a persisted
modem still wins over the configured one after a restart.

**Monitoring.** The installed variable monitors in the order they were put
in (an array: a record keyed by id would list the ids ascending), the id the
next custom monitor gets, the level NotifyEvent reports up to and the
monitoring base. Only what differs from a station that never touched
monitoring is in the slice. What a monitor means (types, severities, the
checks of a value) stays in the domain; the catalog of hardwired and
preconfigured monitors is static data of the window. `MonitoringStore` keeps
its listeners and its events, and the rows of the monitor table are written as
before.

**Variables (D8).** One record per device-model variable, keyed by its value
key (for the variables shared with OCPP 1.6 that is the 1.6 key, so the 1.6
view and the 2.x attributes read the same record), holding the attributes that
were set: the Target, MinSet and MaxSet of the variables that have them
(`DeviceModelTargets`, which keeps only which keys have a Target) and the
Actual value of a configuration key once it was changed (`ConfigurationStore`).
A variable with nothing set has no record, so a fresh station has no
`variables` key. What is not a fact stays in the windows: the definitions of
the keys (type, bounds, access), the value a key starts with, runtime and live
keys (derived from other state or from the process), the `readonly` flag
(derived from the access keys), the change guards, interceptors and listeners.
`ConfigurationStore` lists from its definitions, so the order of GetConfiguration
and of the base reports is the order they always had; the record's order cannot
reach the wire. The stored override rows are written as before, and a restart
reads them back into the slice. Targets are not stored, as before.

**Local authorization list (D3).** The one intended behaviour change of the
stage: the list and its version are restored by core, in every host that has a
database, instead of being lost with the process. The row holds the whole slice
(version and entries) so the two cannot disagree. A station without a database
keeps it in memory as before. Disposing a station drops the slice from memory
and leaves the row for the next station of that id.

### M9: timers

A station's timers are one slice, `timers`: a name and the time it is due,
plain JSON (`station-kernel/timers.ts`). One owner per station,
`StationTimers` (`cp/domain/services/StationTimers.ts`), arms the station's own
clock for each deadline and runs the handler registered for the kind of the
name (`kind` or `kind:key`) when it falls due. Every deadline is its own clock
timer, so two deadlines on one instant fire in the order they were armed in,
among the station's other timers, as before. Disposing the station disposes the
owner, so no timer outlives it; `stationTimers.bun.test.ts` checks that no timer
is left armed on the clock.

The kinds moved one at a time, each PR removing the old timer field and its
cleanup. `scripts/check-station-timers.ts` (in `check:boundaries`) lists the
`clock.setTimeout` and `clock.setInterval` calls left in `domain` and
`application` against a shrinking exemption list; what is left there is the
timers of runs (scenarios, behaviors, tools), which are not the station's. A
periodic deadline carries its period in the state and is re-armed one period
after the deadline that fell due, so a late callback does not shift the later
ones; whole periods missed are skipped. The timers are not stored yet (M11): a
restart behaves as before.

| Kind        | Deadlines                                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------------------------- |
| heartbeat   | `heartbeat`                                                                                                   |
| connection  | `connectionTimeout:<connector>`                                                                               |
| reservation | `reservationExpiry:<id>`, `reservationSweep`                                                                  |
| sampling    | `meterTick:<c>`, `importTick:<c>`, `meterSampling:<c>`, `txEndedSample:<c>`, `meterAligned`, `txEndedAligned` |
| vehicle     | `vehicleTick:<c>`, `vehicleSync:<c>`                                                                          |
| retries     | `bootRetry:<n>`                                                                                               |
| other       | `authorizeWait:<n>`, `heldStatus:<connector>`, `powerRestore`                                                 |

`importTick` and `vehicleTick` are due only at a second at which something happens that nobody asks for, not at
each one ([When the register is computed](../concepts/meter-realism.md#when-the-register-is-computed)).

Still in the transport, not moved: the 1.6 resend of a transaction message
after a CALLERROR and the 2.x TransactionEvent delivery timers (each holds the
queued message beside its timer, which waits for the outbox to become station
state), and the reconnect back-off, which belongs to the socket.

### M12: the runtime

All three hosts built a station the same way, each for itself: `createChargePoint`
with its 17 positional arguments, then its own read-back of what a restart
keeps, its own hook that stores the engine's state and its own teardown. They
differed by accident as much as by need (the browser never read back what it
wrote). `StationRuntime`
(`infrastructure/charge-point/StationRuntime.ts`) is that part, once:

- `StationRuntime.build(definition, parts)` builds the station from a
  `StationDefinition` (the arguments, as one object). A host's `parts` are what
  differs by nature: the database, the clock and the seed, replacement services.
  The transport implementation stays the host's (the global WebSocket, which k6
  replaces by a polyfill); the SOAP server, scenarios, event forwarding, trace
  and metrics stay in the host.
- `readBackConnectors()` and `readBackEngine()` put back what a restart keeps,
  in the order the daemon used and the equivalence test copies. `keepEngineState()`
  reads the engine row and keeps it stored. `snapshot()` takes a snapshot.
  Restoring is building: a running station has loaded its local list, cache,
  modem, configuration, monitors and outbox, and would write them back over
  restored rows, so there is no way to restore into one. The daemon's import
  (`cp.snapshot.import`) checks the file whole (`prepareImport`), closes the
  station, clears and writes the rows in one transaction (`writeImport`), then
  builds the station over them and reads it back as after a restart. A station
  without a database cannot import. `dispose(permanent)` is the daemon's teardown sequence.
- `ChargePoint` stays the public face and nothing is deprecated yet.

All three hosts build their station with `StationRuntime.build`: the daemon in
`apps/cli/src/service.ts`, the browser in
`apps/web/src/data/local/localBuildChargePoint.ts`, k6 in
`packages/k6-host/src/charger.ts`. All three tear it down with `dispose()`. Only
the daemon reads back what a restart keeps; k6 has no database, and whether a
page reload should do so in the browser waits for a decision. Besides the hosts,
`export-k6` (a throwaway station that checks a behavior) and the engine benchmark
call `createChargePoint` themselves.

**Delivery order stays as it is (ARCH-03).** The 1.6 serial queue and the 2.x
pipeline are two delivery systems, and the race between a status report and a
transaction message (found in the events plan) comes from their different
orders. Any single rule would reorder frames on one of the two versions, which
moves the wire, so the order is kept as it is and each version's order is part
of its golden fixtures.
