---
title: Charger engine
type: concept
summary: The contract of the charger engine as shipped — one owner of charge point state, behaviors as TypeScript modules behind a narrow ctx port, one inbound gate, an injectable clock — with the behavior API, its stability, the delivery timings, the security line and the limits.
sources:
  - packages/core/src/cp/application/engine/ChargerEngine.ts
  - packages/core/src/cp/application/engine/behaviorContext.ts
  - packages/core/src/cp/application/engine/behaviorLifecycle.ts
  - packages/core/src/cp/application/engine/behaviorProjection.ts
  - packages/core/src/cp/application/engine/callRunner.ts
  - packages/core/src/cp/application/engine/scope.ts
  - packages/core/src/cp/application/engine/ChargerState.ts
  - packages/core/src/cp/application/behavior/BehaviorRegistry.ts
  - packages/core/src/cp/domain/engine/ChargerState.ts
  - packages/core/src/cp/domain/engine/behaviorRules.ts
  - packages/core/src/cp/domain/engine/ChargePointEngine.ts
  - packages/core/src/cp/infrastructure/transport/inbound/CallExchange.ts
  - packages/core/src/cp/infrastructure/transport/inbound/InboundCallGate.ts
  - packages/core/src/cp/shared/clock.ts
  - packages/core/src/cp/shared/rng.ts
  - packages/contracts/src/behavior.ts
  - packages/k6-host/src/charger.ts
  - apps/cli/src/behavior/BehaviorLibrary.ts
  - apps/cli/src/exportK6/buildBehaviors.ts
  - apps/web/src/console/pages/scenarios/edit/ScenarioEditorContent.tsx
  - "issues #566, #569, #575, #600, #618, #654"
related:
  - call-precedence.md
  - scenario-format.md
  - ../entities/default-behaviors.md
  - ../entities/cli.md
  - ../entities/daemon.md
  - ../analyses/scenario-or-behavior.md
  - ../analyses/charger-engine-migration.md
  - ../analyses/testing-strategy.md
updated: 2026-12-28
---

# Charger engine

The charger engine is the part of the simulator that owns what a charge point _is_ and _does_: its state,
its default reactions to the CSMS, and the narrow API through which scenarios, the console and user code
change either. This page is the contract as shipped. How it got here (stages, decisions, measurements, the
reviews) is in the [migration history](../analyses/charger-engine-migration.md); where this page and the code
disagree, the code wins and this page is the bug.

