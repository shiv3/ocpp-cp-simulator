---
title: Simulated and accelerated time
type: concept
summary: What follows a daemon's shared simulated clock (--time-scale, --time-origin, --time-mode stepped, clock.get / clock.set / clock.advance) and what stays on the wall clock, so a test bed can run hours of charging in minutes against a real CSMS; the audit of every direct clock use, and the limits.
sources:
  - apps/cli/src/timeScale.ts
  - apps/cli/src/server/rpc/clockRpcs.ts
  - packages/core/src/cp/infrastructure/time/steppedTime.ts
  - packages/core/src/cp/infrastructure/time/__tests__/steppedTime.bun.test.ts
  - scripts/bench/steppedAdvanceBench.ts
  - packages/core/src/cp/shared/clock.ts
  - packages/core/src/cp/infrastructure/transport/ws/reconnectScheduler.ts
  - packages/core/src/cp/infrastructure/transport/__tests__/simulatedTime.bun.test.ts
  - scripts/check-direct-time.ts
  - scripts/check-station-timers.ts
related:
  - ../entities/cli.md
  - control-plane.md
  - charger-engine.md
  - meter-realism.md
updated: 2026-12-28
---

# Simulated and accelerated time

A daemon started with `--time-scale <N>` and/or `--time-origin <ISO>` gives **one
clock to every charge point of the process**. Two stations that stamp the same
instant stamp the same time, whenever they were created. The clock runs N times
faster than the wall clock and starts at the given instant (the wall time of the
start when `--time-origin` is absent; `--time-origin` alone runs at scale 1).

```bash
ocpp-cp-sim --daemon --time-scale 240 --time-origin 2031-02-03T04:05:06Z
```

A daemon without either flag runs on the platform clock and changes nothing.

## Reading and moving the clock

| Call                             | Effect                                                                                                                                                                                                                                                              |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `clock.get`, `server.info.clock` | `{ kind, scale, now, wallNow, origin }`: `now` is the stations' time, `origin` the instant the clock started at. `kind: "real"` is the platform clock.                                                                                                              |
| `clock.set { scale }`            | A new pace for every station at once; time stays continuous. Timers already armed are re-armed against it, so a heartbeat already waiting follows the new pace.                                                                                                     |
| `clock.set { now }`              | Moves the clock to that instant (ISO 8601 or epoch ms). Timers due by then fire at once, in due order, and an interval fires once per tick it passed (at most 1000 per timer); this is how a long stretch is skipped. A jump back delays the timers by that amount. |

`clock.set` is refused (`invalid_params`) on a daemon on the platform clock: its
stations hold the platform clock itself. Start the daemon with `--time-scale 1`
(or any `--time-origin`) to have a clock that can move.

