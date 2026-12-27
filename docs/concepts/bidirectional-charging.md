---
title: Bidirectional charging and DER control (OCPP 2.1)
type: concept
summary: What OCPP 2.1 asks of a station for bidirectional power transfer (block Q) and DER control (block R), what the simulator models of it — an opt-in bidirectional connector and vehicle, charging profiles with a signed setpoint, discharge of the vehicle battery, the signed measurands, a DER control store — and what it leaves out.
sources:
  - packages/core/src/cp/domain/v2x/V2xSchedule.ts
  - packages/core/src/cp/domain/der/DerControlStore.ts
  - packages/core/src/cp/domain/connector/OperatingPoint.ts
  - packages/core/src/cp/domain/connector/ConnectorEnergy.ts
  - packages/core/src/cp/domain/connector/ScheduleLimiter.ts
  - packages/core/src/cp/domain/connector/MeterValueBuilder.ts
  - packages/core/src/cp/infrastructure/transport/v21/v2xChargingProfileV21.ts
  - packages/core/src/cp/infrastructure/transport/v21/v2xMessagesV21.ts
  - packages/core/src/cp/infrastructure/transport/v21/derControlV21.ts
  - packages/core/src/cp/infrastructure/transport/v21/v2xStationState.ts
  - packages/core/src/cp/domain/v2x/__tests__/discharge.test.ts
  - packages/core/src/cp/infrastructure/transport/__tests__/v21BidirectionalCharging.bun.test.ts
  - packages/contracts/src/chargerCapabilities.ts
  - "OCPP 2.1 Edition 2 Part 2, blocks K, Q and R"
  - "issue #1159"
related:
  - smart-charging.md
  - meter-realism.md
  - power-sharing.md
  - vehicle-behavior.md
  - control-plane.md
  - scenario-format.md
  - ../analyses/ems-lms-cosimulation-interop.md
updated: 2026-12-27
---

# Bidirectional charging and DER control (OCPP 2.1)

OCPP 2.1 adds two functional blocks about power that flows from the vehicle
back to the station: **Q, Bidirectional Power Transfer** (V2X) and **R, DER
Control**. This page is the result of the spike of #1159: what the two blocks
require of a Charging Station, what the simulator had, and the bounded model
it now implements. Everything here is **opt-in and 2.1 only**: a station
without a bidirectional connector answers every message of the two blocks as
it did before, byte for byte.

## What the specification asks of a station

Requirement ids are those of OCPP 2.1 Edition 2, Part 2.

### Block Q: operation modes and the charging profile extensions

A 2.1 `ChargingSchedulePeriodType` carries an `operationMode` and, next to
`limit`, the fields `setpoint`, `dischargeLimit`, `setpointReactive` (each
with `_L2` / `_L3` variants), `v2xBaseline`, `v2xFreqWattCurve`,
`v2xSignalWattCurve`, `evseSleep` and `preconditioningRequest`. The profile
gains the kind `Dynamic` (one period that is updated, K28), `dynUpdateTime`,
`dynUpdateInterval`, `maxOfflineDuration` and `invalidAfterOfflineDuration`,
and the purposes `PriorityCharging` and `LocalGeneration`.

| `operationMode`      | Who sets the power                                       | Period fields ("Limits and setpoints per operation mode") |
| -------------------- | -------------------------------------------------------- | --------------------------------------------------------- |
| `ChargingOnly`       | The CSMS, as a limit; the default when absent            | `limit`                                                   |
| `CentralSetpoint`    | The CSMS, as a setpoint (Q03, Q04)                       | `setpoint`, optional `limit` / `dischargeLimit`           |
| `CentralFrequency`   | The CSMS, updating a Dynamic profile (Q07)               | `setpoint`                                                |
| `LocalFrequency`     | The station, from the grid frequency and curves (Q08)    | `v2xBaseline`, `v2xFreqWattCurve`                         |
| `LocalLoadBalancing` | The station, from an upstream meter and thresholds (Q09) | none                                                      |
| `ExternalSetpoint`   | An external system at the station (Q05, Q06)             | set externally                                            |
| `ExternalLimits`     | An external system at the station (Q05, Q06)             | set externally                                            |
| `Idle`               | Nobody: no power, optionally `evseSleep` (Q10)           | none                                                      |

What a station must do:

- **Report what it supports.** `V2XChargingCtrlr.SupportedOperationModes` and
  `SupportedEnergyTransferModes` (Q01.FR.30, Q01.FR.32); it supports at least
  ChargingOnly, CentralSetpoint and CentralFrequency (Q01.FR.31).
