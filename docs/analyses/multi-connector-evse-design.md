---
title: Several connectors per EVSE (design, #628)
type: analysis
summary: How EVSEs and connectors are numbered today on 1.6 and 2.x, every place that still assumes one connector per EVSE, the OCPP 2.0.1 rules that apply, and the slices that move the simulator to a configurable topology without changing the default 1:1 output.
sources:
  - packages/core/src/cp/domain/topology/StationTopology.ts
  - packages/core/src/cp/domain/topology/stationTopologyConfig.ts
  - packages/core/src/cp/infrastructure/transport/v201/topologyWireV201.ts
updated: 2026-12-24
---

# Several connectors per EVSE (design, #628)

Status: slice 1 (model and configuration) is implemented; slices 2 to 5 are
design only. Until slice 4 lands a configured multi-connector topology is
**experimental**: the wire addressing is right, the behaviour around it (one
connector in use at a time, per-connector device model, EVSE-level Reset) is
not yet.

## Today

The domain keys every connector by a flat id 1..N: the OCPP 1.6 `connectorId`
(1.6 §3.8: first id 1, no gaps, never above the connector count, 0 is the
station), the persisted `connector_id`
(`SqliteConnectorRuntimeRepository.ts`, `SqliteChargingSessionRepository.ts`),
the control-plane `connector` and a scenario's binding. 2.x addresses a
connector as `(evseId, connectorId)` with `connectorId` the index within the
EVSE. PR #971 put one value object, `StationTopology`, between the two: it maps
flat id to `(evse, connector)` and back, and nearly every 2.x site already goes
through it. It already supports arbitrary groupings; what was missing is a way
to configure one (slice 1) and the behaviour that makes a grouping correct
(slices 2 to 4).

## OCPP 2.0.1 rules that apply (Part 2, edition 4)

| Rule | Source | Consequence |
| --- | --- | --- |
| An EVSE may have several connectors (a DC EVSE with CCS2 and CHAdeMO). A connector is "an independently operated and managed electrical outlet". | Part 2 §2.4 Actors, Connector | The model has EVSE -> connectors, each with a type. |
| `EVSEType.id` is a number > 0 designating an EVSE; `connectorId` is "an id to designate a specific connector (on an EVSE) by connector index number". StatusNotification `connectorId` is "the id of the connector within the EVSE". | §2.23 EVSEType; §1.59.1 StatusNotificationRequest | Connector ids are per EVSE. The simulator numbers EVSEs 1..E and connectors 1..M inside each; Part 2 states no explicit "from 1, no gaps" requirement for 2.x (1.6 §3.8 has it), the device model example does the same. |
| After a `Started` TransactionEvent "the Charging Station SHALL NOT start another transaction on a different Connector of the same EVSE until this transaction has ended". | E01.FR.14 | Mutual exclusion of the connectors of one EVSE for transactions (slice 3). |
| When a cable is plugged into one connector of an EVSE with several, the station "SHOULD NOT send a NotifyEventRequest or StatusNotificationRequest for the other connector(s), even though they are no longer usable". | G01.FR.08 | Sibling connectors keep their last reported status on the wire; the simulator must not announce them (slice 3). |
| The CSMS "knows which connectors belong to the same EVSE" and takes care of the sibling status when presenting availability. | G01 remark 8 | No synthetic status for the sibling. |
| Changing the availability of an EVSE makes all operative connectors of it Unavailable (G03.FR.06) and restores them to their original status when Operative again (G03.FR.07). EVSE and connectors "have separate / individual states": a connector set Inoperative stays Inoperative after the EVSE returns to Operative (G03 Note 1). Explicit availability persists (G03.FR.08). | G03 | Availability becomes two-level state (slice 4). |
| ChangeAvailability for `evse.id` + `evse.connectorId` the EVSE does not have is refused (`UnknownConnectorId`); UnlockConnector for an unknown connector answers `UnknownConnector`. | G03 (TC_G_15..17/19_CS), F05.FR.03 | Already implemented by #971 through the topology. |
| TriggerMessage(StatusNotification) for an EVSE without `connectorId` answers for all of its connectors. | F06.FR.12/13 | Already implemented (`v201EvseTargets`). |
| Device model: `EVSE` and `Connector` components, `Connector.ConnectorType` (ReadOnly string, ConnectorEnumType plus cGBT, cChaoJi, OppCharge); the Part 2 example has EVSE 2 with connector 1 `cCCS2` Occupied and connector 2 `cG105` Unavailable. | Part 2 §2.13.4 ConnectorType and the example report | Per-connector runtime keys and `ConnectorType` (slice 2). |
| ConnectorEnumType values | Part 2 §3.22 | `connectorType` is validated only as 1 to 20 characters (2.1 length), so the three extra variable values and 2.1 additions pass. |

## Where one connector per EVSE is still assumed

`StationTopology` is the only place that may know the mapping. These sites do
not use it, or use it but take the EVSE's first connector. Line numbers are
`origin/main` at the time of writing (0f2bf634).

### Wrong or incomplete for several connectors

| Site | Assumption | Slice |
| --- | --- | --- |
| `application/engine/behaviors/reset.ts:85` | 2.x `Reset` with `evseId` selects `connector.id === evseId` (flat id as EVSE id). | 4 |
| `application/engine/behaviors/reset.ts:107,116,130` | `scheduleResetOnIdle`, `cancelPendingResetsOnIdle`, `resetEvse` take the EVSE id and pass it on as is. | 4 |
| `domain/charge-point/ResetOnIdle.ts:131` | Pending reset busy test `connector.id === pending.evseId`. | 4 |
| `domain/charge-point/ConnectorStatusControl.ts:184-189` | `resetEvse(evseId)` calls `getConnector(evseId)` and `updateConnectorStatus(evseId, ...)`: one connector, flat id. | 4 |
| `infrastructure/transport/v201/coreControlV201.ts:209` | TriggerMessage fallback `sendCurrentStatusNotification(req.evse?.id)` passes an EVSE id where a flat connector id is expected (reached only for an EVSE the topology does not know). | 2 |
| `domain/charge-point/runtimeValueKeys.ts:11-26`, `DeviceModelPublisher.ts:226-285` | Runtime keys are per EVSE (`evseValueKey(prefix, evseId)`): `EVSEAvailabilityState`, `ConnectorAvailabilityState` and `EVSEPower` of EVSE e are written by every connector of it, last writer wins. `Connector.AvailabilityState` has no connector index. | 2 |
| `infrastructure/transport/v201/baseReportV201.ts:62-76` | `Connector` component reported as `{ id: evseId, connectorId: 1 }` only. | 2 |
| `infrastructure/transport/v201/deviceModelMap.ts:57` | Value key from `component.evse.id`; `component.evse.connectorId` is ignored. | 2 |
| `domain/device-model/DeviceModelRegistry.ts:281-288` | Component summaries say "one connector each today" and "connector 1 today". | 2 |
| `infrastructure/transport/v201/inboundRegistryV201.ts:318-325` | EVSE listed when any of its connectors remains; a per-connector `Connector` component list is missing. | 2 |
| `application/engine/behaviors/remoteStartValidation.ts:190-243` | `RequestStartTransaction` with `evseId` checks only the EVSE's first connector (`connectorsOf(evseId)[0]`); with several, a free sibling is never chosen and a busy sibling is not detected as "EVSE in use" (E01.FR.14). The no-`evseId` path picks flat connectors, not EVSEs. | 3 |
| `application/engine/behaviors/reservation.ts:89` | 2.x ReserveNow `evseId` reserves the first connector only; H01 reserves the EVSE. | 3 |
| `infrastructure/transport/inbound/InboundCallGate.ts:291-313` | EVSE without a connector index resolves to the first connector (`[0] ?? evseId`). | 3 |
| `infrastructure/transport/v201/smartChargingV201.ts:241-249` | Profiles for an EVSE are held by its first connector (`profileHolderId`). Correct as a convention, but a transaction on the second connector must read the profiles of the EVSE. | 3 |
| `application/engine/behaviors/availability.ts:163-165, 188-` | An EVSE-level `ChangeAvailability` changes only the first connector; no EVSE state that G03 Note 1 keeps apart from the connectors'. | 4 |
| `domain/charge-point/PlugInFlow.ts`, `application/engine/behaviors/transaction.ts` | Nothing stops a second connector of an EVSE from starting (E01.FR.14) or from announcing its status (G01.FR.08). | 3 |

### Already routed through `StationTopology`, correct for several connectors

StatusNotification and TransactionEvent `evse` (`topologyWireV201.ts:8-40`),
MeterValues `evseId` (`:66`, `transactionMessagesV201.ts:771`),
`ChargePoint.ts:288` (`evseIdOf`), `ChargingSessionRecorder.ts:255`,
`ScenarioRuntime.ts:359` and `ScenarioHooks.ts:19-20` (the comment "equals the
connector id on 1.6" stays true for 1.6 only), UnlockConnector
(`behaviors/unlock.ts:65`), `v201EvseExists` / `v201EvseTargets`, monitors on
an EVSE (`DeviceModelPublisher.ts:341`), and `customerInformationV201.ts:122`
(reports `EVSE ${c.id}`, which is the flat id: slice 2).

### Flat by design, not to change

1.6: `connectorId` everywhere (`outboundRequestsV16.ts:95` and every v16
handler), the persisted `connector_id`, the control plane `connector`, the
web console's connector cards, scenario `connectorId` bindings, TCK contract
tests. A 1.6 station with a configured topology ignores it: sibling connectors
are ordinary 1.6 connectors (1.6 has no EVSE level; the status of a sibling
while its neighbour is in use is an open question below).

## Slices

Every slice keeps the default topology (one connector per EVSE, no `topology`
option) byte-identical: golden wire fixtures and TCK contract tests are not
edited.

1. **Model and configuration (this PR).** `StationTopology.of`,
   `StationTopologyConfig` and `stationTopologyProblem` /
   `stationTopologyFromConfig` (`stationTopologyConfig.ts`), the
   `ChargePointTransportOptions.topology` option, validation that the
   connectors listed are exactly the station's, the connector type recorded in
   the topology. Wire addressing (StatusNotification, TransactionEvent,
   MeterValues, UnlockConnector, ChangeAvailability for a connector) follows
   from #971. Tests: unit, plus a golden-rig run on 1.6 and 2.0.1.
2. **Surfaces and device model.** `topology` through the control plane
   (`cp.create`, blueprints, `ChargePointInitOptions`, the `charge_points`
   row, snapshot), per-connector `Connector.AvailabilityState` /
   `ConnectorType` runtime keys and base report, `customerInformationV201`
   and the `coreControlV201.ts:209` fallback.
3. **Exclusivity and EVSE-level start.** E01.FR.14 (one transaction per EVSE),
   G01.FR.08 (no status for a sibling that became unusable), EVSE-level
   RequestStartTransaction / ReserveNow / smart-charging resolution,
   `PlugInFlow` choosing the connector.
4. **Availability and reset per EVSE.** Two-level availability (G03.FR.06/07,
   Note 1, FR.08 persistence), `Reset` with `evseId`, `ResetOnIdle`,
   `resetEvse`.
5. **Consoles.** Web console and CLI show EVSE groups; i18n; scenario nodes
   that name an EVSE.

## Open questions for the maintainers

- Default status of a 1.6 sibling connector while its neighbour is in use:
  keep `Available` (flat view unchanged) or report `Unavailable`. Slice 1
  changes nothing.
- Where the per-EVSE choice of connector for a vehicle comes from (a plug-in
  names a flat connector today).
- Whether `connectorType` should be reported by default as
  `Connector.ConnectorType` or only when configured (slice 2 proposes only
  when configured).