Read next: [what the station does by default](../entities/default-behaviors.md), [who answers a
CALL](call-precedence.md), [Scenario or behavior?](../analyses/scenario-or-behavior.md), and for the flags
the [CLI](../entities/cli.md#behavior-code---behavior-and-behavior-build) page.

## Stability

**`api: 1` is a preview.** The behavior contract (`@ocpp-cp-simulator/contracts/behavior`, `Behavior.api: 1`) is
usable and tested, but it is not final until the charger-engine work is on `main` and has been used outside
this repository. Until then a breaking change to it bumps `api` (a behavior with another `api` is refused at
load), and the change is called out in the PR description and commit message of that change. The word _experimental_ below marks the members most
likely to change; the type comments in the contract say the same.

| Member                                          | Status                                                                                                                                                     |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ctx.raw`                                       | **Experimental.** Bypasses validation and `beforeSend` on purpose; needs `raw-frames`                                                                      |
| `ctx.setConnectorStatus`                        | **Experimental.** Writes a status without the checks the physical verbs keep; needs `physical`. Prefer `plugIn`, `unplug`, `startCharging`, `stopCharging` |
| `onResume`                                      | **Experimental.** Runs when the boot is accepted; async positions are not restored; never runs on a station that does not boot or for a dormant behavior   |
| `useBehavior` and dormant behaviors             | **Experimental.** The meaning of "selects" (all or none, below) may change                                                                                 |
| Browser `loadBehaviorBundle` / `unloadBehavior` | **Experimental.** Programmatic only; no console UI, nothing is persisted by the page                                                                       |
| `ctx.defaultBehavior`, `mode: "extend"`         | Preview, expected to stay; every inbound action the station handles can be extended                                                                        |
| `beforeSend`, `on` hooks                        | Preview, expected to stay; the 2.x key table below may gain sugar, never lose a key                                                                        |
| Everything else in the contract                 | Preview                                                                                                                                                    |

## Rules

```
Driver (scenario, console, EV model) ─┐
Behavior module (TypeScript) ─────────┤
                                      ▼
                     ctx (BehaviorContext port): time, wait, random, send, state, physical verbs
                                      ▼
Charger engine: single event queue, sole writer of charger state, default behaviors
                                      ▼
InboundCallGate / CallExchange  ◄──►  OCPP adapters (1.6 JSON, 2.x, SOAP): translation only
```

1. **Behavior is code.** Behaviors are plain TypeScript modules, not a JSON DSL. Default behaviors are
   written against the same `ctx` API as user behaviors. Users override a part; they never reimplement a
   charger.
2. **Calculations stay as services.** `ChargingScheduleResolver`, `MeterValueBuilder`, charging curves,
   `CertificateStore`, `ConfigurationStore`, the authorization cache, OCPP codecs and network simulation are
   not rewritten.
3. **JSON scenarios stay.** They keep GUI editing, pause / step / resume, and fleet declaration. They drive
   the engine and may select behaviors. Existing files keep working unchanged.
4. **No behavior change unless configured.** With no behavior configured, the bytes on the wire and their
   order are the same as before. In particular 2.x `UpdateFirmware` stays ack-only by default (its train is the opt-in param `train`, #600). The one deliberate exception is 2.x `GetLog` (#601), which now sends `Uploading` and `Uploaded` after an accepted request, as 1.6 does; `default.logs` with `auto: false` brings the old wire back. This is
   judged by the [golden wire test](../analyses/testing-strategy.md#golden-wire-test), whose fixtures are
   recorded on the base commit, never on the branch.
5. **No code over the wire.** Socket.IO, MCP and OCPP accept JSON only (#569 forbids executable content).
   Code loads only from local files named on the command line, behind an explicit flag; see [Loading code and
   the trust line](#loading-code-and-the-trust-line).

### Where this is going

One engine. The scenario executor is meant to become a client of the same `ctx` (a node is a `ctx` verb:
see the mapping in [Scenario or behavior?](../analyses/scenario-or-behavior.md#node--ctx-parity)), so
that JSON and code converge instead of drifting; until then they share the gate, the registry and the
default behaviors, which is where they meet. The k6 export runs this engine too (#1126:
`packages/k6-host` bundles `ChargePoint` and the engine for k6; the separate k6 behavior host is gone), so a
behavior that loads on the simulator loads on k6. The single-writer rule,
the connector setters and the transaction `Proxy` are compatibility measures with a removal target, listed
under [Transitional](#transitional).

## Parts

### Clock and random

```ts
export interface SimClock {
  now(): number; // epoch ms
  setTimeout(fn: () => void, ms: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
  setInterval(fn: () => void, ms: number): TimerHandle;
  clearInterval(handle: TimerHandle): void;
}
```

`RealClock` wraps the platform and reads `Date` and the timer functions from the global object at call time,
so fake timers still steer it; `now()` reads through `new Date().getTime()`, so a test that stubs the global
`Date` constructor steers it too (debt: this is compatibility with existing tests, not design). `VirtualClock`
keeps one queue ordered by (time, charger id, sequence) and offers `advanceBy(ms)`, `advanceTo(t)` and
`runUntilIdle()`. Between two timers these `await` a full microtask drain (one macrotask hop: `setImmediate`,
else a `MessageChannel`, captured at load) so that async behaviors settle before time moves on. It refuses a
non-finite target and a storm of zero-delay timers, runs advances one after the other and clamps an interval to
1 ms. `RngStreams(seed)` derives a stream from `hash(seed, chargerId, streamName)` (cyrb128 into sfc32), so
adding a charger or a stream does not change another's numbers; `Rng.int(min, max)` throws unless `max > min`.
The unseeded variant (`Math.random`, `crypto.randomUUID`) is what a station without a seed uses, so the
default stays as before.

`ChargePoint` takes an optional `{ clock, seed }`; the clock is read-only after construction. All `domain/` and
`application/` code uses it, and so do the two JSON message handlers with the waiters and senders they own
(`CallWaiters`, `ExpertCalls`, `RawFrameSender`, the 1.6 collaborators under `transport/v16/`): their timestamps, the 30 s CALL timeout, the
`TransactionEvent` resend and timeout timers, the 2.x `GetCompositeSchedule` anchor and the generated-at
stamps of reports (`ChargePoint.nowDate()`), and their message and transaction ids (streams `message-id` and
`transaction-id`). Core's `CallWaiters` is a subclass of `packages/ocpp-rpc`'s, defaulting to `realClock`; the timer
logic it inherits lives in that package ([Reusable OCPP protocol stack](../analyses/ocpp-protocol-stack.md)).
`scripts/check-direct-time.ts` (in `check:boundaries`) lists direct `Date.now`, `new Date()`,
`setTimeout`, `setInterval` and `Math.random` in those places, `packages/ocpp-rpc/src/CallWaiters.ts` and
`RpcEndpoint.ts` included, against a shrinking exemption list. `scripts/check-station-timers.ts` does the same for
the timers armed on the injected clock: a station's own timers are named deadlines of `StationTimers`
([Station core](../analyses/station-core.md#m9-timers)), and the calls that remain are listed with their reason.

**What virtual time covers, exactly.** Everything above, and the engine and the behaviors. It does _not_ cover
the rest of `infrastructure/transport`: the WebSocket (reconnect back-off, ping and pong timers, the network
simulation's delays), the SOAP handler and the certificate-refresh machinery keep platform timers, as does the
real socket to a fake CSMS. A virtual-time run therefore has to be driven so that nothing waits on those (the
in-memory socket of `runBehavior()` has none), and `effectHash` normalizes the timestamps and ids of the wire:
it proves the order of effects, not the values, which the tests in
`packages/core/src/test/regression/virtualWire.bun.test.ts` check. A seeded run draws message ids and
transaction ids from the seed, so two runs of one seed agree. The platform timers of the transport are the next
determinism boundary.

### CallExchange and InboundCallGate

`CallExchange` is one inbound CALL. State: `open | answered | suppressed | abandoned`. The first answer is
sent; a later answer is not sent and throws. `respond()` and `respondError()` return a promise of
`ExchangeSettlement` that always resolves: `{ delivered: true }` or `{ delivered: false, reason }`; `reply()` and
`replyError()` observe nothing and give the transport no hook unless the answer carries an effect (a hook would
change how the network simulation logs a discard, which rule 4 forbids). A CALL is announced once
(`incomingCallCompleted`) even when its first write threw and the caller answers again with a CALLERROR.

`InboundCallGate` runs, once for every OCPP version: `incomingCallReceived`; `inboundPolicy`;
`responseOverride`; the static [capability profile](call-precedence.md#capability-profile) (#618); `BehaviorRegistry.resolve()`; then the default path (2.x validates its payload here).
Step 4 runs before validation, so a rule can own a malformed CALL. The full order and what wins is in
[Who answers an inbound CALL](call-precedence.md).

**Synchronous means the selection, not the handler.** The gate chooses who answers in the turn the CALL
arrived, and the default path answers in that turn: a 2.x CALLRESULT is never deferred by a microtask (#456).
A _user_ handler (`handle(req, ctx): CallOutcome | Promise<CallOutcome>`) may answer later, as an async
function does; the exchange stays open meanwhile and holds its rule busy. What must not be async is the
selection and the default behaviors, which answer synchronously.

SOAP: a `replace` rule on a SOAP station fails the run at arm time and never falls back silently; a
`beforeSend` behavior is refused at load; a SOAP station does get default behaviors, which do not go through
the gate. See [OCPP versions and transports](ocpp-versions-and-transports.md#soap-and-behaviors).

### Behavior API

Types only, in `packages/contracts/src/behavior.ts` (import `@ocpp-cp-simulator/contracts/behavior`; it is not
re-exported from the package index, whose names would collide). `api: 1` is a [preview](#stability).

```ts
export interface Behavior {
  api: 1;
  id: string;
  requires?: readonly BehaviorCapability[]; // "ocpp1.6" | "ocpp2.x" | "physical" | "raw-frames" (a closed set)
  onCall?: Record<string, CallBehavior>; // keyed by action, either version's spelling
  on?: BehaviorEvents; // connectorStatus, transactionStarted/Stopped, connected, disconnected, callResult, callReceived
  beforeSend?: Record<string, BeforeSend>; // station-initiated CALLs, keyed by wire action
  main?(ctx: BehaviorContext): Promise<void>;
  onResume?(ctx: BehaviorContext): Promise<void>; // experimental
}

export type CallBehavior = {
  mode: "replace" | "extend";
  match?: Record<string, unknown>; // deepPartialMatch; a value may be a `$match` matcher
  onBusy?: CallAnswer; // default: CALLERROR GenericError
  handle(
    req: unknown,
    ctx: BehaviorContext,
  ): CallOutcome | Promise<CallOutcome>;
};

export type CallOutcome =
  | { response: unknown; skipValidation?: boolean; after?: () => Promise<void> }
  | {
      error: { code: string; description: string };
      after?: () => Promise<void>;
    }
  | { noResponse: true; after?: () => Promise<void> };
```

- **`match`** is a deep partial match against the request payload: a key must be present with an equal value, extra
  keys are ignored, an array must be equal as a whole. A value may be a matcher, `{ "$match": { ... } }`, with the
  operators of a scenario [`switch` case](../concepts/scenario-format.md#switch-match-cases-schema-17): `{ "key": { "$match": { "exists": false } } }`
  selects a CALL that has no `key` (an unrestricted GetConfiguration), `{ "connectorId": 0 }` the CALLs for
  connector 0, `{ "connectorId": { "$match": { "gte": 1 } } }` every real connector. A matcher with an unknown
  operator or an argument of the wrong type refuses the behavior at load, naming the path. Matchers count in a code
  behavior's `match` and in the payload condition of a scenario `csmsCallTrigger` (also with `behavior: "replace"`).
- **`replace`:** the handler is the whole answer; the default does not run. **`extend`:** the handler may call
  `ctx.defaultBehavior(req)`, which returns the default response and registers its follow-up; calling it commits
  to that follow-up (a handler that then answers something else still gets the default's effect). The request is
  not schema-checked first, so a default that cannot read a malformed `req` fails and the CSMS gets
  `InternalError`. `extend` needs a default behavior or one of the station's own handlers
  (see [the list](../entities/default-behaviors.md#actions-with-no-default)): an entry that extends any other
  action is refused at load, naming the action. For the station's own handlers (GetConfiguration, SetChargingProfile,
  GetVariables, ...) a handler that does not call `ctx.defaultBehavior` leaves no side effect; one that does commits
  the handler's state changes at once and its follow-up with the answer.
- **`after`** runs once the response settled on the wire and is **skipped with a warning when the answer was not
  delivered** (a stale connection, a failed write, a queue overflow, a network close). A reboot or a state change
  in `after` therefore never happens for an answer the CSMS did not get. For `noResponse` there is nothing to
  settle and it runs at once, except on an abandoned CALL, where nothing runs. The default's follow-up (its own
  `after`) runs before the handler's.
- **Response checking.** A `response` is checked against the bundled JSON schema of the action's response (using
  the wire spelling of the CALL); a violation answers CALLERROR `InternalError` and logs a warning;
  `skipValidation: true` sends it as given. An action with no bundled schema is not checked.
- **A rule is busy from its CALL until the answer is decided** (a returned `CallOutcome`, `suppress`, or an
  abandon), not until `after` ends: `after` does not hold the rule. A second CALL that selects the rule while it
  is busy gets `onBusy` at once and never reaches a lower step.
- **`requires`** is a closed set and enforced at load: `ocpp1.6` on a 2.x station, `ocpp2.x` on 1.6, and any
  other string, are refused. (The former `virtual-time` was removed: no behavior needs to know the clock it
  runs on, and a station on real time must never refuse a behavior for it.) A behavior that uses a physical
  verb or `ctx.raw` without `physical` / `raw-frames` is **refused when its file loads**, by a syntactic scan
  for `ctx.<member>`, `ctx["member"]` and `const { member } = ctx` (`export-k6` loads the behavior on a throwaway station and gets the same verdict); a use the
  scan cannot see (an alias of `ctx`) fails at the call with the same message.

`BehaviorContext`, one line per member and the error each can throw:

| Member                                                           | What it does                                                                                                                                                                                                                                                                                                                                                          | Throws                                                                       |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `now()`                                                          | Epoch ms on the station's clock                                                                                                                                                                                                                                                                                                                                       | —                                                                            |
| `sleep(ms)`                                                      | Wait on the clock                                                                                                                                                                                                                                                                                                                                                     | `BehaviorStopped`                                                            |
| `until(promise, { ms })`                                         | The promise's value, or a timeout after `ms`                                                                                                                                                                                                                                                                                                                          | `BehaviorTimeout`, `BehaviorStopped`                                         |
| `random(stream)`                                                 | A seeded stream named `<behaviorId>/<stream>`; `int(min, max)` is inclusive at both ends                                                                                                                                                                                                                                                                              | —                                                                            |
| `stopping`                                                       | True once the behavior was unloaded or the station disposed, and (for a reload) once the old code is asked to stop                                                                                                                                                                                                                                                    | —                                                                            |
| `state`                                                          | `readonly` in the contract: change its keys, never assign it (core refuses). JSON only; held by the engine and persisted                                                                                                                                                                                                                                              | assigning throws `TypeError`                                                 |
| `send(action, payload, opts?)`                                   | A station-initiated CALL through the normal path; passes `beforeSend`. The answer is only returned, except for a BootNotification while the station is not registered (its answer counts as the station's own); `opts.applyResponse` runs any answer through the station's response handling ([Expert OCPP calls](expert-ocpp-calls.md#the-answer-and-applyresponse)) | `OcppCallNoAnswerError` (dropped, timed out), `BehaviorStopped`              |
| `raw(frame)` — experimental                                      | A frame as given, via `RawFrameSender`; needs `raw-frames`                                                                                                                                                                                                                                                                                                            | missing capability; `BehaviorStopped`                                        |
| `plugIn`, `unplug`, `authorize`, `startCharging`, `stopCharging` | Physical verbs, independent of the OCPP version; need `physical`. `plugIn` runs the EV and cable model's plug-in (#453: an idle `Available` connector reports `Preparing`, any other state only records the cable); `unplug` runs the EV-side disconnect (a running transaction stops or suspends per `StopTransactionOnEVSideDisconnect`)                            | missing capability; `BehaviorStopped`                                        |
| `setConnectorStatus` — experimental                              | Writes a status; needs `physical`                                                                                                                                                                                                                                                                                                                                     | missing capability; `BehaviorStopped`                                        |
| `accepted(action)`, `rejected(action)`                           | The valid canned response of this station's version (`{}` for 1.6 `UpdateFirmware`, `{ status: "Accepted" }` on 2.x); either spelling of the action                                                                                                                                                                                                                   | when the action has no such answer (`ctx.rejected("UpdateFirmware")` on 1.6) |
| `notify`                                                         | `firmwareStatus(status, { requestId? })`, `signedFirmwareStatus(status, requestId)`, `logStatus(status, { requestId? })`, `diagnosticsStatus(status)`                                                                                                                                                                                                                 | `BehaviorStopped`                                                            |
| `defaultBehavior(req)`                                           | In an `extend` handler: run the default (or the station's own handler), register its follow-up, return its response                                                                                                                                                                                                                                                   | outside `extend`; when the default answers an error                          |
| `connector(id)`, `charger`                                       | Read-only snapshots. `connector(id).power` is `{ acceptedW, offeredW, soc, limitedBy }` (`limitedBy`: `schedule`, `charger`, `vehicle`, `suspended` or `none`) from the connector's operating point (#327). `charger` is `{ id, ocppVersion, status, connectorIds }`: branch on `charger.ocppVersion` for version-specific code                                       | —                                                                            |
| `log(message)`                                                   | Write to the station log                                                                                                                                                                                                                                                                                                                                              | —                                                                            |

A context that outlives its scope (a closure the behavior kept after an unload, a grace time that ended, the
connection of a CALL's handler) does nothing: the members above that act throw `BehaviorStopped`, which the
engine swallows. `ctx.state` of an unloaded behavior is a loose object, not the engine's entry.

Behavior modules import types only. They must not use module-scope mutable state, `Date`, `Math.random` or
timers (one module instance serves every station); the ESLint config `@ocpp-cp-simulator/contracts/eslint-behavior`
reports these. The API must work on k6: no `AbortController`, `URL`, `structuredClone`, `queueMicrotask`,
`performance`, async generators or `for await`; `ocpp-cp-sim behavior build` checks this.

Waits (`sleep`, `until`) run on the station's clock. When the behavior is unloaded, the station is disposed, or
(for a user behavior's CALL handler and its `after`) the connection closes, a pending wait rejects with
`BehaviorStopped`.

### Params

**Issue #654.** A behavior declares its knobs as data and reads them from `ctx.params`:

```ts
const behavior: Behavior = {
  api: 1,
  id: "slow-firmware",
  params: {
    schema: {
      type: "object",
      properties: { stepMs: { type: "integer", minimum: 0 } },
    },
    defaults: { stepMs: 2000 },
  },
  onCall: {/* … ctx.sleep(ctx.params.stepMs as number) … */},
};
```

- **The schema is a closed subset of JSON Schema** (`packages/core/src/cp/application/behavior/paramsSchema.ts`):
  `type` (`object`, `string`, `number`, `integer`, `boolean`, `array`, `null`), `enum`, `const`, `minimum`,
  `maximum`, `minLength`, `maxLength`, `properties`, `required`, `additionalProperties` (a boolean), `items`,
  `minItems`, `maxItems`, and `title` / `description` (labels for the editor). Any other keyword (`pattern`,
  `$ref`, `oneOf`, …) makes the behavior fail to load, so nobody believes a constraint is enforced when it is not.
  An object refuses keys that are not in `properties` unless `additionalProperties` is `true` (a typo is an
  error, not a no-op). The root must have `type: "object"` and `defaults` must fit it.
- **Merge, then validate, at arm time.** `ctx.params` is the behavior's `defaults`, then the keys the station's
  selection set, then each running scenario's `useBehavior` params (oldest first), shallow (one level; a key
  replaces the whole value). The merged object is validated when the behavior is armed: loaded (`cp.create`,
  `cp.behaviors.set`, `--behavior-params`), selected by a run (`useBehavior`), or re-selected by a reload (a new
  version whose schema no longer fits the params in force is refused and the old one keeps running). A mismatch
  throws a message naming the behavior and the path (`Behavior default.firmware: invalid params: params.stepMs:
expected integer, got "2000" (strings are not converted)`). Nothing is coerced.
- **JSON only.** Params are checked to be plain JSON (no function, `undefined`, `NaN`, class instance, cycle;
  nesting up to 8; 16 KiB per behavior; the name `__proto__` is refused). They are values, never a module, a path or
  a URL, and nothing in the engine evaluates a string. The wire carries them as data like the ids.
- **Read-only, and fixed per context.** `ctx.params` is a deeply frozen copy made when the context is made: a
  CALL's handler and its `after` see the params the CALL arrived with; a `main` keeps the ones it started with
  (changing the params with `cp.behaviors.set` changes the behavior in place like a reload: `main` and the
  hook context restart and `ctx.state` stays, while the layers of running scenarios and the CALLs the behavior
  has open are kept, so a run's layer still ends with its run and no CALL is answered `InternalError`). A behavior without `params` gets `{}` and refuses params set for it.
- **Built-ins are selected the same way.** A `default.*` behavior always answers; selecting it (`useBehavior`,
  `behaviorParams`) only sets its params. [Which ones have knobs](../entities/default-behaviors.md#params).
- **Disable.** `useBehavior` `mode: "disable"` is a scenario rule per action that answers `ctx.accepted(action)`
  and does nothing after ([order](call-precedence.md#params-and-disable-in-the-order)).
- **Resolved params projection (#654, for #925 / #927).** `engine.behaviorParamsProjection()` returns a read-only,
  plain-JSON `BehaviorParamsProjection` (`packages/contracts/src/behavior.ts`; builder
  `application/engine/behaviorProjection.ts`) so a diagnostic exporter never reads engine internals. Per behavior
  (sorted by id): `kind`, `version` (always `null`: behaviors carry no version yet), `state` with the three
  levels kept apart (`selected`: the station configured it; `armed`: a running scenario holds it through
  `useBehavior`; `active`: it answers CALLs now, so a disabled or still-dormant one is not), `heldBy` (scenario,
  connector, node, `use` / `disable`, param names), `params` (`defaults`, `selection`, `effective`, and
  `overrides` that say which key left its default and whether the selection or a scenario decided) and
  `history` counters (`armed`, `released`, `rearmed`). A run that ended or was cancelled shows as `released` with
  `heldBy` empty and the overrides gone; a restart (same node armed again while held) counts as `rearmed`. Ended
  and cancelled runs are not told apart. `serializeBehaviorParams` writes it with sorted keys and redacts values of
  params named like a secret (password, token, secret, api key, ...) for the `scenario-run.json` snapshot. It is
  not exposed through `GetConfiguration` / `GetVariables`: #927 stays at selected scenario, run id, state and
  step / connector.
- **k6.** The k6 export runs this engine, so `useBehavior` params and modes work there as on the simulator.

### BehaviorRegistry

One per charge point (`application/behavior/`). It holds rules from two providers — code behaviors
(`{ kind: "code", behaviorId }`) and scenario rules (`{ kind: "scenario", scenarioId, connectorId, nodeId }`)
— and selects among them as [call precedence](call-precedence.md) says: scenario before code, then the exact
connector, then the newest scenario / the first-loaded code rule. A rule holds at most one open exchange. Scenario
rules end with their run (released by owner); code rules last while the behavior is loaded. The rule types
(`RuleOwner`, `BehaviorRule`, `BehaviorResolution`, …) are in `domain/engine/behaviorRules.ts`, and `ChargePoint`
and the inbound gate see the registry through the domain interface `ChargePointBehaviorRegistry` (#575).

### Scenario schema 1.5

Additive; the format page ([Scenario format](scenario-format.md#csmscalltrigger-replace-callresponse-from-and-usebehavior-schema-15))
is the reference for fields.

- `csmsCallTrigger.behavior`: `"observe"` (default, as before) or `"replace"`, plus `onBusy`.
- `callResponse` node: `kind: "result" | "error" | "none"`, `payload`, `errorCode`, `errorDescription`,
  `skipValidation`. It waits for settlement.
- `{ "$from": "call.payload.requestId" }` as a whole payload value in `ocppCall` and `callResponse`, resolved
  against the exchange of that branch. A missing path fails the run.
- `useBehavior` node: selects a behavior already loaded on the station, by id. Data only. Schema 1.6 adds
  `params` and `mode: "disable"` ([Params](#params)).

The runtime contract (a disconnect before answering, a run that ends unanswered, an answer after a reconnect, a
send that failed, the time before answering, a `callResponse` without an exchange) is the table in the
[format page](scenario-format.md#csmscalltrigger-replace-callresponse-from-and-usebehavior-schema-15); there is
one test per row (`scenario15.bun.test.ts`).

**The scenario editor authors all of it.** The browser Scenario Editor
([`ScenarioEditorContent.tsx`](../../apps/web/src/console/pages/scenarios/edit/ScenarioEditorContent.tsx), forms in `components/scenario/forms/`) has node forms for a
`csmsCallTrigger` with `behavior: "replace"` and `onBusy`, a `callResponse` node (kind, payload, error code,
`skipValidation`) and a `useBehavior` node, and exports them with `schemaVersion: "1.5"`. What it does not
give: `$from` has no dedicated control (type `{"$from": "call.payload.requestId"}` in the payload JSON box),
`useBehavior`'s id is free text (the console does not offer a list of the station's behaviors), and the console
has no selector that sets which behaviors a charge point runs (the RPC `cp.behaviors.set` does). So goal 3 of
#566 — override from a scenario, in the common way — is met for hand-written files and for the editor.

**Dormant behaviors: all or none.** `cp.loadBehavior(behavior, { dormant: true })` loads a behavior that
serves nothing. A run that reaches `useBehavior` _holds_ it: while at least one run holds it, the behavior is
complete — its `onCall` rules (registered under the run as owner), its `main` (started when the first holder
arrives), its `on` hooks and its `beforeSend` — and when the last holder lets go (the run ends or stops) all of
it stops: rules are released, `main` is cancelled, hooks and `beforeSend` are not delivered. Selecting it again
from the same node (a `useBehavior` in a loop) replaces its rules and does not start a second `main`. A behavior
that is not dormant already serves, and the node only checks that it exists. `onResume` never runs for a dormant
behavior. A reload of a held dormant behavior keeps the old rules until the run ends.

### The engine

`ChargerEngine` is one per charge point (`application/engine/`). It owns `ChargerState`, a JSON-serializable
record of the connectors (availability, scheduled availability, error info, the transaction, and the facts of [the station core](../analyses/station-core.md): what the status is computed from), the last
firmware, signed firmware, log and diagnostics status reported, and `behaviors`, the `ctx.state` of every
loaded behavior. Reservations stay in `ReservationManager` (a map of dated records with an expiry timer each; it is
used on its own by scenarios and tests), so `engine.snapshot()` is not the whole station. Every mutation goes
through `engine.dispatch(event)`; handlers and `ChargePoint` translate to events and do not write state. The
rule is enforced by `scripts/check-single-writer.ts` (in `check:boundaries`); it is syntactic, and its limits
(an alias passed through a function or property, `eval`, a connector reached through a parameter or `this`, the
import closure outside the scanned directories) are accepted: the golden wire test is what catches the rest.

`ChargePoint` remains the facade with its public API; `Connector` fields are read views of the engine state.
`ChargePoint` holds its engine as the domain interface `ChargePointEngine` (`domain/engine/`, where `ChargerState`,
`EngineEvent` and `PersistedEngineState` are also defined) and builds it through `deps.createEngine`, which the
composition root binds to `ChargerEngine` (#575). The
transition table `ALLOWED_CONNECTOR_STATUS_TRANSITIONS` (`domain/connector/ConnectorTransitions.ts`) is
the 53 transitions of the OCPP 1.6 section 4.9 table (cell codes A2…I8 in the source, checked cell by cell in
`ConnectorTransitions.test.ts`; B6 comes from errata v3.0, I1–I8 mean a resolved fault returns to the pre-fault
status, Preparing → Unavailable is not in it). By default it is enforced only as a warning on writes the CSMS is told of, so that scenarios can force transitions; a 1.6J charge point whose capability profile sets `statusTransitions: "enforce"` applies the write but keeps its StatusNotification off the wire unless the write carries `allowInvalidTransition` (`performConnectorWrite`, #618; see [Status transitions](call-precedence.md#status-transitions-statustransitions)). `StateManager` only
records `StateHistory`.

**Delivery timings.** One table, because the four timings below are each justified by rule 4 and are easy to
get wrong in combination.

| Class                                                                                         | Reduced                                                                                      | Listeners and acting on it                                                                                                                                   | Behavior hooks (`on`)                                                    | Nests?                                                           |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| Ordinary event (`notified`, `behavior.*`, `connection.closed`, `disposed`)                    | At once if the queue is idle (before `dispatch` returns), else right after the current event | In the same turn as the reduction (a notification still goes out in the turn that asked for it)                                                              | A microtask after the turn, FIFO                                         | No: one dispatched meanwhile runs right after the current event  |
| `connector.*` write (`status`, `availability`, `transaction.*`, `session.wire`, `restore`, …) | At once, even from inside the listeners of an earlier write                                  | At once, in the writer's turn; the order of StatusNotifications on the wire follows the nesting of today's `statusChange` listeners; errors reach the caller | A microtask after the turn                                               | **Yes.** Read-after-write holds; a deferred write would break it |
| Event hook delivery                                                                           | —                                                                                            | Hooks of several behaviors run in load order; an async hook is not awaited; a throw is a warning                                                             | An event a hook raises joins the queue: the hook's own writes never nest | No: the traffic of the event, then the traffic of the hook       |
| `ctx.send` made inside a `beforeSend`                                                         | —                                                                                            | Waits one microtask, so it is queued after the CALL being intercepted                                                                                        | —                                                                        | —                                                                |
| Default behavior answer                                                                       | —                                                                                            | Synchronous (#456); its follow-up starts in the turn the answer settled, up to its first wait                                                                | —                                                                        | —                                                                |
| Persistence of `ctx.state`                                                                    | —                                                                                            | After every processed event and whenever a behavior yields; the service writes only changes                                                                  | —                                                                        | —                                                                |

**A step** is one write of several changes (`{ kind: "step", changes }`): what happened at the connector and the
status it leads to. The record takes them together, then the listeners of each change run in order.

**A status write sets facts**; the status itself is computed from them (`shownStatusOf`). Its listeners, the
connector's `statusChange` and `ChargePointEvents.connectorStatusChange`, always hear it. `report` says whether
the CSMS is told as well: `true` also runs the connection-timeout timer and the StatusNotification
(`ChargePoint.updateConnectorStatus`), `false` is for a status put back while the link is down.

**Default behaviors** are `Behavior` objects registered with `engine.registerDefault`, keyed by wire action,
reached through `engine.runDefault(action, payload)`, which returns `{ response, effect }`; the effect starts the
behavior's `after` once the response settled, through `ResponseEffectQueue`. What each does, per version, is in
[Default behaviors](../entities/default-behaviors.md). A follow-up binds to the connection when it _starts_,
not when the CALL arrives, and only the firmware trains are tied to the station (the upload behaviors and the rest
are not): a reboot or a power loss ends them. A lost connection ends one only with `onConnectionLoss: stop`; by
default the update goes on (a deliberate change of the former rule, because no specification ends an update with the
connection, see [Firmware update and a lost connection](../entities/default-behaviors.md#firmware-update-and-a-lost-connection)). When the response queue
drops the effect (a close the station made, a stale generation, a dispose), the follow-up's scope ends with it.

**Lifecycle of a code behavior.**

```
              load (loadBehavior)                                    unload / dispose
 file ──────────────► serving ─────────────────────────────────────────────────────────► gone
                      │ rules registered, main started, hooks and beforeSend live,       (rules released, open CALLs answered
                      │ onResume once the boot is accepted                                InternalError, waits cut off)
                      │
                      │ reload: new rules replace the old ones in the same rank;
                      │ a CALL in flight finishes on the old code; ctx.stopping turns true for
                      │ main / hooks, which are cut off after RELOAD_GRACE_MS (5 s, the station's clock);
                      ▼ the new main starts when the old one returned or the grace time ended
 load { dormant } ──► dormant ── held by a run (useBehavior) ──► serving (until the last holder lets go) ──► dormant
```

**Resume.** State is restored (statuses set without sending anything, `ctx.state` filled in place, state of a
behavior not loaded yet kept as an orphan and adopted when it loads), and `onResume` runs when the boot is
accepted (`engine.resumeAfterBoot()`), after the restored sessions are settled. Async positions are not
restored.

**Persistence.** One JSON row per charge point in the `engine_state` table (`PersistedEngineState`: statuses and
`behaviors[id]`), and the connector rows. `ctx.state` entries are checked per behavior: a key set to
`undefined` is an absent key; an entry that is not JSON (a `Date`, a `Map`, a function, `NaN`) keeps its last
storable value with a warning in the daemon, and **throws in the test harness** (`runBehavior()`), so the slip
fails a test instead of being lost. The row survives `cp.update`.

### Event hooks (`Behavior.on`)

| Hook                         | Payload                                                                 | Raised when                                                                                                                                                                                                                                                                                                          |
| ---------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connectorStatus`            | `{ connectorId, from, to }`                                             | A connector's status record changes (every writer; a write that keeps the value raises nothing, a restore raises nothing)                                                                                                                                                                                            |
| `transactionStarted`         | `{ connectorId, transactionId, idTag }`                                 | The connector gets a transaction record; on 1.6 `transactionId` is `0` until the CSMS answers, on 2.x the station's UUID                                                                                                                                                                                             |
| `transactionStopped`         | `{ connectorId, transactionId, idTag, reason? }`                        | The record gets its stop time (or is removed while running), once per transaction; `reason` is the one on the wire                                                                                                                                                                                                   |
| `connected` / `disconnected` | `{ at }` / `{ at, code?, reason? }`                                     | The socket really opened / closed. SOAP: when the callback is up                                                                                                                                                                                                                                                     |
| `callResult`                 | `{ action, messageId, outcome: "result" \| "error", payload, request }` | The CSMS answered a station-initiated CALL, any of them; `request` is the payload of the CALL it answers as sent (after `beforeSend`), so an answer is paired with its CALL (the `connectorId` of a StartTransaction) by what was asked, not by order. An error carries `{ errorCode, errorDescription }` as payload |
| `callReceived`               | `{ action, messageId, payload }`                                        | The CSMS sent a CALL, before the gate looks at it. Observation only                                                                                                                                                                                                                                                  |

Payloads of `callResult` (and its `request`) / `callReceived` are copies. A hook that throws or rejects is a warning and the charger
carries on. Delivery is in the table above.

### Work a behavior does not await

A handler, a hook or `main` owns the work it awaits. Anything it starts and does not await
(`void (async () => { await ctx.sleep(5000); ... })()`) **ends with the handler**: when the handler's scope ends (its
answer settled, the behavior was unloaded, the connection closed), the waits of that work are dropped, not rejected, so
nothing is thrown into the void and the rest of the station and of the daemon is untouched. The station's log says so
(`N wait(s) it left running when its handler ended were cancelled`). A wait that is cut off while one of the behavior's
handlers, hooks or `main` is still running rejects with `BehaviorStopped`, which unwinds the awaiting code as before.

For a follow-up message after an answer use `after` of the outcome, or send it from `on.callReceived` /
`main`, which live as long as the behavior does; do not start it from the handler without awaiting it.

An error the behavior's own un-awaited code throws (no wait involved) is an unhandled rejection in the runtime. The CLI
and daemon contain one that comes from a behavior file (its stack names the loaded bundle): it is logged on the stations
that run behaviors and the process goes on. Anything else still fails the process, as the runtime does, or through the
error reporter when one is installed. Catch the error in the behavior to report it precisely.

### Send interception (`Behavior.beforeSend`)

- One choke point per transport (`sendRequest` on 1.6, `send` on 2.x): automatic messages, `ctx.send`, `ocppCall`
  nodes and control-plane expert calls all pass it. `ctx.raw` is outside. A CALL the boot gate suppresses never
  reaches it. A SOAP station refuses a behavior with `beforeSend` at load.
- Signature `(payload, ctx) => payload | { drop: true } | undefined`, synchronous. `payload` is a copy; nothing
  returned leaves the CALL as it was. A promise, a throw or a non-object is a warning and the CALL goes on
  unchanged. Behaviors chain in load order.
- **Keys are wire actions.** The payload handed over is always the one of the station's own version. On a 2.x
  station there are exactly two sugar keys:

  | Key you write (2.x)           | Fires for                                                                                                                                       |
  | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
  | `TransactionEvent`            | Every `TransactionEvent` (`Started`, `Updated`, `Ended`)                                                                                        |
  | `StartTransaction` (1.6 name) | A `TransactionEvent` with `eventType: "Started"`                                                                                                |
  | `StopTransaction` (1.6 name)  | A `TransactionEvent` with `eventType: "Ended"`                                                                                                  |
  | `MeterValues`                 | A `MeterValues` CALL only. **Inside a 2.x transaction the meter values ride a `TransactionEvent` (`Updated`), so use `TransactionEvent` there** |

  Every other 1.6 name that differs from 2.x is not translated.

- **Every transmission is intercepted once, starting from the payload as the station built it.** A resend after a
  CALLERROR and a replay from the offline queue are new transmissions. The queue and the request history keep the
  payload _as built_ on both versions, so a rewrite is applied once to what goes on the wire, a behavior never
  rewrites its own output, and **the answer is matched with the CALL as built**: rewriting an `Authorize` token or
  a `StartTransaction` `idTag` does not cut the CALL from its answer. A CALL handed over while the socket is down is
  not transmitted, so `beforeSend` does not see it until it is replayed.
- **The transaction id is the one the CSMS assigned.** A 1.6 `StopTransaction` or `MeterValues` of a transaction whose
  `StartTransaction` is still unanswered when the message is built (queued behind it, §4.1.1) reaches `beforeSend`
  only when its turn comes, after the conf: `payload.transactionId` is then the id of that conf, the one on the wire,
  instead of the placeholder `0`. Such a message is intercepted later than its neighbours, in queue order. 2.x
  `transactionId` is the station's own string and was never a placeholder.
- **Dropped CALL.** Nothing is queued, nothing is written, whoever waits is told (`OcppCallNoAnswerError("dropped")`).
  A dropped replayed `TransactionEvent` or `NotifyEvent` is spent: its row leaves the offline queue and does not
  block the ones behind it. A dropped Heartbeat still re-arms the idle timer. A dropped `StartTransaction` leaves
  the transaction without a CSMS id, as an unanswered one would.
- **Do not drop a CALL the station itself waits for.** A local start whose `Authorize` was dropped waits until the
  authorization time-out (10 s or more of station time), as for a CSMS that is silent. For a station that does not ask
  before a local start, set `AuthorizeBeforeLocalStart=false` ([Local authorization](local-authorization.md)) instead.

### Assignment, reload and the library

- `--behavior <file>` (repeatable) fills a `BehaviorLibrary` (`apps/cli/src/behavior/`): behavior id to behavior,
  in load order. **What every engine refuses is refused when the file loads** and the file is left out as a
  whole: another `api`, an id that is empty, starts with `default.` or names a member of every object
  (`constructor`, `toString`, `__proto__`), an unknown `requires`, a capability used without being listed, `mode:
"extend"` on an action without a default. A charge point's `behaviors: string[]` selects from the library by
  id: absent runs every loaded behavior, `[]` none. Unknown ids are `invalid_params` naming the loaded ids.
- The four spellings of "select" are one thing:

  | Where                         | Spelling                                                                                             | Scope                       |
  | ----------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------- |
  | Command line                  | `--use-behavior <id>` (repeatable), `--behavior-params <id>=<json>` for params                       | The charge points it starts |
  | RPC / MCP at creation, update | `behaviors: string[]` and `behaviorParams` on `cp.create`, `cp.create_many`, `cp.update`, blueprints | One charge point, persisted |
  | RPC / MCP at run time         | `cp.behaviors.set { cpId, behaviors, behaviorParams }` (`null` = all)                                | One charge point, in place  |
  | Scenario                      | `useBehavior` node, with `params` or `mode`                                                          | A run                       |

- It persists with the charge point (`charge_points.behaviors`; `NULL` = all). A selection is checked before it
  is written; a refused `cp.update` leaves the old station connected and as it was. On restore an id no longer
  loaded, or one the station cannot run, is left out with a warning; any other failure skips that station with a
  warning and keeps its row; an unreadable stored value selects none.
- `behavior.list` returns the library (id, file, and its params schema and defaults when it declares params),
  whether `--watch-behaviors` is on, and `defaults`: the built-in behaviors with the actions each answers and
  their params.
- **Params travel with the selection.** `behaviorParams` is a map of behavior id to a JSON object, accepted
  wherever `behaviors` is, stored with the charge point (`charge_points.behavior_params`, schema v29; `NULL` =
  none) and restored with it. A key is a `default.*` id or one of the selected behaviors; a key that is neither,
  or a value that does not fit the schema, is `invalid_params` before anything is written. `cp.update` keeps the
  params when they are omitted and replaces them when given; `cp.behaviors.set` replaces the whole selection, so
  omitting them there means "no params". On restore, a stored entry the behavior no longer accepts (a reloaded file
  changed its schema) is left out of memory with a warning and the station comes back with that behavior on its
  defaults. No path, URL or source text is accepted anywhere in this: the tests in
  `apps/cli/src/server/__tests__/behaviorParams.bun.test.ts` ("no code over the wire") hold it.
- **Reload** (`behavior.reload`, `--watch-behaviors`) re-reads the files given at start. It is opt-in
  (`--allow-behavior-reload`, or implied by `--watch-behaviors`). A station takes a whole file or none of it; an
  unchanged bundle is skipped by hash; a file that fails keeps its old version. Reloads run one at a time, each
  from a fresh temporary directory.
- Changing the selection at run time unloads the behaviors no longer selected (their `ctx.state` goes with them)
  and loads the new ones after those running.

### Loading code and the trust line

- CLI and daemon: `--behavior <file>`; a daemon needs `--allow-behavior-code`, which is refused with
  `--unsafe-remote` and switches CORS to same-origin (below). A single-CP
  session needs no opt-in. `--behavior` is refused with the client modes. `ocpp-cp-sim behavior build <file>`
  type-checks (ES2017 library only) and writes one ESM bundle.
- Web: `LocalChargePointService.loadBehaviorBundle(id, blob | text)` loads a built bundle through
  `import(blobUrl)`, in the local runtime only (experimental, no UI).
- k6: `export-k6 --behavior <file>` generates a static import; every charge point of the export loads the behavior
  through `ChargePoint.loadBehavior`, the same call the daemon makes (since #1126 there is no separate k6 `ctx` host).
  OCPP 1.6J only. The export loads the behavior once on a throwaway station and refuses what cannot load, with the file
  and the reason named.

**What is trusted.** The trust line is "who can make the daemon run code". The answer is: the operator of the
command line and of the files it names, and nobody over the wire. No RPC method, MCP tool or OCPP message loads
code, a path or source text; `behaviors` is `string[]` looked up in the library. Three things widen that set,
and they are the trusted computing base:

1. **Every file the named files import, and with `--watch-behaviors` every file in their directories.** Whoever
   can write there runs code in the daemon on the next debounce. Treat those directories like the command line.
2. **A daemon with Basic Auth beyond loopback may run code.** `--allow-behavior-code` is refused only with
   `--unsafe-remote`; it is allowed with Basic Auth on another bind address. An authenticated caller can then
   `cp.behaviors.set` (select among loaded behaviors) and, with `--allow-behavior-reload`, `behavior.reload`
   (re-read the files). They cannot supply code, but they can make the daemon re-read files someone else changed.
3. **The MCP tools `behavior_reload` and `cp_behaviors_set` give an AI agent the same two levers.** Do not
   connect an agent to a daemon whose behavior directories it can write.

A daemon that runs code applies `same-origin` CORS by default, on every bind, and refuses a `Host` that is not an
IP literal, `localhost` or the bind address, so a page on another origin, or on a DNS name rebound to the daemon,
cannot call `/socket.io` or `/mcp`. `--cors-origin <origin>` widens it, `--cors-origin "*"` opens it. Plain
execution has no isolation: `vm`, Worker and ShadowRealm are not called isolation anywhere.

### Determinism

Virtual-time mode runs on Bun and browsers against an in-process fake CSMS or a trace replay: one queue, a fixed
tie-break, seeded streams. Same seed, same effects. Real-time mode (k6, which runs the same engine against a real CSMS) promises only explanation
through seed and trace. The condition is that every wait goes through the clock and every random draw through a
stream, and that nothing in the run waits on real I/O of its own process. The pinned-hash rule: **a pinned
determinism hash changes only with a written cause**; the record of the one change so far, and what is known
of it, is in the [migration history](../analyses/charger-engine-migration.md#why-the-1000-x-6-h-hash-changed).

## Transitional

Compatibility measures, kept so that callers and tests need not change, with an owner: [#575](https://github.com/shiv3/ocpp-cp-simulator/issues/575)
(`ChargePoint` size) removes them as the lines move out.

- `Connector` setters that dispatch `connector.write`, and `Connector.transaction`, a live view wrapped in a
  `Proxy` (an assignment to a field dispatches a `transaction.patch`; assigning `connector.transaction = x`
  stores a copy, so the view is not `x`). New code uses `patchTransaction`, `detachTransaction` and, for the ids
  on the wire, `assignTransactionId`, `markStartCallError` and `noteTransactionEvent`.
- `_scenarioHandledConnectors`, `_scenarioStopHandledConnectors` and the `noteDefaultHandled…` marks (all in `domain/charge-point/ScenarioCallOwnership.ts`) (see
  [parking](call-precedence.md#scenario-parking-is-not-a-rule)): the second ownership mechanism for RemoteStart /
  RemoteStop. The target is scenario rules in the registry, which needs a golden case recorded on `main` for the
  intended behavior first.
- `application/` reaches into `infrastructure/` in one place (the diagnostics upload).

## Limits

- Out of scope: QuickJS or any sandbox, remote delivery of code, an external-process plugin protocol, a console UI
  for writing behaviors. (`export-k6`'s separate implementation was retired by #1126.)
- Two source checks (`check-direct-time`, `check-single-writer`) are syntactic and have accepted bypasses (an alias
  of a global, `eval`, a connector through a parameter or `this`).
- Reload: a partial reload is retried in full (stations that already run the new version restart their `main`);
  a module whose top level never settles stays pending in memory; the watcher is not tested on network file
  systems.
- `onResume` does not run on a station that never boots.
- Scale numbers (10,000 real charge points, about 49 KB each) exclude a database per charge point and a UI; see
  the [migration history](../analyses/charger-engine-migration.md#verification-results).