- **Validate a profile** and reject with a `reasonCode`: a setpoint outside
  `[dischargeLimit, limit]` is `InvalidSchedule` (V2X.05); per-phase fields
  the EV did not report powers for are `PhaseConflict` (V2X.10, K01.FR.144); a
  mode outside the purpose's set or outside `SupportedOperationModes`, or a
  bidirectional mode for a transaction that is not bidirectional, is
  `InvalidOperationMode` (K01.FR.114 to K01.FR.116); an unsupported
  LocalLoadBalancing is `UnsupportedParam` (Q09.FR.01); an Idle period with a
  limit or setpoint is `InvalidSchedule` (Q10.FR.02); `evseSleep` outside Idle
  is `InvalidSchedule` (K01.FR.126); a LocalFrequency period without its
  curve is `NoFreqWattCurve` (Q08.FR.03).
- **Follow the setpoint**, capped by `limit` when it charges and by
  `dischargeLimit` when it discharges (V2X.03, V2X.04).
- **Dynamic profiles**: set `dynUpdateTime` on receipt (K28.FR.05), apply an
  `UpdateDynamicSchedule` at once and move `dynUpdateTime` (K28.FR.06,
  K28.FR.09), refuse one for a profile that is not Dynamic with
  `InvalidProfile` (K28.FR.11), and drop to the next valid profile when the
  schedule's `duration` passes without an update (K28.FR.13).
- **Tell the CSMS** when the operation mode changes at a period boundary:
  `TransactionEventRequest` with `triggerReason = OperationModeChanged` and
  `transactionInfo.operationMode` (K01.FR.110).
- **ISO 15118-20 session set-up**: `NotifyEVChargingNeedsRequest` with the
  requested and available energy transfer modes and `v2xChargingParameters`
  (Q01.FR.03), the EVCCID in the Started event (Q01.FR.02), ending the
  transaction with `ReqEnergyTransferRejected` when the CSMS rejects the needs
  (Q01.FR.06), and answering `NotifyAllowedEnergyTransferRequest` with
  `Accepted` followed by a service renegotiation (Q02.FR.06, Q02.FR.07).
- **`AFRRSignal`**: `Accepted` only while a period with a
  `v2xSignalWattCurve` is active, else `Rejected` with `NoSignalWattCurve`
  (Q08.FR.11).

### Sign of power and the measurands

A `setpoint` is positive for charging and negative for discharging; a
`dischargeLimit` is zero or negative; a `limit` is not negative
(ChargingSchedulePeriodType). The directional measurands stay non-negative:
MeasurandEnumType says that measurands with `.Import` or `.Export` in the
name are never negative and only those with `.Setpoint`, `.Net` or
`.Residual` can be. Discharging is therefore a positive `Power.Active.Export`
with `Power.Active.Import` at 0, and the signed value is
`Power.Active.Setpoint`. `Power.Active.Residual` is defined in Q §2.4: 0
without a setpoint, `import + export` for a setpoint of 0, `import −
setpoint` for a charging one, `export + setpoint` for a discharging one.

### Block R: DER control

`SetDERControl` installs a grid-code control (22 `DERControlEnumType` values:
curves such as VoltWatt, fixed power factor, `LimitMaxDischarge`, frequency
droop, enter-service and gradient settings), default or scheduled, with a
priority where the lower value wins. The station answers `NotSupported` for a
type it does not support (R04.FR.01), `Rejected` for a default with a start
time, a scheduled EnterService / Gradients or a mismatching control field
(R04.FR.13, FR.15, FR.17), marks controls superseded and returns
`supersededIds` (R04.FR.03, FR.06 to FR.08), reports them on `GetDERControl`
with `ReportDERControlRequest` messages (`tbc` on all but the last,
R04.FR.30 to FR.37), clears them (R04.FR.41 to FR.46), announces the start
and end of a scheduled control with `NotifyDERStartStopRequest` (R04.FR.20 to
FR.22), reports a deviation caused by a control with `NotifyDERAlarmRequest`
(R05), keeps the controls across a restart (R01.FR.03) and publishes its
inverter nameplate in `DCDERCtrlr` (R01.FR.01).

## What the simulator had

- The 2.1 inbound registry answered the block Q and R messages with fixed
  refusals, and `SetChargingProfile` rejected every period with a 2.1 field.
- The [operating point](scenario-format.md) already had an export side:
  [`meter.export.powerW`](meter-realism.md) forces a constant export, and the
  Export measurands and the main meter report it. It follows no setpoint and
  does not change the state of charge.
- The vehicle is a battery (capacity, ceiling, curve, SoC from the import
  register) with a [behavior](vehicle-behavior.md) that decides demand and
  readiness. Nothing took energy out of it.

## The model

Three sides have to agree before power flows out of a vehicle, the same three
as for charging ([operating point](scenario-format.md)):

