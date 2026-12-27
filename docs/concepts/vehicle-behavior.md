---
title: Vehicle behavior
type: concept
summary: What a vehicle wants and when — the protocol-independent behavior domain (packages/vehicle), its policies and presets, how its demand enters the operating point, how it drives EV readiness, and how it can be extracted into its own repository.
sources:
  - packages/vehicle/src/contracts.ts
  - packages/vehicle/src/evaluate.ts
  - packages/vehicle/src/outlook.ts
  - packages/vehicle/src/VehicleBehaviorEngine.ts
  - packages/vehicle/src/presets.ts
  - packages/vehicle/src/config.ts
  - packages/vehicle/src/curve.ts
  - packages/core/src/cp/domain/connector/OperatingPoint.ts
  - packages/core/src/cp/domain/connector/Connector.ts
  - packages/core/src/cp/domain/charge-point/VehicleBehaviorDriver.ts
  - scripts/check-package-boundaries.ts
  - packages/core/src/cp/domain/connector/AutoTraffic.ts
  - packages/core/src/cp/domain/connector/vehicleStatus.ts
  - "issue #835"
  - "issue #453"
  - "issue #327"
related:
  - scenario-format.md
  - vehicle-profiles.md
  - power-sharing.md
  - meter-realism.md
  - control-plane.md
  - ../overview.md
updated: 2026-12-27
---

# Vehicle behavior

