---
title: trace to-scenario subcommand
type: entity
summary: "`ocpp-cp-sim trace to-scenario` — turns one connector's recorded session into a scenario file (plug, token, start, energy register per meter value, stop reason, unplug, the session-shaping configuration keys) that drives the real station engine through the same visible steps, and lists on stderr and in the scenario description everything a scenario cannot express; pure converter in packages/trace, CLI wrapper, end-to-end tested for 1.6 and 2.0.1."
sources:
  - packages/trace/src/toScenario/
  - apps/cli/src/traceToScenario/
  - apps/cli/src/__tests__/traceToScenario.bun.test.ts
  - "issue #1618"
related:
  - cli.md
  - trace-replay.md
  - trace-check.md
  - ../concepts/trace-format.md
  - ../concepts/scenario-format.md
updated: 2026-12-26
---

# `trace to-scenario` subcommand

```bash
ocpp-cp-sim trace to-scenario <trace.jsonl | -> [--cp-id <id>] [--connector <n>]
                              [--max-gap <seconds>] [--output <scenario.json>] [--json]
```

[`trace replay`](trace-replay.md) plays a recording on the wire and never
touches the station engine. `trace to-scenario` is the other way to reuse a
recording (#1618): it writes a [scenario file](../concepts/scenario-format.md)
(schema 1.17) that makes the **real station engine** go through the same
visible steps of one connector, so the engine, its status notifications and its
own message building take part. Load the file as any scenario
(`--scenario`, `run_scenario_file`, the console).

The scenario goes to `--output` (or stdout); the report goes to stderr (one JSON
object with `--json`) and is also the second half of the scenario's
`description` ("Not expressed:"), so it travels with the file.

Records without a `messageType` (frames a recorder could not parse as OCPP-J,
`meta.malformed`) are left out; the count is listed under "Not expressed". For
2.x, the engine reports meter values with a MeterValues message where the
recording carried them in TransactionEvent Updated; that difference is listed
too.

A CALLERROR in the recording (either direction; the record carries it in `error`) is listed with its codes: the scenario drives the station only, so the CSMS decides its answers.

| Exit | Meaning                                                                                                         |
| ---- | --------------------------------------------------------------------------------------------------------------- |
| 0    | The scenario was written                                                                                        |
| 2    | Bad flags, unreadable trace, several stations without `--cp-id`, unsupported OCPP version, no transaction in it |

## What it expresses

OCPP 1.6 and 2.0.1 (2.1 is refused). One station (`--cp-id`) and one connector
(`--connector`; default the first one with a transaction; a scenario is bound to
one connector, so the others are listed). Steps follow the recorded order, with
`delay` nodes of the recorded time between them (`--max-gap` caps one delay; run
the scenario with `--time-scale` to compress them).

| Recorded                                                                                          | Scenario node                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| StatusNotification `Preparing` (1.6) / `Occupied` (2.0.1) of the connector                        | `connectorPlug` `plugin`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Authorize followed by a start with the same token                                                 | none: the `transaction` start node authorizes by itself, which is what the recording shows                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Authorize that no start follows (token refused, a lone presentation)                              | `presentToken` with the recorded token                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| StartTransaction (`idTag`, `meterStart`) / TransactionEvent `Started` (`idToken`)                 | `meterValue` with `sendMessage: false` that puts the register at `meterStart` (2.0.1: the begin reading), then `transaction` `start` with `tagId`                                                                                                                                                                                                                                                                                                                                                                             |
| MeterValues / TransactionEvent `Updated` with an `Energy.Active.Import.Register` reading          | `meterValue` with `value` = the reading in Wh (kWh converted) and `sendMessage: true`: **the recorded energy curve**, sample by sample, at the recorded times                                                                                                                                                                                                                                                                                                                                                                 |
| StopTransaction (`meterStop`, `reason`) / TransactionEvent `Ended` (`stoppedReason`, end reading) | `meterValue` with `sendMessage: false` at the final register, then `transaction` `stop` with `stopReason`                                                                                                                                                                                                                                                                                                                                                                                                                     |
| StatusNotification `Available` after the stop (cable removed)                                     | `connectorPlug` `plugout`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Writable configuration keys in a 1.6 GetConfiguration answer that shape a session                 | `configSet`, first in the flow: `MeterValueSampleInterval`, `MeterValuesSampledData`, `ClockAlignedDataInterval`, `MeterValuesAligned/StopTxnSampled/StopTxnAlignedData`, `ConnectionTimeOut`, `HeartbeatInterval`, `AuthorizeRemoteTxRequests`, `LocalAuthorizeOffline`, `LocalPreAuthorize`, `AllowOfflineTxForUnknownId`, `StopTransactionOnEVSideDisconnect`, `StopTransactionOnInvalidId`, `UnlockConnectorOnEVSideDisconnect`, `TransactionMessageAttempts`, `TransactionMessageRetryInterval`, `MinimumStatusDuration` |

The vendor and model of the recorded BootNotification go into the report as
`--vendor` / `--model` flags to start the station with; a scenario cannot set
them.

## What it cannot express

The report lists these each time, with counts and names from the trace, and
nothing is dropped silently:

- boot identity beyond vendor and model (firmware version, serial number): a
  scenario has no node for the station identity;
- configuration keys that are read-only, or that do not shape a session
  (identity, URLs, credentials, security and simulator keys): not set, named;
- sampled values other than the energy register (power, current, voltage, SoC,
  temperature, ...): the engine's own model produces them; named with counts;
- StatusNotifications the engine sends by itself or no node can cause (`Charging`,
  `Finishing`, faults, reservations);
- messages that are not station steps: CSMS CALLs (they come from the CSMS) and
  the station's other CALLs (Heartbeat, DataTransfer, firmware and log status, ...),
  with counts;
- a start without a recorded Authorize (the engine decides whether it
  authorizes first), a session without a recorded plug-in, meter values without an
  energy reading;
- transactions on other connectors;
- message ids, wire timestamps and the replies the station gave to the CSMS: use
  [`trace replay`](trace-replay.md) when those matter.

Transactions are followed by their ids, not by guesswork: a reply is paired with
its CALL by the [same rule as the replay](trace-replay.md#pairing-calls-with-replies)
(a station that restarts its message id counter after a reboot, or uses one id,
does not mix up its transactions), and a 2.0.1 `Updated` / `Ended` without
`evse` (the usual case) belongs to the connector its `Started` named, through
`transactionInfo.transactionId`. What cannot be attributed is listed, never
dropped: a `Started` without `evse`, `Updated` / `Ended` of a transaction whose
connector is unknown, a 1.6 StopTransaction or MeterValues of a transaction that
did not start in the recording (or MeterValues outside any transaction).

A recording whose station behaved differently from the simulator's engine (a
real charger that sends MeterValues on its own rhythm, extra StatusNotifications)
is reproduced in its **visible steps**, not message for message. Compare the
result with the recording by running both with `--trace-output` and
[`trace check`](trace-check.md) or a diff.

## Tests

Unit tests of the converter (steps, gaps, `--max-gap`, config keys, the
not-expressed list, 1.6 and 2.0.1, errors) are in
[`packages/trace/src/toScenario/__tests__/`](../../packages/trace/src/toScenario/__tests__/).
[`traceToScenario.bun.test.ts`](../../apps/cli/src/__tests__/traceToScenario.bun.test.ts)
records a 1.6 and a 2.0.1 session of the simulator, converts them, checks the
scenario with the loader's own validation, runs it on a fresh station against a
fresh CSMS and compares what the CSMS saw (tokens, start, the register of every
meter value, stop reason) with the recording.
