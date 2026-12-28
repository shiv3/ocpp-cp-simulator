---
title: Network simulation
type: concept
summary: In-process fault injection for WebSocket charge points — seeded latency/jitter, frame drop and duplication, manual and periodic disconnects, delayed reconnect — plus the SIM-scoped cellular service gate and byte-aware throttling (#930) — configured at runtime (UI, RPC, MCP) as a global layer with per-CP null-tombstone overrides.
sources:
  - packages/core/src/cp/infrastructure/transport/network-sim/ (rule engine; issue #242)
  - apps/cli/src/server/__tests__/networkSimMcp.bun.test.ts
  - packages/core/src/cp/infrastructure/transport/network-sim/simulatedLink.ts (the simulation as an ocpp-ts ClientAdapter; issue #1056)
  - packages/core/src/cp/domain/modem/cellularLink.ts (SIM-scoped link resolution; issue #930)
  - packages/core/src/test/goldenWire/cellularLink.bun.test.ts
related:
  - control-plane.md
  - ../entities/mcp-endpoint.md
  - ../entities/web-console.md
  - state-persistence.md
  - scenario-format.md
  - operational-timeline.md
  - power-loss.md
  - cellular-modem.md
updated: 2026-12-28
---

# Network simulation

Phase 1 of network condition simulation adds in-process fault injection for
WebSocket charge points: configurable latency (with jitter), forced
disconnects, and delayed reconnection. Configuration is **off by default** and
applies globally (all CPs) or per-charger with null-tombstone override
semantics. The same seed always produces the same fault sequence
(deterministic via a seeded PRNG).

**Configuration** — via the browser UI (`/settings` for global,
`/cp/:id` for per-charger), the daemon's [RPC methods](#rpc-methods), or the
[MCP tools](../entities/mcp-endpoint.md#network-simulation-tools). There are
**no `--network-sim-*` startup flags** in Phase 1 — configuration is applied at
runtime or persisted to the state database.

**Where it runs** — the rule engine is part of the charge-point domain, so it
works both in the daemon (Remote mode, Docker, desktop app) and in the
browser's Local mode (`LocalChargePointService` re-applies the layers live
from the settings store). The RPC / MCP methods and `--state-db` persistence
are daemon-only; Local mode keeps the layers in its own IndexedDB-backed
store. The single-CP CLI REPL / `--json` modes have no configuration surface
for it.

**Layering & null semantics** — global and per-CP layers merge with per-CP
overrides winning. Setting per-CP config to `null` deletes the override and
reverts to the global layer. A `null` global and `null` per-CP means the
feature is disabled.

**Determinism** — the rule engine is seeded; identical seed + rule order
produces identical fault timings across different instances. Useful for
reproducing issues or running A/B tests.

**WebSocket only** — OCPP 1.2/1.5/1.6 (SOAP) charge points are unaffected.
The simulation applies only to WebSocket transports
(`network_sim.disconnect.trigger` answers `soap_unsupported` for a SOAP CP).

## Rule schema and example

A layer config contains an optional seed (uint32) and a flat rules object.
Each rule must have a type:

```json
{
  "enabled": true,
  "seed": 12345,
  "rules": {
    "latency-rule": {
      "type": "latency",
      "direction": "both",
      "delayMs": 500,
      "jitterMs": 100,
      "match": { "actions": ["MeterValues", "StatusNotification"] }
    },
    "lossy-heartbeats": {
      "type": "drop",
      "direction": "upstream",
      "probability": 0.2,
      "match": { "actions": ["Heartbeat"] }
    },
    "double-delivery": {
      "type": "duplicate",
      "direction": "downstream",
      "probability": 0.05
    },
    "disconnect-rule": {
      "type": "manual-disconnect",
      "reconnectDelayMs": 2000
    },
    "periodic-rule": {
      "type": "periodic-disconnect",
      "intervalMs": 10000,
      "intervalJitterMs": 2000,
      "reconnectDelayMs": 1500
    }
  }
}
```

A rule accepts only its own fields; anything else is `invalid_params`
(`config.rules.<id>.<field>: unknown field`). A `latency` rule takes
`direction` (`upstream`, `downstream` or `both`), `delayMs`, `jitterMs` and
`match`: with `match.actions`, it delays only frames of those OCPP actions,
without it every frame (#497).

A `drop` rule loses a frame on the wire and a `duplicate` rule delivers it
twice, back to back (#239). Both take `probability` (a number from 0 to 1,
required; 0 never fires, 1 always fires), `direction` (as for latency) and
`match.actions`. A dropped upstream frame is reported to the sender as written,
so the station behaves as it would on a lossy link: no answer arrives and its
call timeout and retry paths run. Dropped and duplicated frames are logged as
`[RULE:<id>] DROP <direction> <action> (<messageId>)` and
`[RULE:<id>] DUPLICATE ...`. Notes:

- Without `match`, a rule applies to every frame, answers included. `match.actions`
  selects CALLs only: a CALLRESULT or CALLERROR carries no action, so it is
  never matched. To simulate a lost answer, drop without `match` in the
  direction the answer travels (for example `downstream` to lose the CSMS's
  replies) at a chosen probability.
- A dropped frame is not duplicated, and several matching duplicate rules each
  add one copy, at most 4 extra copies per frame.
- A frame lost this way is not retried by the transport. Whether the station
  or the CSMS notices (and how) is the behaviour under test.
- Drop and duplicate apply to the WebSocket transports only and, like every
  rule, only while the layer is `enabled`; nothing changes by default.

All bounds come from the spec: `delayMs`, `jitterMs`, `reconnectDelayMs` ∈
[0, 120000] ms; `intervalMs` ∈ [1, 2000000] ms; `intervalJitterMs` ∈
[0, 2000000] ms.

### Seeded determinism

The same seed always produces the same fault sequence within a rule set. Each
rule draws from its own stream (derived from the seed and the rule id) once
per frame it matches, so which frames are lost or duplicated depends only on
the seed and the order of matching frames, never on timing, and adding or
removing one rule does not change another rule's decisions:

```js
// Both instances with seed 42 will have identical latency timing
{ "enabled": true, "seed": 42, "rules": { ... } }
```

## RPC methods

| Method                           | Params                                                          | Result / purpose                                                                                                                                                                                                                                              |
| -------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `network_sim.global.get`         | `{}`                                                            | Return the global network-sim layer config, or `null` if disabled.                                                                                                                                                                                            |
| `network_sim.global.save`        | `{ "config": NetworkSimLayerConfig \| null }`                   | Validate and persist the global config. `null` disables the feature. Applies to all live WebSocket CPs.                                                                                                                                                       |
| `network_sim.cp.get`             | `{ "cpId": string }`                                            | Return `{ config: NetworkSimLayerConfig \| null, resolved: ResolvedNetworkSimConfig }` for the CP.                                                                                                                                                            |
| `network_sim.cp.save`            | `{ "cpId": string, "config": NetworkSimLayerConfig \| null }`   | Validate and persist per-CP config. `null` deletes the override (reverts to global layer).                                                                                                                                                                    |
| `cp.network_sim.save`            | `{ "labels": object, "config": NetworkSimLayerConfig \| null }` | `{ matched, succeeded, failed }`: `network_sim.cp.save` on every CP a label selector matches (#487). One-shot: later label holders are not affected. A SOAP CP is in `failed` (`soap_unsupported`). `succeeded` means stored, not applied to the live socket. |
| `network_sim.disconnect.trigger` | `{ "cpId": string, "ruleId": string }`                          | Manually trigger a network-sim rule (must be a manual-disconnect rule). Errors: `cp_not_found`, `soap_unsupported`, `sim_disabled`, `rule_not_manual`, `not_connected`.                                                                                       |

`cp.network_sim.save` and its MCP tool `cp_network_sim_save` apply a layer to a
group without one call per charge point; see
[Network simulation on a group](control-plane.md#charge-point-labels). It
writes per-CP layers only, so it never changes a SIM-scoped policy: a charge
point whose SIM is blocked stays offline whatever layer it is given.

These are daemon-level methods of the [control plane](control-plane.md#daemon-methods)
(no `cpId` envelope field; the CP is named in `params`).

## SIM-scoped service and throttling (#930)

The rules above target a charge point's socket. A **cellular outage is not a
forced disconnect with a delayed reconnect**: a suspended SIM must keep the
link down until service is restored, however the station tries to dial. This
layer is separate from the latency / disconnect rules and is driven by the
[modem and SIM model](cellular-modem.md).

**Which stations.** Only a station with a modem model whose `networkInterface`
is `cellular`. A station on `ethernet` / `wifi` keeps its session while its
unused SIM is suspended, removed or blocked, and caps do not apply to it (no
implicit failover or multi-interface routing). A station without a modem model
(the legacy default) is never touched.

**Resolution** (`resolveCellularLink`, pure): the link is available only with a
modem, a card, an `active` subscription and no `blocked` policy. The reasons
are independent and all reported: `modem_absent`, `sim_missing`,
`subscription_suspended`, `sim_network_blocked`. (`no_coverage`, proposed in
#930, is reserved: coverage is not simulated.)

**The gate.** When the link goes down the open socket is closed with the
`simulated` cause (not an error, not a station fault) and the station keeps
its power and its transactions; queued messages are salvaged as for any lost
link. While it is down, **no path opens a socket**: an operator `connect`, a
`reset`, the reconnect timer and a daemon restart (the gate is evaluated when
the charge point is built, before it connects) all end without a connection. A
`connect` is remembered and dials when service returns; an operator
`disconnect` forgets it. The down time **consumes none of the reconnect
attempt budget** (#609). On restore the station dials with a fresh budget
through the normal `connect()`. It is not rebooted and no BootNotification is
fabricated: OCPP 2.x resumes without one while its boot data is unchanged
(#702); OCPP 1.6 boots on every connect, as for any reconnect.

**Policies.** `network_sim.cellular.save` installs a persisted set, policy id →

```json
{
  "match": { "iccid": "8944501234567890123" },
  "service": "blocked",
  "upstreamBytesPerSecond": 2000,
  "downstreamBytesPerSecond": 8000,
  "enabled": true
}
```

`match` has exactly one of `simId` (the simulator's SIM identity), `iccid` or
`operator` (a label shared by a group of cards). `service` is `online`
(default) or `blocked`. Caps are optional integers (bytes per second,
1-1,000,000,000). Selection is dynamic and by the card currently in the slot:
a policy applies to stations that acquire a matching SIM later (insert,
replace) and to charge points created later, without a rule per `cpId`.
**Precedence:** there is none to get wrong, because policies only restrict:
`blocked` beats `online` (an `online` policy never reactivates a suspended
subscription or undoes a block), the lowest matching cap per direction wins,
and the result does not depend on policy order or selector. The global and
per-CP `network_sim` layers never touch the gate: a per-CP rule cannot bring a
suspended or blocked SIM back. Those layers are preserved as they were.

**Throttling.** A cap makes a frame occupy the link for `bytes / cap` seconds,
one frame at a time per direction, on top of any latency rule; deadlines are
FIFO so order is kept and a large frame delays everything behind it. It is
**byte-aware** (UTF-8 length of the OCPP-J frame) and deterministic (no
randomness; the clock is the only input). The queue is the pipeline's bounded
budget (512 frames / 2 MiB per direction): a frame over the budget is rejected
explicitly (downstream: logged `queue_overflow`; upstream: the sender's
`queue_overflow` settlement), and frames still queued when the link closes are
settled `socket_closed` with the close cause, never silently lost.

**What is and is not simulated.** An in-process, protocol-level approximation
of payload throughput on the WebSocket. Not simulated: TCP (windows, half-open
connections, retransmission), TLS and WebSocket framing overhead, radio
registration, signal quality, QoS, packet loss. OCPP-S / SOAP stations are not
gated or throttled (their transport is not a socket); their link is reported
with `enforced: false`. The policies and their persistence are daemon features;
browser Local mode honours the SIM state (a suspended SIM holds the link down)
but has no policy store. An external TCP proxy backend (Toxiproxy) was
considered in #930 and is not part of this change: the in-process engine works
in the browser and the daemon without extra infrastructure, and the policy
resolution is independent of how the caps are enforced, so a proxy backend can
be added later behind the same seam.

| Method                        | Params                           | Result / purpose                                                                                                                                                                                       |
| ----------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `network_sim.cellular.get`    | `{}`                             | `{ policies }` (empty object when none).                                                                                                                                                               |
| `network_sim.cellular.save`   | `{ "policies": object \| null }` | Validate, persist (`kv` key `networkSim:cellular`) and push to every charge point. Replaces the whole set; `null` clears it. Invalid: `invalid_params`, the previous set stays.                        |
| `network_sim.cellular.status` | `{}`                             | `{ policies, total, unavailable, throttled, cps: [{ cpId, link }] }`: the governed stations (those with a modem model) and each one's link: `available`, `reasons`, effective caps, matching policies. |

`modem.get`, the status wire and the MCP tools (`cellular_policy_get`,
`cellular_policy_set`) show the same `link`. The
[operational timeline](operational-timeline.md) records `cellular_link_lost`,
`cellular_link_restored` and `cellular_throughput_changed`, next to the
`disconnected` / `connected` entries they cause.

## Persistence

Configs are stored in the [state database](state-persistence.md) (if
`--state-db` is configured) under keys `networkSim:global` and
`networkSim:cp:<cpId>`; the cellular policy set is the single document
`networkSim:cellular`. Configs survive daemon restart and are automatically
applied before a restored CP reconnects. A corrupt stored value is logged and
treated as absent (graceful degradation).

## Faults on the operational timeline

A firing `manual-disconnect` or `periodic-disconnect` rule is recorded on the
charge point's [operational timeline](operational-timeline.md) as
`network_fault_injected` (`ruleId`, `ruleType`, `reconnectDelayMs`), before the
socket closes. It opens an incident: the `disconnected`, `reconnecting`,
`connected`, `boot_notification` and status entries that follow share its
`incidentId`, and `recovery_completed` reports how long the charge point took
to be connected, booted and back to its pre-fault connector statuses (#448).
The `[RULE:<id>] DISCONNECT forced` log line is unchanged. Latency rules are
not recorded.

## Protocol timer behaviors

- **Delayed BootNotification**: A CALL delayed by latency rules does not
  release the boot gate until the response is received. A boot acceptance gate
  blocks transitions until BootNotification receives CALLRESULT.
- **Periodic disconnects**: Periodic rules may fire before boot acceptance
  completes. This is **tolerated** — not a protocol violation, merely a fault
  condition that CSMS must handle.
- **Forced disconnects are not errors**: a disconnect a rule forces is logged
  as `[RULE:<id>] DISCONNECT forced; …` (`NETWORK_SIM`) and
  `WebSocket closed: … cause=simulated` (`WEBSOCKET`), and emits
  `disconnected`. It does not set the charge point's `error` field or emit an
  `error` event (#474).
- **A connect cuts the reconnect delay short**: an operator `connect` (or a
  reset) during `reconnectDelayMs` connects right away and cancels the
  delayed reconnect, so no second socket opens over the new one (#478).
- **Heartbeat idle tracking**: Heartbeat timeout tracking anchors to the
  moment the frame is **physically written** to the socket (after all latency
  delays). A 30-second heartbeat interval becomes (30s + applied latency), so
  do not set heartbeat intervals below 60s when injecting significant latency.

## Network loss is not power loss

A network fault keeps the station running: transactions go on, meter values
queue and replay. A station that loses _power_ vanishes without a clean stop and
recovers its transactions after the reboot; see
[Power loss and transaction recovery](power-loss.md) (#455) for that primitive
and what it sends in 1.6 and 2.x.

## Interaction with scenarios

A scenario's `connectionTrigger` node only _observes_ connection state — it
never causes a disconnect itself. Combine it with a `manual-disconnect` rule
and `network_sim.disconnect.trigger` to script "drop, wait, reconnect"
sequences (see [Scenario format → connectionTrigger](scenario-format.md#connectiontrigger-notes)).

Since schema 1.16 a scenario can fire such a rule itself with the
[`networkFault` node](scenario-format.md#station-verb-nodes-schema-116)
(`action: "trigger"`); the rules are still configured here.

## The simulation as an ocpp-ts link

`simulatedLink(inner, options)` (`network-sim/simulatedLink.ts`, #1056) wraps an
ocpp-ts `ClientAdapter` in the same `NetworkSimController`, so that an ocpp-ts
session can run over the simulation. The session owns the RPC correlation; the
link only delays, throttles, rewrites, drops or duplicates the texts between it
and the socket. `OCPPWebSocket` does not wrap its adapter with it: on 1.6 its
station session (below) shares the station's own controller instead, through
the same `completionOf` mapping.

What the link tells the session about each text it sends:

| What became of the text                                                                                                                                                                                                                                                                                                                      | Completion                                              | The session's verdict on a CALL                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------ |
| Written to the inner socket (one with `sendWithCompletion`: once it reports the write)                                                                                                                                                                                                                                                       | `done()`                                                | sent, waits for the reply                                    |
| Lost on the simulated wire (a frame fault drops it)                                                                                                                                                                                                                                                                                          | `done()`, as a real network gives no proof of loss      | sent, times out                                              |
| Held, then dropped before the inner socket: the connection closed, the session closed or terminated it, a disconnect rule dropped it or a later connection opened before its close was reported (`socket_closed`), the link was disposed (`disposed`), the queue was over its budget (`queue_overflow`), or its release found no open socket | `NotTransmittedError` (ocpp-ts#471, in `0.0.1-alpha.7`) | `transport`, not handed over: its sender keeps custody of it |
| Sent on a connection that is closed, replaced by a later one or disposed (from the `close` or `terminate` call on, before the inner socket reports its close), or over `maxBufferedBytes` of an inner socket without `sendWithCompletion`                                                                                                    | `NotTransmittedError`; `send` throws it                 | `transport`, not handed over                                 |
| Refused by the inner socket with a `NotTransmittedError`, at once or through its own completion: the inner socket proves it sent nothing                                                                                                                                                                                                     | that `NotTransmittedError`                              | `transport`, not handed over                                 |
| Refused by the inner socket otherwise, at once or through its own completion                                                                                                                                                                                                                                                                 | another error                                           | `outcome-unknown`                                            |

One controller serves every connection the adapter opens, so rules, their seeded
draws and the bandwidth caps outlive a reconnection, and a text held at a close
never reaches the next connection. A disconnect rule drops the connection and
calls `onSimulatedDisconnect(reconnectDelayMs, ruleId, ruleType)`: holding the
next connection back is the caller's, not the link's. What the link holds
settles before the rule drops the socket. An open that succeeds after
`dispose()` is closed at once and reported as a `network` failure.

ocpp-ts checks `maxBufferedBytes` only on a socket without
`sendWithCompletion`, which the wrapped socket always has, and does not hand
the limit to `ClientAdapter.open`. So the caller gives the link the value it
gives `connectWebSocket` (`options.maxBufferedBytes`, 4 MiB by default, the
SDK's default), and the link checks it before a text reaches an inner socket
that reports no completion.

### The station session (lots 5, 6 and 8)

`OCPPWebSocket` runs an ocpp-ts session on each open socket
(`ws/stationSession.ts`, #1054), on OCPP 1.6, 2.0.1 and 2.1. The session sits above the station's
controller: the controller releases each inbound frame to the session, and
what the session writes goes through the same controller (the opener's
`write` hook), so the rules, faults and caps apply to both. The station's own
frames still go to the controller directly, synchronously, with their
settlements.

The session correlates the actions in `SESSION_ACTIONS_V16`
(`v16/sessionCallsV16.ts`): every CALL the SDK's action catalog has a 1.6
station send, the security extension's included. Their CALLs still leave through
the station's serial queue, one at a time, but the session correlates the
reply and times the CALL out after 30 s of the station's clock. The reply is
logged, observed and offered to the interceptor before the session reads it
(`ws/sessionCalls.ts`).

The SDK admits the CSMS's CALLs (lot 8, #1055): each CALL of an action the
SDK's catalog has a CSMS send a station, with four elements, its payload valid
or not (`onInvalidCall`). It holds the CALL in flight, with no bound on how many
at once nor for how long, and one endpoint middleware hands it to the station,
which answers it through its own exchange, with its own bytes, as before (the
middleware returns `noReply`). A CALL whose id the SDK still holds goes to
the station as before (the SDK would drop it, or answer GenericError when its
payload differs), and the CALLs a connection held are settled when that
connection closes, not those of a later one (`ws/admittedCalls.ts`,
`ws/sessionInbound.ts`). A CALL the SDK admitted without the session having
stored its text breaks the session's invariant: the station logs an error and
the SDK answers that CALL with a CALLERROR, so no CSMS command goes unseen.
A CALL whose station dispatch throws gets one answer, from one side: the SDK's
InternalError while no exchange holds it yet, the exchange's InternalError
once one does (`CallExchange.fail`). An exchange still open after that is
abandoned, so a later answer from the station is not sent. Every other frame the session claims and hands to the
station a few microtasks later, for the station's own correlation: a frame the
codec refuses, a signed 2.x CALL, an action no CSMS sends a station (a
station action or an unknown one, which the SDK would answer NotImplemented or
NotSupported), and a CALL the CSMS sends only a Local Controller
(PublishFirmware).

On 2.0.1 and 2.1 the session correlates the actions in `SESSION_ACTIONS_V2`
(`v201/sessionCallsV201.ts`): every CALL the SDK's catalog has a 2.x station
send, TransactionEvent included. The station's call pipeline still sends
them one at a time (OCPP-J Part 4 §4.1.1); the session times each one out
after `MessageTimeout` of the station's clock, and a late answer still
reaches the station (lot 6). A TransactionEvent that timed out is a failed
transmission: the station's delivery resends it under a new message id,
waiting `MessageAttemptInterval × n` seconds before attempt `n + 1` (60 s,
then 120 s with the default interval), and discards it once
`MessageAttempts` transmissions, the first one included, have failed (E13,
#528, #529).

On 2.0.1 and 2.1 the station id follows the identity rule of OCPP 2.x: no `:`
and at most 48 characters. The opener asks the SDK's verdict
(`encodeStationIdentity`, ocpp-ts#485, in `0.0.1-alpha.8`) before any socket:
a station whose id breaks it opens no connection, logs an error that names
the rule, and does not retry, since every attempt would be refused alike. No
frame reaches the CSMS. The caller hears of it as of a failed attempt, one
clock turn later: a close `1006` "Invalid station identity" with cause
`internal` (`disconnected` on the charge point), so `connect()` fails at once
rather than at its timeout. 1.6 has no such rule.

The session writes asynchronously: a CALL it took reaches the controller a
few microtasks later. A Hard reset that waits for the answer of a
StopTransaction.req on the wire (#1692) waits for one being handed over as
well, then decides again once it reached the controller: one still held
there (a latency rule) goes out after the boot, as before.

## Documented limitations

Not implemented yet (tracked on #239): scoping rules to scenario steps or
"only after a given event", and matching answers by the action of the call they
reply to. These require future proxy-mode work:

- Cannot reproduce TCP-level half-open connection states.
- TLS-level handshake failures are out of scope.
- Browser Ping/Pong frames and their failures are not simulated.