1. **The connector is bidirectional**: `chargerCapabilities.connectors[].bidirectional`.
2. **The vehicle is bidirectional**: `evSettings.bidirectional`.
3. **The CSMS asks for it**: a charging profile whose active period has a
   negative `setpoint`.

### Configuration

| Field                                            | Meaning                                                                                                                              |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `chargerCapabilities.connectors[].bidirectional` | Presence makes the connector bidirectional and switches the station's 2.1 V2X handlers on.                                           |
| `…bidirectional.maxDischargePowerW`              | The most the hardware takes out of a vehicle, in watts (> 0).                                                                        |
| `…bidirectional.derControls`                     | The `DERControlEnumType` values the EVSE supports (as `DCDERCtrlr.ModesSupported`). Absent or empty: DER messages stay NotSupported. |
| `evSettings.bidirectional.maxDischargePowerKw`   | The most the vehicle gives back, in kilowatts (> 0). Absent: the vehicle only charges.                                               |
| `evSettings.bidirectional.minSocPercent`         | The state of charge at or under which the vehicle stops discharging. Default 0.                                                      |

`chargerCapabilities` is the JSON of [`cp.create`](control-plane.md) and of a
blueprint; `evSettings` is set like every other [vehicle setting](scenario-format.md).
Both are validated (zod schema in `packages/contracts/src/chargerCapabilities.ts`,
`chargerCapabilitiesProblem`) and ride existing columns: no migration.

### Charging profiles

On OCPP 2.1 a station with a bidirectional connector accepts, for
`TxProfile` and `TxDefaultProfile`:

| `operationMode`                       | Stored as                                                            | Electrical effect                                                                    |
| ------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `ChargingOnly` (or absent)            | The classic period                                                   | Import capped at `limit`.                                                            |
| `CentralSetpoint`, `CentralFrequency` | The period plus its V2X term (`setpoint`, `limit`, `dischargeLimit`) | `setpoint > 0`: import capped at `min(setpoint, limit)`. `setpoint < 0`: discharge.  |
| `Idle`                                | The period plus its V2X term                                         | No power; the connector goes to `SuspendedEVSE`. `evseSleep` is ignored (Q10.FR.05). |

The other modes are refused with the reason codes above. The kind `Dynamic`
is accepted for any of these periods and stored as an Absolute schedule that
starts at `dynUpdateTime`, which gives K28.FR.13 for free: a `duration` ends
the profile when no update arrives. `UpdateDynamicSchedule` replaces `limit`,
`setpoint` and `dischargeLimit` of the one period and restarts the schedule
at the station's time. A stored V2X profile reports through
`GetChargingProfiles` as the CSMS sent it (`operationMode`, `setpoint`,
`dischargeLimit`, kind `Dynamic` with `dynUpdateTime`), and
`ClearChargingProfile` removes it like any other.

A V2X period keeps a classic `limit` inside the simulator: the **import cap**
derived from its setpoint (`importLimitOf`). Every reader that only knows
limits (stacking, the composite schedule, power sharing) keeps working
unchanged, and sees 0 W of import while the vehicle discharges.

### What is simulated electrically

All of it is resolved in `resolveOperatingPoint`, from one instant:

```
discharge request  = |min(setpoint, 0)|, capped by |dischargeLimit|        (V2X.04)
export power       = min(request, connector maxDischargePowerW, vehicle maxDischargePowerKw)
                     0 unless the connector is Charging and both sides are bidirectional
                     0 once SoC ≤ vehicle minSocPercent
import power       = 0 while the period discharges; else the usual resolution
                     with the setpoint as one more cap
```

