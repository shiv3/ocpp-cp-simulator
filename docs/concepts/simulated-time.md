---
title: Simulated and accelerated time
type: concept
summary: What follows a daemon's shared simulated clock (--time-scale, --time-origin, clock.get / clock.set) and what stays on the wall clock, so a test bed can run hours of charging in minutes against a real CSMS; the audit of every direct clock use, and the limits.
sources:
  - apps/cli/src/timeScale.ts
  - apps/cli/src/server/rpc/clockRpcs.ts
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
updated: 2026-12-26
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

A jump forward is not a stepped mode: the timers it fires run on the next turns
of the event loop, `clock.set` returns before their messages are written, and
whatever answers a CSMS gives still take wall time. A tick-driven mode that
returns when everything due has fired and been sent is a larger design (see the
issue linked from the changelog entry).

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
- the WebSocket **reconnect back-off** and the reconnect delay of a simulated outage (a fault rule's `reconnectDelayMs`, `network_sim.disconnect.trigger`).

## What stays on the wall clock, and why

| What                                                                                                                              | Why                                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WebSocket handshake timeout, `WebSocketPingInterval` pings, TLS handshakes and certificate validity                               | They talk to a real peer in real time; a peer's keep-alive does not accelerate.                                                                                |
| Network-simulation delays and jitter                                                                                              | They model the network, which is real.                                                                                                                         |
| Transport timeouts of SOAP (HTTP request timeout, DataTransfer response wait)                                                     | The HTTP exchange takes wall time.                                                                                                                             |
| Control-plane deadlines (`wait_for`, `wait_quiet` timeouts, the `connect` timeout, rate limits), file watchers, graceful shutdown | They belong to the client driving the daemon, not to a station.                                                                                                |
| Log line times, the run history's `startedAt` / `endedAt` / `durationMs`, `wait_for` result `timestamp`                           | Daemon bookkeeping in wall time.                                                                                                                               |
| The k6 host (`packages/k6-host`)                                                                                                  | Its own wall-clock load generator.                                                                                                                             |
| The CSMS                                                                                                                          | A CSMS answers `currentTime` with its own clock; only a CSMS built for simulated time answers with the stations' time. A station that syncs to it jumps there. |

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

## Tests

`simulatedTime.bun.test.ts`: two stations created 700 ms apart at x240 stamp the same moment
within a few wall milliseconds of each other (one clock per station gave 168 s of drift), and
a x600 session's register equals the reported power integrated over simulated time.
`clock.test.ts` covers the origin, `retarget` and the jump. `reconnectScheduler.test.ts`
covers the back-off on a scaled clock.
