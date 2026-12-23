---
title: Load management benchmark
type: concept
summary: A seeded, wall-clock-free benchmark for external CSMS / LMS algorithms — a plan of multi-station arrivals, departures and supply limit changes, the scenarios that replay it, timestamped offered/actual power samples and the physical bounds they are judged against (#1161).
sources:
  - packages/core/src/loadBenchmark/types.ts
  - packages/core/src/loadBenchmark/plan.ts
  - packages/core/src/loadBenchmark/bounds.ts
  - packages/core/src/loadBenchmark/scenarios.ts
  - packages/core/src/loadBenchmark/sampler.ts
  - packages/core/src/loadBenchmark/__tests__/plan.bun.test.ts
  - packages/core/src/loadBenchmark/__tests__/run.bun.test.ts
  - "issue #1161"
  - "issue #835"
  - "issue #931"
related:
  - vehicle-behavior.md
  - power-sharing.md
  - smart-charging.md
  - scenario-format.md
  - fleet-templates.md
  - ../analyses/ems-lms-cosimulation-interop.md
updated: 2026-12-24
---

# Load management benchmark

The benchmark exercises an **external** CSMS or LMS: it supplies the vehicles,
the chargers and the physical truth, never the allocation algorithm (#1161,
building on the vehicle behavior of #835 and the co-simulation note of #931).
The LMS under test answers the plug-ins with `SetChargingProfile` (or whatever
it uses); the benchmark records what the chargers then offered and drew and says
whether that was physically possible and inside the site supply.

Everything is a pure function of a seed. Times are **seconds from the start of
the run**; nothing reads a wall clock or an unseeded random source, so the same
spec gives the same plan, scenarios and bounds, and on a virtual clock the same
samples.

## The pieces

| Piece           | Function (`packages/core/src/loadBenchmark`)    | What it does                                                                               |
| --------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Spec            | `LoadBenchmarkSpec`                             | Seed, stations, horizon, supply limit and its changes, vehicle mix                         |
| Plan            | `generatePlan(spec)`                            | Seeded visits per station, the supply timeline, each station's supply phase                |
| Scenarios       | `planScenarios(plan)`                           | One [scenario](scenario-format.md) per visit plus the second to start it at                |
| Samples         | `sampleConnector(station, connectorId, t)`      | One timestamped reading from the connector's operating point (the record MeterValues read) |
| Bounds          | `physicalBoundsAt(plan, t)`                     | Supply limit, per-phase demand ceiling, deliverable maximum, per-connector ceilings at `t` |
| Check           | `checkSamples(plan, samples, { graceSeconds })` | Violations, in time order; empty is a pass                                                 |
| Timeline export | `samplesToJsonl(samples)`                       | The published timeline, one JSON object per line                                           |

## Spec

| Field                                                          | Meaning                                                                                                          |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `seed`, `stations` (1..200), `horizonSeconds` (up to one week) | Same seed, same plan. Stations are `CP-001`..; one connector each.                                               |
| `voltageV` (230), `stationMaxCurrentA` (32)                    | Phase-to-neutral volts; the charger's own per-phase cap.                                                         |
| `supply.limitA`                                                | The site supply limit **per phase** in amperes (for example 32).                                                 |
| `supply.changes`, `supply.randomChanges`                       | Explicit `{ atSeconds, limitA }` changes; plus `count` seeded changes drawn from `minA`..`maxA` at seeded times. |
| `arrivals.minGapSeconds`..`maxGapSeconds` (30..300)            | Seeded gap before the first arrival and between a departure and the next.                                        |
| `arrivals.minStaySeconds`..`maxStaySeconds` (300..1800)        | Seeded plugged-in time of a visit.                                                                               |
| `vehicles.threePhaseShare` (0.5)                               | Share of three-phase vehicles; the others are single-phase.                                                      |
| `vehicles.maxCurrentA` (`[16, 32]`)                            | Vehicle ceiling per phase, picked per visit.                                                                     |
| `vehicles.priorityLevels` (3)                                  | Priorities 1 (lowest)..n. The priority travels in the idTag, `P<priority>-<vehicleId>`.                          |
| `vehicles.reconnectShare` (0.2), `min/maxReconnectGapSeconds`  | Share of visits where the cable comes out and the same vehicle goes back in after a short gap.                   |

Each station draws from its own seeded stream, so adding a station leaves the
visits of the others unchanged. A single-phase vehicle draws from the station's
supply phase (`stationPhase`: `CP-001` on L1, `CP-002` on L2, `CP-003` on L3,
then around again), a three-phase vehicle from all three.

## Scenarios

`planScenarios` returns, per visit, `{ cpId, connectorId, startAtSeconds,
scenario }`. The scenario plugs in, starts a transaction with the
priority-carrying idTag, waits for the stay, stops and unplugs. The vehicle is
its `evSettings` (phases, voltage, ceiling from the lower of vehicle and
charger). The scenario holds no time of day: **start it on `cpId` at
`startAtSeconds`**, on a virtual clock or a scaled one. A reconnect is the
second visit of one `vehicleId` (`reconnect: true`).

## Expected physical bounds

At any second the bounds are a function of the plan alone:

- **Per connector**: ceiling = `min(vehicleMaxCurrentA, stationMaxCurrentA)`
  per phase, `× phases × voltage` in watts.
- **Per phase**: `demandCeilingA` is the sum of the ceilings of the vehicles
  plugged in on that phase; `maxDeliverableA = min(supplyLimitA, demandCeilingA)`.
  An allocation that delivers less leaves capacity unused; the benchmark does
  not call that a violation (compare `maxDeliverableW` to the delivered sum to
  score it).

## What `checkSamples` judges

| Kind                    | Raised when                                                                                                                                                             |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `no-session-power`      | A connector draws power without a planned session or a running transaction                                                                                              |
| `above-offer`           | Drawn power exceeds the offered power (0.5 % and 1 W of slack)                                                                                                          |
| `above-vehicle-ceiling` | The line current exceeds the session's ceiling                                                                                                                          |
| `above-supply-phase`    | The summed current on a phase exceeds the supply limit in force; not judged for `graceSeconds` after a supply decrease or an arrival (the LMS reaction time; default 0) |

The first three are physical and have no grace. Current slack is `toleranceA`
(0.1 A).

## Running it

The library has no CLI command yet. The regression test
`loadBenchmark/__tests__/run.bun.test.ts` is the worked example: three
stations on virtual clocks, the scenarios started at their seconds, a
stand-in LMS answering with `SetChargingProfile`, a sample of every connector
every second, and the run executed twice to prove the timelines are byte-equal.
Replace the stand-in with the CSMS under test and keep the sampler and the
check.

## Gaps

- No CLI or daemon command runs a plan end to end: starting a scenario at a
  second and sampling every connector is done by the caller.
- A reconnect is an EV unplug and re-plug (a new transaction), not a WebSocket
  drop; the fleet and network simulation primitives can add the latter around
  the same scenarios.
- External electrical limits (the `electrical.*` proposal of
  [#931](../analyses/ems-lms-cosimulation-interop.md)) do not exist, so the
  limit changes are the CSMS's to apply through charging profiles.
- Per-phase accounting uses the line current of the operating point; a charger
  that switches phases is out of scope.
