---
title: Station core re-architecture
type: analysis
summary: The plan that moves a station's state into one version-neutral document with OCPP 1.6 and 2.x as projections of it — the problem, the final decisions D1-D8, the target slices with today's owner, and the stages M0-M12 with what each has done.
sources:
  - packages/core/src/station-kernel/
  - packages/core/src/cp/domain/engine/ChargerState.ts
  - packages/core/src/cp/domain/connector/ConnectorRecord.ts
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
updated: 2026-12-24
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

| Stage | Content                                                                                                              | Status  |
| ----- | -------------------------------------------------------------------------------------------------------------------- | ------- |
| M0    | This page, the inventory, the decisions                                                                              | done    |
| M1    | Document types, connector machine, the two status projections                                                        | done    |
| M2    | The engine also writes the facts; the golden wire test compares their 1.6 projection with the stored status          | done    |
| M3    | Cable, EV readiness and the energy holds move from `Connector` fields to the engine record; the cable is stored (D3) | done    |
| M4    | The 2.x handler derives `chargingState` from facts                                                                   | done    |
| M5    | Status is computed from the facts; the three write scopes go away                                                    | done    |
| M6    | Session aggregate: neutral id, version ids in adapter state, the start as a state machine                            | planned |
| M7    | EVSE records with more than one connector (#628)                                                                     | planned |
| M8    | The remaining slices, one at a time                                                                                  | planned |
| M9    | Timers become state, one kind at a time (heartbeat, connection, reservation, sampling, boot retry done)              | partly  |
| M10   | Outbound port takes events, one message family at a time                                                             | planned |
| M11   | One `StationStore` port; snapshot export and import (#1085)                                                          | planned |
| M12   | `StationRuntime` in the daemon, the browser and k6                                                                   | planned |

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
`connector_runtime.facts_json` (database schema v35), without the cable, which
has its own column, and without what a restart forgets: the EV's readiness and
the energy holds. The `status` column is still written, for whoever reads the
table. A row from an older database has no facts and restores from its status, as
before; its next save stores them.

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
| retries     | `bootRetry:<n>`                                                                                               |
| other       | `authorizeWait:<n>`, `heldStatus:<connector>`, `powerRestore`                                                 |

Still in the transport, not moved: the 1.6 resend of a transaction message
after a CALLERROR and the 2.x TransactionEvent delivery timers (each holds the
queued message beside its timer, which waits for the outbox to become station
state), and the reconnect back-off, which belongs to the socket.