A jump forward with `clock.set` is not a stepped mode: the timers it fires run on
the next turns of the event loop, `clock.set` returns before their messages are
written, and whatever answers a CSMS gives still take wall time. For a program that
supplies the time itself, use the [stepped clock](#stepped-clock).

## Stepped clock

`--time-mode stepped [--time-origin <ISO>]` lets an external program supply the
time (#1622). Every charge point of the process shares one clock that **moves only
when told to**; with no `--time-origin` it starts at the wall time of the start.
`--time-scale` with it is a start-up error, and `clock.set` is refused
(`invalid_params`, it names `clock.advance`).

```bash
ocpp-cp-sim --daemon --time-mode stepped --time-origin 2031-02-03T04:00:00Z
```

| Call                              | Effect                                                                                                                                                                                                                                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `clock.advance { by }` / `{ to }` | Move the clock by `by` ms (0 or more) or to the instant `to`; a target before the clock's time is `invalid_params`. Optional `budgetMs` (1 to 600000, default 10000) bounds the wall time of the call; optional `quietMs` (0 to 600000) is the wall-clock window to wait for a frame still on its way. |
| `clock.settle`                    | `clock.advance { by: 0 }`: run what is due now and wait for quiet, without moving time. Use it after `connect`, a command or an edit.                                                                                                                                                                  |
| `clock.get`                       | Adds `nextDueAt` (the earliest armed timer, ISO 8601 or null) and `pendingTimers`.                                                                                                                                                                                                                     |

An advance returns `{ now, fired, sent, received, settled, nextDueAt, outstanding? }`:
the timers that fired, the frames the stations wrote and read, and whether the
call finished clean. Its algorithm: the due timers run in due order across all
stations (ties: station id, then the order they were armed); after **each distinct
due instant**, and at the target, the call waits until the stations are quiet, that
is every CALL a station sent has its answer (or timed out on the simulated clock),
no station is mid-handshake, no frame moved for one more turn of the event loop and
nothing is due at that instant. An answer that arms work due at or before the target
is run before time moves on, so the call loops until quiet. Two runs from one origin
against a CSMS that answers the same way write the same frames: message ids and jitter
come from a per-station seeded generator. A station
that is built again under its id (deleted and created, or reconfigured) draws other
ones, so it does not repeat its transaction ids. Concurrent calls are serialised.

A charging session with `meter.energyFromPower` arms no timer for each second it charges, so `fired` is small and
`nextDueAt` can be a minute away although the register moves
([When the register is computed](meter-realism.md#when-the-register-is-computed)). To step to the next event of a
fleet, use `nextDueAt`; to read a register at an instant, advance to it and read. The number of timers is what an
advance costs: an hour of charging with a sample a minute fires about 200 per connector, and one per second more for
each station a client follows. A client that needs no register changes says so with `events`
([Event push and rooms](control-plane.md#event-push-and-rooms)) and does not cost them.

What a call waits for, per online station: CALLs it sent and has no answer to (or
timeout of its own `MessageTimeout`), CALLs it **received** and has not decided how to answer (a
handler that awaits real I/O), and a WebSocket handshake in progress. A received CALL is settled at the
moment of the decision: one the station leaves unanswered on purpose (a 1.6 station whose boot was
`Rejected`, an inbound policy `ignore`, a response override or a behavior without an answer) does not
hold time, nor does an answer a response override delays, which goes out at its simulated instant. `quietMs` (default 0,
capped by the budget) adds a wall-clock window after everything looks quiet for a frame
still on its way, such as a CALL the CSMS starts.

The wait is bounded by `budgetMs` of wall time. When it runs out, `settled` is false,
`now` is the instant the call stopped at (the caller repeats the call, with the same
target if it likes: a second advance to the same `to` writes the same frames as one
uninterrupted advance), and `outstanding` lists what is still open: `cpId`, `direction`
(`outbound`, `inbound`, `connect`), `messageId`, `action` (`(connecting)` for a handshake),
`since` and `gaveUp`.

A CSMS that never answers must not stop time. An item that held **two calls in a row** to
their whole budget (`GIVE_UP_AFTER`; the in-process `giveUpAfter` option) is **given up**:
later calls no longer wait for it, nor for any other work of that station, until it is
answered, its `MessageTimeout` fires on the simulated clock, or the station disconnects.
Time moves on, the station's own timeout runs and it goes on (a dead CSMS costs two
budgets once, not one per call). A given-up item stays in `outstanding` with
`gaveUp: true`.

`ignoreUnanswered: [cpId, ...]` (on `clock.advance` and `clock.settle`) is the repeatable form: those
stations are not waited for at all, whatever they have outstanding, so no wall-clock budget decides
when time goes on (a line that goes silent on purpose: frames lost, socket open). They stay in
`outstanding` with `ignored: true`, and `settled` is true when only ignored (or given-up) ones remain.
Their `MessageTimeout` fires at its simulated instant, and two runs write the same frames. **`settled`** is true when the target is reached and nothing the call waits
for is outstanding; a given-up station does not make a call unsettled, so a driver that
wants to know checks `outstanding` for `gaveUp` items. A slow CSMS (answers within two
budgets) is therefore waited for, a dead one is not, and other stations of the process
keep working in both cases.

A station created after the clock moved starts at the current time, as does one
that reconnects: the clock is process-wide state, not part of a station. Persisted
state keeps the times it was written with (queued messages keep the time they were
made); the database's own `created_at` / `updated_at` columns are wall-clock
bookkeeping.

In process (no socket), `createSteppedTime({ start })` from
`@ocpp-cp-simulator/core/cp/infrastructure/time/steppedTime` gives the same:
build each station with `{ clock: time.clockFor(id), seed }`, call
`time.attach(station)`, then `time.advance({ by })` / `time.settle()`. Many stations
share one `SteppedTime`.

The web console shows the daemon's simulated time in its footer, marked as driven
externally; its live views update from the events the stations send, so they do
not need the station clock to tick.

Cost, measured with `scripts/bench/steppedAdvanceBench.ts` (one simulated hour per
advance, a CSMS that answers at once, real WebSockets on one machine):

| Stations | Idle (Heartbeat only) | Charging (a MeterValues per minute each) |
| -------- | --------------------- | ---------------------------------------- |
| 1        | 5 ms (12 frames)      | 34 ms (60 frames)                        |
| 50       | 37 ms (600 frames)    | 246 ms (3,000 frames)                    |
| 200      | 127 ms (2,400 frames) | 1,038 ms (12,000 frames)                 |

That is about 0.05 to 0.1 ms per frame once there are many stations.

## What follows the clock

Everything a station does by itself, and every time it writes:

- every timestamp on the wire: `BootNotification` answers it reads, `StatusNotification`,
  `MeterValues` and `TransactionEvent` times, `StartTransaction` / `StopTransaction`,
  security events, the sample history of a transaction, and the times of messages that were
  queued offline and replayed later (they keep the time they were made, not the replay's);
- Heartbeat, `MeterValueSampleInterval`, clock-aligned samples, the energy register
  (`meter.energyFromPower` integrates the reported power over simulated time:
  E = ∫P dt), the charging-profile schedule, reservation expiry, the ConnectionTimeOut,
  EVConnectionTimeOut, firmware and diagnostics windows, authorization-cache and
  idToken expiry, scenario `delay`, `forSeconds` and wait timeouts;
- the station's own **call timeout** and **retry** timers (CALL timeout, TransactionMessage retries, CALLERROR resends). A 30 s CALL timeout is therefore 30 simulated seconds: 125 ms of wall time at N = 240. A CSMS that needs a long time to answer (it asks a third party first) looks unresponsive at a high N; raise the station's own `MessageTimeout` or keep N lower;
- the time of a station's **log lines**: `logs.get`, the console line and `--log-file`, the
  `logs` table, `--trace-output`, and with them the time windows of `GetDiagnostics` and
  `GetLog`. The console and `--log-file` mark
  such a line ([log format](log-format.md#lines-on-a-simulated-clock)), because the
  daemon's own lines (`[server] …`) keep the wall
  clock, and so does `ocppcp_ocpp_call_duration_seconds`: it measures how long the CSMS
  really takes to answer;
- the WebSocket **reconnect back-off** and the reconnect delay of a simulated outage (a fault rule's `reconnectDelayMs`, `network_sim.disconnect.trigger`).

## The web console

On a simulated clock every event the daemon pushes over Socket.IO carries the
stations' time (`evt.timestamp`; absent on the platform clock), and the console
reckons with it: session time, the power chart and its axis, the age of a
Heartbeat and the countdown to the next, the elapsed time and wait countdown of a
running scenario step, and the live message log. Between events it asks `clock.get`
every 2 s and runs a scaled clock on from the answer; a stepped clock stands still
until it is advanced. The power is the station's own figure
([control plane](control-plane.md#reading-power-and-the-register)), not the slope
of two readings. Stored log lines carry the stations' time too; the run history
keeps the wall-clock times listed below.

## What stays on the wall clock, and why

| What                                                                                                                              | Why                                                                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WebSocket handshake timeout, `WebSocketPingInterval` pings, TLS handshakes and certificate validity                               | They talk to a real peer in real time; a peer's keep-alive does not accelerate. Certificate validity is a decision: the TLS stack and the trust-root expiry check read the wall clock, so a stepped clock far in the future does not make a valid certificate expire. |
| Network-simulation delays and jitter                                                                                              | They model the network, which is real.                                                                                                                                                                                                                                |
| Transport timeouts of SOAP (HTTP request timeout, DataTransfer response wait)                                                     | The HTTP exchange takes wall time.                                                                                                                                                                                                                                    |
| Control-plane deadlines (`wait_for`, `wait_quiet` timeouts, the `connect` timeout, rate limits), file watchers, graceful shutdown | They belong to the client driving the daemon, not to a station.                                                                                                                                                                                                       |
| The run history's `startedAt` / `endedAt` / `durationMs`, `wait_for` result `timestamp`                                           | Daemon bookkeeping in wall time.                                                                                                                                                                                                                                      |
| The k6 host (`packages/k6-host`)                                                                                                  | Its own wall-clock load generator.                                                                                                                                                                                                                                    |
| The CSMS                                                                                                                          | A CSMS answers `currentTime` with its own clock; only a CSMS built for simulated time answers with the stations' time. A station that syncs to it jumps there.                                                                                                        |

## Limits

- The clock is **process-wide** and not persisted with a charge point. Stations
  created in a browser tab (local mode) run on the platform clock.
- A station's wire time runs ahead of the wall clock; a CSMS that checks it
  against its own clock may flag it.
- The CSMS sees N times the traffic (Heartbeats, MeterValues, retries).
- `clock.set` re-paces timers armed on the shared clock. A timer armed on the
  platform clock (the wall-clock rows above) is untouched.
- A scenario that waits for a wall-clock thing (a CSMS answer, a reconnect with a
  station-time timeout) must size its timeout in simulated time.

## Audit of direct clock use

`bun run check:boundaries` runs two guards: `scripts/check-direct-time.ts`
(no `Date.now()`, `new Date()`, global timers or `Math.random()` in `domain/`,
`application/` and the transport handlers that arm station timers, apart from five listed
exemptions) and `scripts/check-station-timers.ts` (every station timer is armed through
the clock). The reconnect scheduler joined the first list when the back-off moved to the
station clock.

A stepped clock changes none of the rows above: they stay wall-clock, and an advance
waits for the real I/O they cause (a network-simulation delay holds the frame in wall
time, and the advance waits for it). The remaining direct wall-clock uses in the source
are, by area: the control plane and CLI (rate limits, `wait_for`, graceful shutdown, file
watchers, soap tunnel, error reporting), the transport (WebSocket handshake timer and
ping interval, upgrade-refusal diagnostic, connection probe, SOAP HTTP timeouts, network
simulation), persistence bookkeeping columns, the times of the
daemon's own log lines, the vehicle catalogue cache, id suffixes in scenario templates and the form-filler's default `date-time`
(UI helpers, no wire frame).

## Tests

`steppedTime.bun.test.ts` (a real WebSocket CSMS that answers after a delay): a 1.6 session across three
hours with the wire stamps and meter spacing as expected and the same frames on a second run, a 2.0.1
session across two hours, `settled: false` naming the unanswered call, several stations firing in due order,
a past target refused, concurrent advances serialised, `ignoreUnanswered` (timeout at the simulated instant, same frames twice), a dead CSMS that is given up while other stations go on and the timeout fires on the clock, a split advance writing the frames of an uninterrupted one, inbound CALLs counted as not quiet and given up like outbound ones, and detaching an older station not dropping a newer one's tracking. `clockAdvanceRpc.bun.test.ts` covers the RPCs.

`simulatedTime.bun.test.ts`: two stations created 700 ms apart at x240 stamp the same moment
within a few wall milliseconds of each other (one clock per station gave 168 s of drift), and
a x600 session's register equals the reported power integrated over simulated time.
`clock.test.ts` covers the origin, `retarget` and the jump. `reconnectScheduler.test.ts`
covers the back-off on a scaled clock.