A vehicle is more than a battery with a charging curve: it decides when to ask
for energy, how much, when to pause and when it is done (#835). That decision is
the **vehicle behavior**. It lives in its own package, `packages/vehicle`
(`@ocpp-cp-simulator/vehicle`), which knows nothing of OCPP, connectors,
transports, React or the scenario runtime. The simulator adapts what it
outputs; it never reaches into it.

| Concept          | Responsibility                                       | Where                                                                             |
| ---------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------- |
| Vehicle profile  | What the vehicle can do (ceiling, curve, battery)    | [Vehicle profiles](vehicle-profiles.md), `EVSettings` (#327)                      |
| Physical state   | Connected, ready or not ready                        | `Connector.evConnection` (#453)                                                   |
| Vehicle behavior | What it wants and when                               | this page                                                                         |
| Delivered power  | `min(demand, vehicle, curve, CSMS profile, charger)` | `resolveOperatingPoint` ([Scenario format → operating point](scenario-format.md)) |

## Domain contracts

All time is epoch milliseconds, power is watts, energy is watt-hours.

- `ChargingIntent` — `targetSoc`, `requestedEnergyWh`, `departureAt` and
  `departureAfterMs` (the departure as time after the plug-in, for a scenario
  or a traffic generator without a wall-clock date; `departureAt` wins). An
  objective is **met** when any named criterion is reached; it is **unmet**
  when the departure has passed with the objective still open.
- `VehicleProfile` — `maxPowerW`, `batteryCapacityWh` and the optional
  `chargingCurve` (fractions of `maxPowerW`). The demand never applies the
  curve; only `departure-planned` reads it, to plan.
- `VehicleBehaviorPolicy` — when the vehicle asks (table below).
- `VehicleDemand` — `requestedPowerW`, `readyToCharge`, `stopRequested`,
  `reason`. No protocol term appears in it. `requestedPowerW` is `Infinity` for
  a vehicle with no known ceiling and no step in force, and `0` while not ready.
- `VehicleSnapshot` — `phase` (`waiting`, `charging`, `suspended`, `complete`,
  `departed`), `demand`, `objective` (`none`, `pending`, `met`, `unmet`, with the
  SoC and energy still missing) and `elapsedMs`. Demand and objective are
  observable apart from each other and from the delivered power.

`evaluateVehicleBehavior(spec, profile, state, observation, now)` is a pure
function: the same inputs give the same snapshot. `VehicleBehaviorEngine` wraps
it with an injected clock and the explicit `VehicleSessionState`
(`{ startedAt }`) for a consumer that does not carry the state itself. Nothing in
the package reads a clock, a random source or the environment, so a session
replays exactly.

### Policies

| `policy.type`       | The vehicle asks for energy…                                                                                   | Ends by itself at the objective     |
| ------------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `immediate`         | from the plug-in on                                                                                            | no (the objective is only reported) |
| `target-soc`        | from the plug-in on, until the objective is met                                                                | yes                                 |
| `delayed`           | after `delayMs` from the plug-in                                                                               | yes                                 |
| `scheduled-window`  | inside the daily `windows` (`startMinute`, `endMinute`, wrapping past midnight; `utcOffsetMinutes`)            | yes                                 |
| `manual-suspend`    | except during the `pauses` (`afterMs`, `durationMs`): an EV-initiated suspend and resume                       | yes                                 |
| `demand-steps`      | at the lowest `maxPowerW` of the latest step in force (`null` lifts it): a dynamic reduction and restoration   | yes                                 |
| `departure-planned` | from the latest start that still meets the objective by the departure (`assumedPowerW`, `marginMs`), see below | yes                                 |

A `demand-steps` request of 0 W is a request for nothing, not a disconnect: the
vehicle stays `charging` and ready. `stopRequested` is true only when the spec
sets `stopWhenDone` and the objective is met or the vehicle departed; by default
a reached target **stops the demand without ending the transaction**.

### Charging before a planned departure

`departure-planned` stays connected and waiting, then asks for energy from the
latest start that still meets the objective by the departure, minus `marginMs`
(default 0). The duration is planned along the vehicle's own curve at
`assumedPowerW` (default its ceiling): `estimateChargeDurationMs` is the exact
integral of `C / 100 / P(SoC)` over the piecewise-linear curve capped by that
power (a flat stretch takes `E / P`; a linear one from `p0` to `p1` takes
`E × ln(p1 / p0) / (p1 − p0)`). For the issue's example (60 kWh, 20 → 80 %,
11 kW, leaving at 07:00) that is 36 kWh / 11 kW = 3 h 16 min 21.8 s, so the
vehicle asks from 03:43:38. With both a SoC and an energy target it plans for
the one that finishes first; an energy target without a known SoC or battery
is planned flat. Once energy has flowed it keeps asking until the objective,
so re-planning from a later SoC never flips it back to waiting. A session it
cannot plan (no departure, no target it can size, no finite ceiling) charges at
once (`reason` `departure-unplannable`). The plan is the vehicle's
expectation only: a CSMS that allocates less than `assumedPowerW` makes the
objective `unmet` at the departure, which is the point of the test.

## The battery curve

The piecewise-linear acceptance curve (`ChargingCurvePoint`,
`normalizeChargingCurve`, `powerFractionAtSoc`, #301 / #327) lives in
`packages/vehicle/src/curve.ts`, with `acceptedPowerW` and
`estimateChargeDurationMs`. The simulator's `ChargingCurve.ts` and
`EVSettings.ts` re-export it and the operating point uses it, so there is one
implementation and it travels with the package. The electrical conversions
(amperes, phases, power factor) stay with the simulator: they read the
charging profile's `numberPhases` and the EVSE wiring.

## Presets

`VEHICLE_BEHAVIOR_PRESETS` (selected by `vehicleBehavior.preset`): `immediate`,
`target-soc`, `delayed-15min`, `overnight` (22:00–07:00 UTC), `ev-pause-resume`
(2 minutes paused after 5) and `demand-dip` (3.7 kW from minute 5, restored at
minute 10), and `departure-planned` (the departure and the target come from
the intent). A config may override a preset's `policy`, `intent` fields and
`stopWhenDone`.

## In the simulator

`EVSettings.vehicleBehavior` (`{ preset?, policy?, intent?, stopWhenDone? }`)
selects the behavior. Because it is an EV-settings field it travels through
every surface that writes EV settings: `set_ev_settings` (a merge patch, `null`
removes it), a scenario's `evSettings`, the Local-mode settings, and the web
console's connector Config dialog (**Charging behavior**, presets only). A behavior that
cannot run (unknown preset, malformed policy, `targetSoc` outside 0–100) is
refused before anything is written, as `invalid_params` over the control plane.
No behavior set means the vehicle asks for all it can take, as before.

- **Intent.** The session's target SoC (`transaction.targetSoc ??
evSettings.targetSoc`) is the intent unless `intent` overrides it; progress is
  the connector's SoC and the energy since the transaction's `meterStart`.
- **Time origin.** The behavior's clock starts when the cable is plugged in
  (`evPlugIn`, or the transaction when it starts without a plug-in). A daemon
  restart re-starts it.
- **Demand → power.** The connector puts the demand into the one
  `resolveOperatingPoint` as a `demand` term: it caps what the battery accepts
  (`acceptedW`, `accumulationCapW`, so the register, `Power.Active.Import` and
  `Current.Import` agree), after the charging curve. It never raises a limit and
  never changes the offer: `Power.Offered` stays the EVSE's, and a CSMS charging
  profile is never rewritten. `limitedBy` reads `vehicle` when the demand
  binds.
- **Readiness.** `VehicleBehaviorDriver` (one per connector, no timer without a
  behavior) reads the demand on a grid of one second that begins when the
  behavior is set, and on every transaction, status and settings change. It
  skips the seconds at which looking would change nothing: `demandOutlook` says
  until when the clock leaves the demand as it is, and the register when it can
  reach the objective at the earliest. It calls the existing `ChargePoint.evSetReady` (#453) — the
  one code path of a manual ready/not-ready. A vehicle that is waiting, paused or
  done therefore appears as `SuspendedEV` on OCPP 1.6 (§4.9, transitions C4 and
  D3, StatusNotification) and as `TransactionEvent` `Updated` with
  `chargingState` `SuspendedEV` on 2.0.1 (ChargingStateEnumType). The driver
  reacts after the event that caused it, never inside it, so the wire order is
  that of the events. While a behavior is set it owns the readiness: a manual
  `evSetReady` is overwritten on the next look.
- **A transaction that starts for a not-ready EV** goes straight to
  `SuspendedEV`, never `Charging` first (1.6 §4.9 B4, "All prerequisites for
  charging are met but EV does not start charging"; #871), with the energy
  offer withheld so that the vehicle's readiness resumes `Charging`. On 1.6
  the `StartTransaction.conf` moves `Preparing` to `SuspendedEV`; on 2.x the
  `Started` event (or, with `TxStartPoint` `EVConnected`, the `Updated` that
  carries the idToken) reports `chargingState` `SuspendedEV`.
- **2.x and a connector that still shows `Preparing`.** A 2.x session charges
  from its `Started` event on, and nothing moves its connector to `Charging` by
  itself. A vehicle that pauses there changes the charging state all the same:
  `Updated` with `SuspendedEV`, and with `Charging` when it asks again
  (2.0.1 E02.FR.13, E01.FR.18; #1717). The connector follows. What counts is the
  state last reported, so a pause before the `Started` event is only in that
  event.
- **StartTransaction.conf.** An EV that already is `SuspendedEV` with its energy
  offer withheld stays so when the CSMS accepts the transaction (1.6 §4.8); it
  was driven to `Charging` before.
- **Stop.** With `stopWhenDone` the driver ends the transaction as a stop the
  EV asked for (#871): on 2.x the Ended event carries `triggerReason`
  `StopAuthorized` and `stoppedReason` `StoppedByEV` (E15.FR.04); with a
  `TxStopPoint` lacking `Authorized` it is one Updated `StopAuthorized` and the
  transaction ends at the cable (E15.FR.05). OCPP 1.6 has no such `Reason`
  (`EVDisconnected` is the cable leaving), so its StopTransaction.req carries
  none, which reads as `Local`.
- **Protocol honesty.** OCPP 1.6 cannot carry charging intent, and nothing here
  pretends it can. ISO 15118 charging needs, V2G and battery physics are out of
  scope.
- **Background traffic** (#300) sessions follow a behavior when its config,
  or the drawn pool vehicle, names one (`vehicleBehavior`, see
  [Control plane → Background traffic](control-plane.md#background-traffic));
  each session is a new vehicle whose clock starts at that session.
- **Observable.** While a behavior is set and a cable is connected, each
  connector of `status` (and the client's connector snapshot, Local mode
  included) carries `vehicle`: `phase`, `readyToCharge`, `requestedPowerW`
  (`null` for a vehicle with no limit of its own, the domain's `Infinity`),
  `stopRequested`, `reason` and `objective` (`status`, `remainingSoc`,
  `remainingWh`) — what the vehicle wants, apart from what the connector
  delivers. Without a behavior the key is absent. It is read when the status
  is built: a demand step that changes no status is seen by the next `status`
  call, not pushed.

## Architecture rule and extraction

`scripts/check-package-boundaries.ts` lists `vehicle` with **no** allowed
dependencies, so it cannot import any other package of the repository; `packages/vehicle/src/__tests__/boundary.test.ts` keeps the same rule
beside the code (relative imports only, no `dependencies`). To publish the
package or move it to its own repository, copy `packages/vehicle/`, give it a
real name and version in `package.json` and replace the `exports` map; the
contracts do not change, and the simulator then imports it by name. Do that when
a second consumer exists.

## Tests

`packages/vehicle/src/__tests__` (the policies, departure met and unmet, replay,
the boundary; `curve.test.ts` and `departurePlanned.test.ts` against
hand-computed durations), `OperatingPoint.demand.test.ts` (EV demand below and above the
CSMS allocation, the charger cap, the curve), `VehicleBehaviorDriver.test.ts`
(pause, resume, dip and stop on a virtual clock) and
`vehicleBehavior.bun.test.ts` (the 1.6 and 2.0.1 wire effects).
