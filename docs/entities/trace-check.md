---
title: trace check subcommand
type: entity
summary: "`ocpp-cp-sim trace check` — physical and protocol invariants of a recorded session (energy register, energy vs power, SoC, limits and charging profiles, phases, meter timing, transaction order, StatusNotification transitions), as a pure checker in packages/trace and a CLI that exits 1 on violations; run in the test suite over the golden fixtures and bundled scenarios."
sources:
  - packages/trace/src/invariants/
  - apps/cli/src/traceCheck/
  - apps/cli/src/traceCheck/__tests__/
  - apps/cli/src/__tests__/traceCheck.bun.test.ts
  - "issue #1227"
related:
  - cli.md
  - trace-replay.md
  - analyze.md
  - ../concepts/trace-format.md
  - ../concepts/meter-realism.md
  - ../concepts/smart-charging.md
updated: 2026-12-24
---

# `trace check` subcommand

```bash
ocpp-cp-sim trace check <trace.jsonl | -> [--json] [--only <id,...>]
                         [--battery-capacity-wh <n>] [--max-power-w <n>] [--max-current-a <n>]
                         [--nominal-voltage-v <n>] [--sample-interval-s <n>] [--sample-interval-tolerance-s <n>]
                         [--energy-tolerance <f>] [--limit-tolerance <f>] [--electrical-tolerance <f>]
                         [--power-factor-min <f>] [--charge-efficiency-min <f>] [--limit-grace-s <n>]
                         [--ocpp-version 1.6|2.0.1|2.1] [--max-shown <n>]
```

