---
title: Smart charging
type: concept
summary: How the station stores, selects and evaluates charging profiles (SetChargingProfile, ClearChargingProfile, GetCompositeSchedule) on OCPP 1.6 and 2.x — which anchor a schedule counts from, when a profile ends, and which one wins.
sources:
  - packages/core/src/cp/domain/connector/ChargingScheduleResolver.ts
  - packages/core/src/cp/domain/connector/Connector.ts
  - packages/core/src/cp/domain/connector/ScheduleLimiter.ts
  - packages/core/src/cp/domain/connector/ConnectorChargingProfiles.ts
  - packages/core/src/cp/domain/charge-point/ChargingProfileStore.ts
  - packages/core/src/cp/infrastructure/transport/handlers/call/SmartChargingHandlers.ts
  - packages/core/src/cp/infrastructure/transport/v201/smartChargingV201.ts
  - packages/core/src/cp/infrastructure/transport/v21/setChargingProfileV21.ts
  - "issue #705"
  - "issue #706"
  - "issue #735"
  - "issue #707"
  - "issue #723"
  - "issue #729"
  - "issue #737"
related:
  - bidirectional-charging.md
  - charging-sessions.md
  - charger-engine.md
  - ocpp-versions-and-transports.md
  - ../entities/default-behaviors.md
updated: 2026-12-24
---

# Smart charging

A CSMS limits a connector with charging profiles: `SetChargingProfile` installs
one, `ClearChargingProfile` removes some and `GetCompositeSchedule` asks what
limit results. The station keeps profiles per connector and, for
`connectorId = 0`, in a station store; the limit it applies is resolved from
them for every MeterValue sample (see [Default behaviors](../entities/default-behaviors.md)
for the actions). This page records how a stored profile is evaluated.

## Stored fields (OCPP 1.6)

`SetChargingProfile` keeps `chargingProfileId`, `stackLevel`, purpose, kind,
`recurrencyKind`, `validFrom` / `validTo` and, from the schedule,
`startSchedule`, `duration`, `minChargingRate`, the rate unit and the periods
(`ActiveChargingProfile`). They persist as the profile's JSON in
`charging_profiles`, so a restart restores them.

## Anchor and end of a schedule (1.6)

OCPP 1.6 §7.13 defines `startSchedule` as the starting point of an absolute
schedule; `validFrom` / `validTo` only bound when the profile may apply.

| Kind                       | `startPeriod` offsets count from                                                             |
| -------------------------- | -------------------------------------------------------------------------------------------- |
| `Relative`                 | The start of the transaction (`startSchedule` is ignored).                                   |
| `Absolute`                 | `startSchedule`; without it `validFrom`; without that the transaction start.                 |
| `Recurring` Daily / Weekly | `startSchedule`, else `validFrom`, else the transaction start, wrapping every 24 h / 7 days. |

- A schedule whose `startSchedule` is still in the future is not in effect yet.
- A schedule ends when its `duration` has elapsed, counted from the same
  anchor (per cycle for `Recurring`). Profile selection skips an ended profile,
  so the next lower `stackLevel` applies (errata 3.43), and no limit applies
  when none is left.
- A `Recurring` schedule never runs a period or a duration past its cycle:
  periods with `startPeriod` at or beyond 24 h (Daily) or 7 days (Weekly) are
  ignored and the duration is capped at the cycle (errata 3.44).
- `GetCompositeSchedule` uses the same anchor and end: the end of a schedule
  inside the window is a slice boundary. The composite is built from the
  profile selected at the anchor instant, so a profile that ends inside the
  window leaves its remaining slices uncapped instead of falling through to a
  lower stack level.

Selection itself is unchanged: on a connector a `TxProfile` outranks every
`TxDefaultProfile` (connector-own and station-wide compete by `stackLevel`), and
the station's `ChargePointMaxProfile` combines with the winner through `min`.

## ClearChargingProfile (1.6)

Matching follows 1.6 §5.5 and §6.13 with errata 3.25 and 3.26:

