---
title: Hardware faults
type: concept
summary: Stateful per-connector and per-station faults (`fault.raise` / `fault.clear` / `fault.list`), with the MREC table mapped to 1.6 errorCode / vendorErrorCode and to 2.x NotifyEvent techCode; overlapping faults, charging interruption, recovery, limitations (#1154).
sources:
  - packages/core/src/cp/domain/faults/FaultController.ts
  - packages/core/src/cp/domain/faults/mrec.ts
  - packages/core/src/cp/domain/faults/FaultTypes.ts
  - packages/core/src/cp/domain/faults/faultCommands.ts
  - packages/contracts/src/methods/faultMethods.ts
  - packages/core/src/cp/infrastructure/transport/OCPPMessageHandlerV201.ts (sendHardwiredEvent)
  - "issue #1154"
related:
  - control-plane.md
  - power-loss.md
  - variable-monitoring.md
  - ../entities/mcp-endpoint.md
updated: 2026-12-28
---

# Hardware faults

A fault is a named, stateful error condition on a connector or on the
station. It is **opt-in**: nothing changes on the wire until a fault is
raised. The `statusNotification` scenario node still sends one-off raw
StatusNotifications; this page is about faults that persist, overlap and clear.

## Methods

| Method        | Params                                                                                                        | Result                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `fault.raise` | `{ cpId, connectorId?, mrec?, errorCode?, vendorErrorCode?, info?, severity?, interruptCharging?, faultId? }` | `{ ok: true, fault, alreadyActive, transactionStopped }` or `{ ok: false, error }` |
| `fault.clear` | `{ cpId, faultId? , connectorId?, mrec?, all? }` (one selector at least)                                      | `{ ok: true, cleared: [fault] }` or `{ ok: false, error }`                         |
| `fault.list`  | `{ cpId }`                                                                                                    | `{ ok: true, faults: [fault] }`                                                    |

MCP tools: `fault_raise`, `fault_clear`, `fault_list`. Errors: `cp_not_found`,
`unknown_connector`, `unknown_mrec`, `no_fault_code`, `no_selector`,
`fault_not_found`, `duplicate_fault_id`, `unsupported_transport` (OCPP-S),
`powered_off`.

`connectorId` 0 or absent is the station; a connector number is that connector.
Name the fault by `mrec` (below) or by a 1.6 `errorCode` (not `NoError`) with
an optional `vendorErrorCode`.

## Severity, overlap and recovery

- `severity: "fault"` (default): the connector becomes `Faulted`. A running
  transaction is stopped first (reason `Other`, `EmergencyStop` for MREC 8)
  unless `interruptCharging: false`; the connector goes from Finishing (2.x
  `Occupied`) to `Faulted` and is not reported `Available` before the fault is
  cleared, whenever the transaction ends. New transactions are refused while it is
  Faulted (the existing Faulted rules: RemoteStart, ReserveNow, reservations
  ended).
- `severity: "warning"`: the error is reported with the connector's own
  status (1.6 StatusNotification `errorCode` on a non-Faulted status, §7.6);
  nothing is stopped or blocked.
- Several faults may be active on one connector. The reported error is the
  most recently raised blocking fault (else the latest warning). Clearing one
  fault re-announces the remaining one; the connector leaves Faulted when the
  last blocking fault clears, to the status it shows when free (Available, or
  Preparing with a cable). **A stopped transaction does not resume**: start a
  new one.
- Raising the same fault again (same connector, severity and code) answers
  `alreadyActive: true` and sends nothing.
- **A boot repairs nothing.** After an accepted BootNotification, a Reset or a
  reconnect without a boot, the station reports what it is now (1.6 §4.9, 2.x
  B01.FR.05, B04.FR.01/02): `Faulted` with the error of the fault while one is
  active, for connector 0 (1.6) and for each connector. `TriggerMessage`
  (`StatusNotification`) answers the same. A fault cleared while offline is
  reported as cleared when the link is back.
- A station fault (connector 0) is reported on connector 0 on 1.6 and as a
  `ChargingStation` NotifyEvent on 2.x; it does not cascade onto the
  connectors.

## Wire

| Version | Raise / clear                                                                                                                                                                                                                                                                                                                                                 |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.6     | `StatusNotification` (§4.9) with `status: Faulted`, `errorCode`, `vendorErrorCode`, `info`; on clear, `errorCode: NoError` with the free status                                                                                                                                                                                                               |
| 2.x     | `StatusNotification` `connectorStatus: Faulted` / back (no error fields exist), plus `NotifyEvent` (N07): `trigger: Alerting`, `eventNotificationType: HardWiredNotification`, component `Connector` (with `evse`) or `ChargingStation`, variable `Problem`, `actualValue` `"true"`, `techCode`, `techInfo`; on clear `actualValue: "false"`, `cleared: true` |

The `eventId` comes from the same counter as variable-monitor events, so ids
stay unique. Offline, the NotifyEvent waits in the E11 queue and is replayed
after the next accepted boot; `OfflineQueuingSeverity` does not filter it (a
hardwired event has no monitor severity).

## MREC mapping

`mrec` takes a number from the built-in table. The table is taken from the
MREC mapping built into EVerest (`lib/everest/ocpp_module_common/src/error_mapping.cpp`,
Apache-2.0), which implements the ChargeX Minimum Required Error Codes
(https://inl.gov/chargex/mrec/). The ChargeX page itself could not be fetched
when this was written (HTTP 403), so numbers that table does not list are
absent, not guessed.

| MREC | Name                 | `vendorErrorCode` / `techCode` | 1.6 `errorCode`      |
| ---- | -------------------- | ------------------------------ | -------------------- |
| 1    | ConnectorLockFailure | CX001                          | ConnectorLockFailure |
| 2    | GroundFailure        | CX002                          | GroundFailure        |
| 3    | HighTemperature      | CX003                          | HighTemperature      |
| 4    | OverCurrentFailure   | CX004                          | OverCurrentFailure   |
| 5    | OverVoltage          | CX005                          | OverVoltage          |
| 6    | UnderVoltage         | CX006                          | UnderVoltage         |
| 8    | EmergencyStop        | CX008                          | OtherError           |
| 10   | InvalidVehicleMode   | CX010                          | OtherError           |
| 11   | CableCheckFault      | CX011                          | OtherError           |
| 14   | PilotFault           | CX014                          | OtherError           |
| 15   | PowerLoss            | CX015                          | OtherError           |
| 17   | EVSEContactorFault   | CX017                          | OtherError           |
| 18   | CableOverTempDerate  | CX018                          | OtherError           |
| 19   | CableOverTempStop    | CX019                          | OtherError           |
| 20   | PartialInsertion     | CX020                          | OtherError           |
| 22   | ResistanceFault      | CX022                          | OtherError           |
| 23   | ProximityFault       | CX023                          | OtherError           |
| 24   | ConnectorVoltageHigh | CX024                          | OtherError           |
| 25   | BrokenLatch          | CX025                          | OtherError           |
| 26   | CutCable             | CX026                          | OtherError           |

A fault named by `errorCode` instead has `techCode` = its `vendorErrorCode`,
else its `errorCode`.

## Limitations

- Faults are the `faults` slice of the station state for the life of the charge point: they are not
  persisted, and a restart starts clean.
- The 1.6 StatusNotification does not carry `vendorId` (EVerest sets the MREC
  vendor id `https://chargex.inl.gov` there); `vendorErrorCode` carries the
  tech code.
- No scenario node, blueprint field or timeline kind yet; drive faults from
  the control plane, MCP or the charge point API.
- A station fault has no blocking effect on the connectors, and a Reset or
  power loss does not clear faults. On 2.x the NotifyEvent of an active fault is
  not sent again after a boot.
- OCPP 2.x `NotifyEvent` is sent whatever `MonitoringCtrlr.Enabled` says.