- **Energy conservation.** The export register integrates the export power
  second by second (`Energy.Active.Export.Register`), with and without a meter
  strategy ([when the seconds are computed](meter-realism.md#when-the-register-is-computed)), the import register is
  untouched, and the battery loses exactly the exported energy: with
  meter/SoC sync on, `SoC = initial + (imported − exported) / capacity`.
  3 kW for 600 s is 500 Wh, 5 % of a 10 kWh battery
  (`discharge.test.ts`).
- **Status.** A discharging period is not a pause: the connector stays
  `Charging` (2.1 ChargingStateEnumType counts energy flowing either way)
  although its import cap is 0. A zero or `Idle` period, or a discharge
  request to a vehicle or connector that cannot discharge, is the usual
  `SuspendedEVSE` of a 0 W limit.
- **Measurands.** `Power.Active.Import` 0, `Power.Active.Export` the export
  power, `Current.Export`, `Energy.Active.Export.Register` / `.Interval`,
  and on a bidirectional connector the two signed 2.1 measurands
  `Power.Active.Setpoint` (the CSMS's setpoint after the `limit` /
  `dischargeLimit` caps, negative for discharging) and
  `Power.Active.Residual` (Q §2.4). On any other connector these two stay the
  `"0"` of an unmodelled measurand. A bidirectional connector reports real
  Interval and Export values even without a [`meter`](meter-realism.md) object.
- **Limits.** The discharge is never above `|dischargeLimit|`, the connector's
  or the vehicle's ceiling. The station maximum profile and the power-sharing
  budget are import terms and do not cap it.

Deterministic example (10 kWh vehicle at 50 %, 230 V single phase, ticks of
1 s, a Relative `TxProfile` in watts):

| Period            | Setpoint | Import W | Export W | Register after the period | SoC after |
| ----------------- | -------- | -------- | -------- | ------------------------- | --------- |
| 0 s to 100 s      | +3600    | 3600     | 0        | import 99 Wh              | 50.99 %   |
| 100 s to 300 s    | −1800    | 0        | 1800     | export 100 Wh             | 49.99 %   |
| from 300 s (Idle) | 0        | 0        | 0        | unchanged                 | 49.99 %   |

(A tick reads the power at its own instant, so the tick at 100 s already
belongs to the discharge period.)

### Messages

On OCPP 2.1, with at least one bidirectional connector:

| Message                                             | Answer                                                                                                                                                               |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SetChargingProfile`                                | As above; a profile without 2.1 fields takes the [2.0.1 path](smart-charging.md) unchanged.                                                                          |
| `UpdateDynamicSchedule`                             | `Accepted` for a stored Dynamic profile (K28.FR.06, FR.09); `Rejected` / `InvalidProfile` for another kind (K28.FR.11); `Rejected` for an unknown id.                |
| `NotifyAllowedEnergyTransfer`                       | `Accepted` for a running transaction on a bidirectional connector, the list is kept (Q02.FR.06); `Rejected` / `TxNotFound` otherwise. No renegotiation follows.      |
| `AFRRSignal`                                        | `Rejected` / `NoSignalWattCurve` (Q08.FR.11): the station does not run LocalFrequency.                                                                               |
| `SetDERControl`, `GetDERControl`, `ClearDERControl` | A control store with the R04 rules (types from `derControls`): supersession by priority, `ReportDERControlRequest` paging, `NotSupported` / `Rejected` / `NotFound`. |

The DER controls are **stored and reported, not executed**: no control
changes the power yet.

## Out of scope

Not simulated, and why:

- **ISO 15118** (`NotifyEVChargingNeeds`, `NotifyEVChargingSchedule`, EVCCID,
  service renegotiation, Q01, Q02.FR.07): the simulator has no 15118 stack.
  The vehicle's capability comes from `evSettings`, not from a negotiation.
- **`LocalFrequency`, `LocalLoadBalancing`, `ExternalSetpoint`,
  `ExternalLimits`** (Q05 to Q09): they need a grid frequency, an upstream
  meter or an external system. The external EMS owns site and grid
  optimisation ([co-simulation](../analyses/ems-lms-cosimulation-interop.md));
  an EMS that wants to drive the simulator does it through the CSMS side
  (`CentralSetpoint`) for now.
- **Reactive power and per-phase setpoints** (`setpointReactive`, `_L2`,
  `_L3`), `evseSleep`, preconditioning.
- **Offline validity** (`maxOfflineDuration`, `invalidAfterOfflineDuration`,
  Q11, Q12) and `PullDynamicScheduleUpdate` (`dynUpdateInterval` is stored and
  reported, the station does not pull).
- **`TransactionEvent` with `OperationModeChanged`** (K01.FR.110) and the
  V2X measurand lists per mode (Q01.FR.33 to FR.35).
- **The composite schedule** shows a V2X period's import cap, not its
  setpoint or discharge limit.
- **Device model**: `V2XChargingCtrlr`, `DCDERCtrlr` and `ConnectedEV` are
  not registered; the device model has no variable that exists only on some
  stations, and adding them unconditionally would change every base report.
- **DER execution**: curves, `LimitMaxDischarge` as a cap, `NotifyDERStartStop`,
  `NotifyDERAlarm`, persistence of controls across a restart.
- **Losses on the way out** (a DC connector's `dcEfficiency` is applied to
  the import side only) and any grid model.
- **OCPP 1.6 and 2.0.1**: neither has these blocks. The forced export of
  [`meter.export`](meter-realism.md) remains the way to report export there.

## Related

- [Smart charging](smart-charging.md): how profiles are stored and resolved.
- [Meter realism](meter-realism.md): the Export measurands and the main meter.
- [EMS/LMS co-simulation](../analyses/ems-lms-cosimulation-interop.md): who owns site optimisation.