Reads a recorded session — a [trace file](../concepts/trace-format.md)
written by `--trace-output` (JSON Lines of v1.1 records, or one JSON array of
them; `-` reads stdin) — and checks that it is physically and protocol-wise
consistent (#1227). Unlike [`analyze`](analyze.md), which looks for CSMS
failure patterns, `trace check` asks whether the **station's** output could
come from a real charger: does the register only rise, does the energy match
the power, does the power stay under the limit in force? It never starts a
charge point and needs none of the optional `@open-ocpp-trace/*` packages.

| Exit | Meaning                                                    |
| ---- | ---------------------------------------------------------- |
| 0    | No invariant violated                                      |
| 1    | At least one violation (listed with the offending records) |
| 2    | Bad flags, unreadable file, or a line that is not a record |

The human output starts with `OK: …` or `FAIL: N violation(s) in M records`,
then a table of every invariant with how often it was checked, violated and
not evaluated, then the violations per invariant (at most `--max-shown`, default
20, each) with the rule and the 1-based record numbers. `--json` prints one
object `{ok, records, violations, summary}`; every violation carries
`invariant`, `message`, `rule`, `chargePointId`, `connectorId`,
`transactionId`, `values` (the numbers) and `records` (`{index, record}`,
0-based).

The checker itself is a pure function,
`checkTraceInvariants(records, options)` in
[`packages/trace/src/invariants/`](../../packages/trace/src/invariants/), for
code that has the records in memory.

## Invariants

A record without a usable timestamp (a masked `<ts>` in a fixture, a missing
field) makes the time-based checks count as **not evaluated**, never as a pass
or a violation. Charge points are checked separately (`chargePointId`).
A CALL sent again — the same message id, or a transaction message retried with
the same payload after a CALLERROR or no answer (1.6 §3.7, 2.0.1 E13) — counts
once.

| Id                  | What must hold                                                                                                                                                                                                                                                                                                                                  |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `energy.monotonic`  | `Energy.Active.Import.Register` and `…Export.Register` never fall within a transaction; 1.6 `meterStart` ≤ every sample ≤ `meterStop`. Samples are ordered by their timestamps (StopTransaction `transactionData` repeats earlier ones). A `Transaction.Begin` reading repeated in 2.x `Ended` has the register already reported for the begin. |
| `energy.integral`   | Between two samples with E and P: ΔE within `[min(P1,P2)·Δt·(1−tol), max(P1,P2)·Δt·(1+tol)]` plus the wire rounding of E and P, the integral of a power that moves monotonically between them. A status or charging-state change in between lowers the bound to 0.                                                                              |
| `soc.consistent`    | SoC within 0..100, not falling while the EV imports; with `--battery-capacity-wh`, ΔSoC · capacity / 100 within `[efficiencyMin · ΔE, ΔE]` plus rounding, for every pair and for the first-to-last span.                                                                                                                                        |
| `limit.power`       | Power (and current) never above `--max-power-w` / `--max-current-a`, the `Power.Offered` / `Current.Offered` of the same sample, or the charging-profile limit in force at the sample time ([below](#charging-profiles)).                                                                                                                       |
| `electrical.phases` | Per phase P ≤ V·I and P ≥ powerFactorMin·V·I (the sampled `Power.Factor` when present); the phase powers add up to the total; a total without phase pairs lies between one and three phases' worth of V·I. Without a sampled voltage, `--nominal-voltage-v` ±10 % is used.                                                                      |
| `meter.timestamps`  | Samples of a transaction are reported in measurement order, except the [begin reading in Ended](#the-begin-reading-in-ended); periodic samples are `MeterValueSampleInterval` (2.0.1 `SampledDataCtrlr.TxUpdatedInterval`) apart from the transaction start, ± the tolerance, with no longer gap before the end; none while the interval is 0.  |
| `transaction.order` | 1.6: MeterValues of a transaction only after the StartTransaction.conf that gave its id and before its StopTransaction; one StopTransaction. 2.0.1: one `Started` with the lowest `seqNo`, at most one `Ended` with the highest, `seqNo` contiguous (E01.FR.07, E 1.3.2.1).                                                                     |
| `status.transition` | 1.6: the §4.9 transition table with errata 3.20 (B6, Preparing → Finishing); connector 0 only Available / Unavailable / Faulted. 2.0.1: no Occupied, Faulted or Unavailable → Reserved (H01.FR.11, .12, .14). A BootNotification starts every connector afresh.                                                                                 |

The sample interval is read from the trace (an accepted 1.6
`ChangeConfiguration` of `MeterValueSampleInterval`, an accepted 2.0.1
`SetVariables` of `SampledDataCtrlr.TxUpdatedInterval`), else from
`--sample-interval-s`; without either the gap checks are not evaluated. A
BootNotification between two samples skips that gap.

### The begin reading in Ended

2.x `TransactionEvent(Ended)` carries the reading taken at the start of the
transaction once more (2.0.1 E06.FR.11), after every periodic sample was sent.
Only a meter value in `Ended` whose readings all have the context
`Transaction.Begin` is not compared with the samples of earlier messages. It is
held to this instead:

- the meter values inside `Ended` are in time order (`meter.timestamps`);
- it is not later than any sample already reported for the transaction
  (`meter.timestamps`);
- when a begin reading was already reported, its registers are the same, in Wh
  and with the wire rounding of both (`energy.monotonic`).

`Ended` also carries the sampled history `SampledDataCtrlr.TxEndedInterval`
(context `Sample.Periodic`) and `TxEndedAlignedInterval` (`Sample.Clock`) ask
for (2.0.1 E06): taken during the transaction and reported at its end. A meter
value in `Ended` whose readings are all of those contexts is that history. It
is older than the Updated events before it by design and spaced by the Ended
interval, so it is neither held to the order of earlier messages nor to the
`MeterValueSampleInterval` spacing, only to time order inside `Ended`
(`meter.timestamps`).

Any other sample older than one already reported is a violation, also inside
`Ended`. 1.6 StopTransaction `transactionData` is a history by definition and is
not part of the order check.

### Charging profiles

The limit in force is rebuilt from what the trace shows the station
**accepted**: `SetChargingProfile`, a profile sent with
`RemoteStartTransaction` / `RequestStartTransaction`, and
`ClearChargingProfile` (by id or by connector / purpose / stack level). The
evaluated subset, with the clauses it follows:

- kinds `Absolute` (`startSchedule`, else the time the profile was set),
  `Relative` (from the transaction start) and `Recurring` `Daily` / `Weekly`;
  `validFrom` / `validTo` (2.0.1 K01.FR.10), the schedule `duration`
  (K01.FR.11, K01.FR.12);
- per purpose the highest `stackLevel` in force (1.6 §3.13.2, 2.0.1
  K01.FR.17), a connector's own profile before connector 0's;
- `TxProfile` over `TxDefaultProfile` for its transaction only, and the lower
  of that and the station maximum (`ChargePointMaxProfile`,
  `ChargingStationMaxProfile`, `ChargingStationExternalConstraints`)
  (1.6 §3.13.1, §3.13.3);
- a profile with the same id, or the same target, purpose and stack level,
  replaces the installed one (1.6 §3.13.2, 2.0.1 K01.FR.05);
- an `A` limit is compared with the highest phase current, or turned into W
  with the sampled (else nominal) voltage times `numberPhases` (default 3).

The station maximum is the limit of all connectors **combined**; it is checked
per connector, which is necessary but not sufficient on a station with several.
A profile outside the subset (no schedule, an unknown unit, a time-varying
schedule in a trace without timestamps) makes the sample **not evaluated**. A
sample within `--limit-grace-s` (default 1 s) after a lower limit took effect
is held to the limit before it, the time a station takes to apply it.

## Defaults and tolerances

| Flag                               | Default            | Why                                                                                     |
| ---------------------------------- | ------------------ | --------------------------------------------------------------------------------------- |
| `--energy-tolerance`               | 0.05               | Seeded power fluctuation and a non-linear ramp between two samples                      |
| `--limit-tolerance`                | 0.01               | Meter accuracy class; rounding of the reported value is added on top                    |
| `--electrical-tolerance`           | 0.02               | P vs V·I and the phase sum; rounding of each value is added on top                      |
| `--power-factor-min`               | 0.9                | Lower bound of P / (V·I) without a sampled `Power.Factor`                               |
| `--charge-efficiency-min`          | 0.8                | Share of the metered energy that may reach the battery (losses between meter and cells) |
| `--nominal-voltage-v`              | 230                | Phase voltage when none is sampled (then ±10 %, the supply voltage band)                |
| `--limit-grace-s`                  | 1                  | Time a station may take to apply a lower limit                                          |
| `--sample-interval-tolerance-s`    | max(1, 10 % of it) | Timer granularity                                                                       |
| `--battery-capacity-wh`            | none               | Without it SoC is only checked for range and direction                                  |
| `--max-power-w`, `--max-current-a` | none               | The connector / EVSE rating is not in the trace                                         |

The wire rounding is half the last digit a value was written with (`"15.9"` A
carries ±0.05 A), scaled with the unit (`kWh`, 2.0.1 `multiplier`).

## In the test suite

`apps/cli/src/traceCheck/__tests__/` runs the checker:

- over every golden wire fixture (`goldenInvariants.bun.test.ts`): the order,
  register, status and phase checks on all of them, the time-based checks where
  a strict fixture keeps its timestamps;
- over bundled scenario templates on a VirtualClock
  (`scenarioInvariants.bun.test.ts`): an AC 11 kW three-phase session, a DC
  150 kW session into a 60 kWh battery tapering from 20 % SoC, and a
  `TxProfile` that lowers the limit mid-session and is cleared again; the CSMS
  sets the sampled measurands and the interval on the wire.

Output that violates an invariant today is listed in a `KNOWN_VIOLATIONS`
table / a "known violations" block: the case is checked with that one invariant
left out, and a second assertion requires it to still fail, so the fix has to
remove the entry. The invariant itself is never loosened for a case.

## Limits

- 2.0.1 / 2.1 connector status is keyed by EVSE; an EVSE with several
  connectors is read as one.
- `energy.integral` assumes the power moves monotonically between two samples;
  a spike and a dip of equal size between them is not seen.
- The 1.6 errata transactionId `-1` (no id ever assigned) is not
  order-checked.
- `--from-daemon` (reading a running daemon's logs as `analyze` does) is not
  offered yet.