| Request                          | Removes                                                                                                                                                     |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id` present                     | The profile with that id, in the station store or on any connector. `connectorId`, `chargingProfilePurpose` and `stackLevel` are ignored.                   |
| no `id`, some of the other three | Every profile matching all the given fields (logical AND). `connectorId` absent searches the station store and every connector, `0` the station store only. |
| no field at all                  | Every profile, station store and all connectors.                                                                                                            |

The answer is `Accepted` when at least one profile was removed and `Unknown`
(§7.21: "No Charging Profile(s) were found matching the request") when none
was. The 2.x `ClearChargingProfile` is a separate handler and is unchanged.

## GetCompositeSchedule answer (1.6)

The 1.6 `GetCompositeSchedule.conf` carries `scheduleStart` (the instant the
composite starts, now) and a `chargingSchedule` with `duration`,
`chargingRateUnit` and the periods. It does **not** carry
`chargingSchedule.startSchedule`: the 1.6 errata 3.57 says the field "must be
omitted" when a ChargingSchedule is part of a `GetCompositeSchedule.conf`
(§6.22, §7.13). The 2.x answer is a different message and is not affected.

A `chargingSchedule` carries at least one period (§7.13). When no profile
limits any part of the requested window, a connector with a configured maximum
delivery power ([`chargerCapabilities`](control-plane.md)) answers one period with that limit; any
other connector, and connector 0, answer `Rejected`, because the station has
no schedule to report.

On every version the periods' `startPeriod` values are whole seconds from
`scheduleStart` (an `integer` in the schema, 1.6 §7.15, 2.0.1
`ChargingSchedulePeriodType`). `scheduleStart` is the instant of the request,
so a profile boundary rarely falls on a whole second of it: the boundary is
rounded up to the first whole second at which the new limit holds.

## SetChargingProfile preconditions (2.0.1 and 2.1)

One handler serves both versions. A request the station refuses installs
nothing and answers `Rejected` with a `statusInfo.reasonCode`:

| Request                                                                                                                              | Answer                             | Clause                 |
| ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- | ---------------------- |
| `TxProfile` on an EVSE with no running transaction                                                                                   | `Rejected`, `TxNotFound`           | K01.FR.09              |
| `TxProfile` whose `transactionId` is not the EVSE's running transaction (the `transactionId` the station sent in `TransactionEvent`) | `Rejected`, `TxNotFound`           | K01.FR.33              |
| `TxDefaultProfile` on EVSE 0 while a `TxDefaultProfile` with the same `stackLevel` and another `id` is installed on a specific EVSE  | `Rejected`, `DuplicateProfile`     | K01.FR.52              |
| `TxDefaultProfile` on an EVSE while one with the same `stackLevel` and another `id` is installed on EVSE 0                           | `Rejected`, `DuplicateProfile`     | K01.FR.53              |
| An `evseId` the station does not have                                                                                                | `Rejected`, `UnknownEVSE`          | K01.FR.28              |
| More than one `chargingSchedule` (the station has no ISO 15118 session)                                                              | `Rejected`, `InvalidSchedule`      | K01.FR.34              |
| First `chargingSchedulePeriod` with `startPeriod` other than 0                                                                       | `Rejected`, `InvalidSchedule`      | K01.FR.31              |
| Periods not in strictly increasing `startPeriod` order                                                                               | `Rejected`, `InvalidSchedule`      | K01.FR.35              |
| A period with `phaseToUse` (the station does not support AC phase switching)                                                         | `Rejected`, `InvalidSchedule`      | K01.FR.48              |
| `ChargingStationMaxProfile` with `chargingProfileKind` `Relative`                                                                    | `Rejected`, `InvalidProfile`       | K01.FR.38              |
| `TxProfile` on EVSE 0, `ChargingStationMaxProfile` on an EVSE, unknown purposes / kinds, unrepresentable schedules                   | `Rejected` (no reason code)        | existing checks        |
| 2.1 only: `chargingProfilePurpose` `PriorityCharging` or `LocalGeneration` (no `SmartChargingCtrlr.SupportedAdditionalPurposes`)     | `Rejected`, `UnsupportedPurpose`   | K01.FR.120             |
| 2.1 only: a period with an `operationMode` other than `ChargingOnly` (no `V2XChargingCtrlr.SupportedOperationModes`)                 | `Rejected`, `InvalidOperationMode` | K01.FR.114, K01.FR.115 |
| 2.1 only: `dynUpdateInterval` or `dynUpdateTime` (the station has no `Dynamic` profiles)                                             | `Rejected`, `InvalidProfile`       | K01.FR.122             |
| 2.1 only: `useLocalTime: true`, `randomizedDelay` > 0, `limitAtSoC`, or a period with `evseSleep: true`                              | `Rejected`, `InvalidSchedule`      | K01.FR.123-126         |

The 2.1 rows hold because the station reports none of the 2.1
`SmartChargingCtrlr.SupportsFeature` variables (`UseLocalTime`,
`RandomizedDelay`, `LimitAtSoC`, `DynamicProfiles`, `EvseSleep`), so each option
is "not supported" (2.1 Part 2 §2.10.17-§2.10.23). `operationMode: "ChargingOnly"`
is the default (K01.FR.110) and is accepted; the station keeps no operation
mode, as it keeps no `phaseToUse`. `maxOfflineDuration` is accepted and has no
effect (`SupportsFeature[MaxOfflineDuration]` is absent). 2.0.1 is unchanged:
its schema has none of these fields. Code: `transport/v21/setChargingProfileV21.ts`.

`startSchedule` is not required: an Absolute or Recurring schedule without it
counts from `validFrom` or the transaction start (see the anchor table), and a
Relative schedule ignores it, although K01.FR.40 / K01.FR.41 ask the CSMS to
send it, or leave it out, by kind.

A `TxProfile` that matches the running transaction is accepted, applies to that
transaction only and is removed when the transaction ends. A `TxProfile`
without `transactionId` binds to the running transaction (K01.FR.03 is an
obligation of the CSMS; the station does not reject the omission). The same
`id` replaces the installed profile (K01.FR.05); two specific EVSEs may reuse a
stack level.

## RequestStartTransaction with a chargingProfile (2.0.1 and 2.1)

The `chargingProfile` of a `RequestStartTransaction` is checked like a
`SetChargingProfile` (the schedule rules above); one that fails is answered
`Rejected` with `InvalidSchedule` or `InvalidProfile` and nothing starts
(K05.FR.05). An accepted one becomes the TxProfile of the transaction the
request starts: it is installed on the EVSE as the transaction begins, before
the first meter value, reported by `GetChargingProfiles`, used by
`GetCompositeSchedule` (F01.FR.10, K05.FR.03) and removed when the transaction
ends. A scenario that takes the request (`remoteStartTrigger`) starts the
transaction itself and does not install the profile.

## V2X periods and Dynamic profiles (2.1)

A period with an `operationMode`, a `setpoint` or a `dischargeLimit`, and a
profile of kind `Dynamic`, are Rejected like any period the station cannot
represent, unless the station has a bidirectional connector (#1159). Then
`ChargingOnly`, `CentralSetpoint`, `CentralFrequency` and `Idle` periods are
stored with their V2X fields, `UpdateDynamicSchedule` updates a Dynamic
profile, and the rejections carry the reason codes of blocks K and Q:
[Bidirectional charging](bidirectional-charging.md).

## GetChargingProfiles (2.0.1 and 2.1)

The answer is `Accepted` (or `NoProfiles`) and the profiles follow in
`ReportChargingProfiles` requests, one per EVSE. `evseId` scopes the search
(K09.FR.04-06):

| `evseId` in the request | Profiles reported                                                        |
| ----------------------- | ------------------------------------------------------------------------ |
| `n > 0`                 | Only those installed on EVSE `n` (station-level profiles are not added). |
| `0`                     | Only the station-level ones (`ChargingStationMaxProfile`, EVSE 0).       |
| absent                  | All of them: the station-level group first, then each EVSE.              |

Every report carries the request's `requestId` (K09.FR.01). When the profiles
span more than one report, every report but the last has `tbc: true`
(K09.FR.02); the last one omits `tbc`, and so does the only report of a
single-group answer.

## Validity window and schedule anchor (2.0.1 and 2.1)

`validFrom` / `validTo` (the validity window) and the schedule's
`startSchedule` (where the periods count from) are stored and reported as
separate fields, as sent: K01.FR.36 / K01.FR.37 make the profile valid when
`validFrom <= now < validTo`, and K01.FR.30 starts imposing a schedule at its
`startSchedule`. `GetChargingProfiles` reports back exactly what was set, and
leaves out a field that was not sent (a profile with only `startSchedule` has
no `validFrom`). The anchor table above applies to 2.x too: an Absolute or
Recurring schedule counts from `startSchedule`, else `validFrom`, else the
transaction start. The 2.x `duration` of a schedule is stored, reported and
ends the schedule as in 1.6: a period whose `startPeriod` is at or past it is
never executed and the next lower `stackLevel` applies once it has elapsed
(K01.FR.11-13). `minChargingRate` is not stored yet.
