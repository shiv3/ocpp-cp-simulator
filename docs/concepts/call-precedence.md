---
title: Who answers an inbound CALL
type: concept
summary: The order in which the ways to answer a CSMS CALL are tried — inbound policy, response override, a running scenario, a code behavior, the default — and how the scenario parking of RemoteStart / RemoteStop relates to it.
sources:
  - packages/core/src/cp/infrastructure/transport/inbound/InboundCallGate.ts
  - packages/core/src/cp/infrastructure/transport/OCPPMessageHandler.ts
  - "issue #593"
  - packages/core/src/cp/application/behavior/BehaviorRegistry.ts
  - packages/core/src/cp/application/engine/behaviors/transaction.ts
  - packages/core/src/test/behavior/precedence.bun.test.ts
  - packages/core/src/cp/application/behavior/__tests__/BehaviorRegistry.test.ts
  - "issue #566"
  - "issue #618"
  - packages/core/src/cp/domain/charge-point/CapabilityProfile.ts
  - packages/core/src/cp/infrastructure/transport/__tests__/capabilityProfile.bun.test.ts
  - packages/core/src/cp/infrastructure/transport/__tests__/strictModes.bun.test.ts
  - packages/core/src/cp/application/engine/ChargerEngine.ts
  - packages/core/src/cp/application/engine/behaviorLifecycle.ts
  - packages/core/src/cp/application/engine/callRunner.ts
  - packages/core/src/cp/domain/connector/ConnectorTransitions.ts
related:
  - charger-engine.md
  - scenario-format.md
  - ../analyses/scenario-or-behavior.md
  - ../entities/default-behaviors.md
updated: 2026-11-25
---

# Who answers an inbound CALL

A CSMS CALL has one answer. Several things can want to give it: a sticky policy, a one-shot override, a
scenario that is running, a TypeScript behavior, and the station's own default. This page is the one place
that says which wins. It is decided once, for both OCPP versions, and enforced in one gate
([`InboundCallGate`](charger-engine.md#callexchange-and-inboundcallgate)) and one registry
([`BehaviorRegistry`](charger-engine.md#behaviorregistry)).

**A running scenario wins over code behaviors.** An operator who loads a scenario to own a CALL is acting
now, on this station; a code behavior was loaded at start for the station's whole life. The now beats the
always, and a scenario never has to be told about a fleet-wide `--behavior` file.

## The order

| #   | Step                      | Set by                                                                                                        | Lives                                               | Wins over        |
| --- | ------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ---------------- |
| 1   | Inbound policy            | `inboundPolicy` scenario node, control plane                                                                  | Until cleared (sticky, survives a reconnect)        | everything below |
| 2   | Response override         | `responseOverride` scenario node, `set_response_override` of the control plane                                | One CALL (one-shot), `times` CALLs or until cleared | 3 to 6           |
| 2b  | Capability profile        | `capabilityProfile` of `cp.create` / a blueprint (#618)                                                       | The charge point's life (static)                    | 3 to 6           |
| 3   | Scenario rule             | `csmsCallTrigger` with `behavior: "replace"` (schema 1.5)                                                     | Until its exchange is answered or the run ends      | 4 to 6           |
| 4   | Code behavior rule        | `onCall` of a loaded `Behavior` (mode `replace` or `extend`)                                                  | While the behavior is loaded                        | 5, 6             |
| 5   | Default behavior          | [`default.*`](../entities/default-behaviors.md)                                                               | Always                                              | —                |
| 6   | Handler without a default | The OCPP handler itself ([actions with no default](../entities/default-behaviors.md#actions-with-no-default)) | Always                                              | —                |

Before step 1, an OCPP 1.6J station whose last BootNotification was answered `Rejected` leaves every
CALL unanswered and without effect until the retry interval has passed (§4.2, #726; the CALL is still announced,
logged and visible on the timeline). Pending and Accepted are unchanged.

Steps 1 and 2 are looked up under the action's own name and, on 2.x, its 1.6 alias, and they answer with a
CALLERROR / silence (1) or what the override's [mode](#response-override-modes) says (2: by default `{ status }`). Steps 3 and 4 run in `BehaviorRegistry.resolve()`, which the
gate calls synchronously and before the payload is validated, so a rule can own a malformed CALL. Step 5
is the gate's "default path" for the actions that have a default behavior; step 6 is the same path for the
rest.

On OCPP 1.6J the payload of a CALL that reaches steps 5 and 6 is then validated per `inboundValidation`
(`off` / `warn` / `enforce`, default `warn`; see
[Inbound CALL validation on OCPP-J 1.6](ocpp-versions-and-transports.md#inbound-call-validation-on-ocpp-j-16)).
Policies and overrides are consulted before validation, as on 2.x, so a policy can answer a malformed CALL.

### Response override modes

The one-shot `{ status }` override of #110 is the `status` mode of a response override. A test that needs the
station to misbehave on the wire arms another mode, from the `responseOverride` scenario node or from
`set_response_override` of the control plane, CLI JSON mode and MCP (#1095). None of them is validated against
the action's response schema: the point is to send what the engine would not.

| `mode`            | The station answers the CALL with                                                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`          | CALLRESULT `{ status }` (default). Not honoured where the response is not `{ status }` (`SetVariables`, `GetVariables`): the engine answers and the override is spent, with a warning |
| `callError`       | CALLERROR `errorCode`, `errorDescription` (default empty), `errorDetails` (default `{}`)                                                                                              |
| `callResult`      | CALLRESULT with `payload` exactly as given (any JSON value)                                                                                                                           |
| `raw`             | `frame` written as given; announced as a CALLERROR when it is a type 4 array, as a CALLRESULT otherwise                                                                               |
| `callResultError` | an OCPP 2.1 CALLRESULTERROR frame `[5, <the CALL's id>, errorCode, errorDescription, errorDetails]` in place of the answer                                                            |
| `delay`           | the engine's own answer, written `delayMs` later (the rest of the gate runs as usual)                                                                                                 |
| `noAnswer`        | nothing: the CALL stays unanswered, like an `ignore` policy but for `times` CALLs                                                                                                     |

- `delayMs` (0 to 600000) on any mode but `noAnswer` holds the answer back; the answer is decided, counted as the
  CALL's one answer and announced at once, and only its write is late. A connection that changed meanwhile settles it
  as a closed socket.
- `times` (default 1) answers that many CALLs; `persistent` answers every CALL of the action until
  `clear_response_overrides`, the end of the scenario run that armed it, or a `reset` or power loss. One override per
  action: arming again replaces it, and an override armed under both spellings of a renamed action is spent by one CALL
  when it is one-shot.
- An inbound policy (step 1) still wins over an override. Compare `inboundPolicy`: sticky and CALLERROR / silence only.
- Code: `packages/core/src/cp/domain/charge-point/CallOverrides.ts`, `responseOverrideRequest.ts`,
  `packages/core/src/cp/infrastructure/transport/inbound/InboundCallGate.ts`; test
  `packages/core/src/cp/infrastructure/transport/__tests__/responseOverrideModes.bun.test.ts`.

### Capability profile

A charge point can be declared as lacking features (#618) with `capabilityProfile` in `cp.create` (or in a
blueprint's `params`, so `cp.create_many { blueprintId }` yields the partial station fleet-wide):

- `disabledActions`: CSMS→CP action names. An inbound CALL for one is answered with a CALLERROR
  `NotImplemented` ("This action is not supported"; `disabledActionErrorCode` below can make it `NotSupported`), the same answer an action with no handler gets
  (OCPP-J 1.6 §4.2.3). On OCPP 2.x an action is matched under its 1.6 spelling too, for the one-to-one pairs only
  (`RemoteStartTransaction` disables `RequestStartTransaction`; likewise `RemoteStopTransaction`,
  `ChangeConfiguration` / `GetConfiguration` for `SetVariables` / `GetVariables`). The folded pairs stay apart:
  `ExtendedTriggerMessage` does not disable the 2.x `TriggerMessage`, nor `SignedUpdateFirmware` `UpdateFirmware`,
  nor `GetDiagnostics` `GetLog`. On 1.6 only the exact name counts, so disabling `TriggerMessage` leaves
  `ExtendedTriggerMessage` working. Names are not validated: a name that is not a CSMS→CP action of the
  version is a no-op.
- `triggerMessageTargets`: the `requestedMessage` values `TriggerMessage` and `ExtendedTriggerMessage` may
  request; any other value is answered with the status `NotImplemented` (1.6 §5.17, 2.x F06). `[]` supports
  none; absent leaves every target as it is. On 2.x the renamed targets match under both spellings
  (`DiagnosticsStatusNotification` / `LogStatusNotification`, `SignChargePointCertificate` /
  `SignChargingStationCertificate`); on 1.6 they are distinct targets and match exactly.
- `disabledActionErrorCode`: `NotImplemented` (default) or `NotSupported`, the CALLERROR code a disabled action
  is answered with. OCPP-J 1.6 §4.2.3 defines `NotImplemented` as "Requested Action is not known by receiver" and
  `NotSupported` as "Requested Action is recognized but not supported by the receiver": a station that knows a
  message but lacks the feature arguably answers the latter, so the tester picks the answer the CSMS under test
  must handle. Applies on every OCPP-J version (2.x RPC defines both codes too); the description stays "This
  action is not supported". Any other value is refused by `cp.create` / `cp.update` (`invalid_params`).
- `statusTransitions`: `warn` (default) or `enforce`; OCPP 1.6J only. Not about inbound CALLs: see
  [Status transitions](#status-transitions-statustransitions) below.

The profile is step 2b: below the sticky policy and the one-shot override, so **a scenario keeps precedence**
(a policy refuses with its own error code, an override answers its status), and above scenario rules, code
behaviors and handlers, which never see a disabled CALL. The `incomingCallReceived` event still fires. The
profile is static: a scenario cannot change it. It is not consulted for OCPP-S 1.6 (SOAP), which does not pass
through the gate either, so `cp.create` / `cp.update` refuse a profile for an OCPP SOAP version instead of ignoring it. `triggerMessageTargets` is checked in the gate too, not in the handlers, so a scenario rule or a code behavior cannot accept a target the profile excludes (a one-shot override or a policy still wins). The profile does not change what the station reports: a 1.6 station with `ReserveNow` disabled still lists `Reservation` in `GetConfiguration` `SupportedFeatureProfiles` (the mismatch is logged, see [below](#consistency-with-supportedfeatureprofiles-ocpp-16)). No profile is the behavior before #618. It persists with `--state-db`
(`charge_points.capability_profile`).

Test: `packages/core/src/cp/infrastructure/transport/__tests__/capabilityProfile.bun.test.ts`,
`packages/core/src/cp/infrastructure/transport/__tests__/strictModes.bun.test.ts`.

#### Consistency with SupportedFeatureProfiles (OCPP 1.6)

A 1.6 station that lists a feature profile in its `SupportedFeatureProfiles` configuration key claims every
message of that profile (OCPP 1.6 §3). When a 1.6J station connects, `capabilityProfileConflicts`
(`CapabilityProfile.ts`) compares the capability profile with the key and logs one `warn` (type `SYSTEM`) per
conflict:

- a disabled action belongs to a feature profile the key lists (`capabilityProfile disables ReserveNow, but
SupportedFeatureProfiles lists Reservation, which includes it (OCPP 1.6 §3)`);
- `triggerMessageTargets` names at least one target, but `TriggerMessage` is disabled, or the key does not list
  `RemoteTrigger`.

Nothing is refused or changed: existing setups keep working, and a deliberately inconsistent station stays
possible (that may be the CSMS behaviour under test). Without the key there is nothing to compare and nothing is
logged; `[]` targets (no target supported) is not a conflict. The CSMS-initiated messages of each 1.6 feature
profile (OCPP 1.6 edition 2, §3; the table is `OCPP16_FEATURE_PROFILE_CSMS_ACTIONS`):

| Feature profile           | CSMS-initiated messages                                                                                                                                                      |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Core`                    | `ChangeAvailability`, `ChangeConfiguration`, `ClearCache`, `DataTransfer`, `GetConfiguration`, `RemoteStartTransaction`, `RemoteStopTransaction`, `Reset`, `UnlockConnector` |
| `FirmwareManagement`      | `GetDiagnostics`, `UpdateFirmware`                                                                                                                                           |
| `LocalAuthListManagement` | `GetLocalListVersion`, `SendLocalList`                                                                                                                                       |
| `Reservation`             | `CancelReservation`, `ReserveNow`                                                                                                                                            |
| `SmartCharging`           | `ClearChargingProfile`, `GetCompositeSchedule`, `SetChargingProfile`                                                                                                         |
| `RemoteTrigger`           | `TriggerMessage`                                                                                                                                                             |

The Security Whitepaper messages (`ExtendedTriggerMessage`, `SignedUpdateFirmware`, `GetLog`, the certificate
messages) belong to no feature profile and never conflict. Where 1.6 itself defines the answer for an unlisted
profile, the station gives it without any capability profile: `SetChargingProfile`, `ClearChargingProfile` and
`GetCompositeSchedule` answer CALLERROR `NotSupported` when `SupportedFeatureProfiles` does not list
`SmartCharging` (#594, `SmartChargingHandlers.ts`).

#### Status transitions (`statusTransitions`)

OCPP 1.6 §4.9 lists which connector status transitions are possible (53 of the 72 ordered pairs;
`ALLOWED_CONNECTOR_STATUS_TRANSITIONS`, see [Charger engine](charger-engine.md)). By default (`warn`, and without
a profile) a status change outside the table is logged as a warning and still reported: scenarios and tests may
force any transition. A CSMS developer often wants the opposite — a charge point that never emits an illegal
transition, to test the CSMS against a conformant peer. With `statusTransitions: "enforce"`, on a status change
the table does not list (a `full` write: `ChargePoint.updateConnectorStatus` and everything built on it):

- the connector record **still changes** (the simulated hardware did), and `connectorStatusChange` /
  `connector_status` is still emitted, as are the local side effects (the ConnectionTimeOut timer, ending a
  reservation of a Faulted or Unavailable connector);
- the StatusNotification is **not sent**; the station logs a `warn` (`... is not an OCPP 1.6 §4.9 transition;
StatusNotification not sent (statusTransitions: enforce)`) and emits `statusNotificationSuppressed`
  (`connectorId`, `from`, `to`, `reason: "invalidTransition"`), forwarded on the control plane as the
  [`status_notification_suppressed`](../entities/cli.md#events) event.

Each change is checked against the connector's local status, not against the status the CSMS last saw: after a
suppressed change the CSMS keeps the older status until a later change is sent, and that later change is a listed
transition from the local status, which may not be one from the CSMS's. A change requested explicitly is always
sent:
`allowInvalidTransition: true` on [`update_connector_status`](control-plane.md#cp-command-methods) (and the MCP
`set_connector_status`), or on a `statusChange` scenario node ([schema 1.11](scenario-format.md)). Not affected,
because they do not change the connector through the engine: the `statusNotification` scenario node and
`update_connector_status` with any StatusNotification field (`errorCode`, `info`, `vendorErrorCode`,
`vendorId`, `timestamp`, `suppressChargingStateTransactionEvent`), which send the message as given without
updating the connector, a raw `ocppCall` node or `send_ocpp_call` request, and connector 0 (the table is for
`connectorId > 0`).

OCPP 1.6J only: the table is written in the 1.6 status vocabulary, and 2.x reports connectors through a
different `ConnectorStatusEnumType` (`Occupied` for several 1.6 statuses) with no equivalent table, so on 2.0.1 /
2.1 `enforce` behaves as `warn`. OCPP SOAP versions do not accept a capability profile at all.

### Within a step

Among the rules that name the CALL's action (on 2.x also its 1.6 alias) and whose `match` fits the payload:

1. **Kind first:** a scenario rule beats a code rule, whatever their ages and whatever connector either names.
2. **Then the exact connector:** among rules of one kind, those registered for exactly the connector the CALL
   names (`evseId`, else `evse.id`, else `connectorId`) beat the others. A rule's `connectorId` ranks; it does
   not filter (use `match` to filter).
3. **Then age:** among scenario rules the **newest run first** (the last scenario armed is the one the
   operator just started); among code rules the **load order**, i.e. the oldest registration first.

A CALL that names no connector (`UpdateFirmware`, `Reset` without an EVSE, ...) skips step 2: every
candidate of the winning kind is equal and age decides. A warning names the losers.

One rule holds at most one open exchange. A second CALL that selects the same rule while it is open gets that
rule's `onBusy` (default CALLERROR `GenericError`) and **does not fall through** to a lower step: a busy
scenario rule never hands its CALL to a code behavior. The exchange is open from the CALL until it is
answered (or suppressed, or abandoned); a returned `after` runs later and does not hold the rule.

### What each pair means

| Pair                                                  | Result                                                                                                                                                 | Test                             |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------- |
| policy over override                                  | The policy answers; the armed override is **not** consumed and answers the next CALL once the policy is cleared                                        | `precedence.bun.test.ts`         |
| override over scenario, code, default                 | The override answers one CALL; the next one goes to the scenario again                                                                                 | same                             |
| scenario over code                                    | The scenario answers, though the code behavior was loaded first. When the scenario's rule is gone (answered, run over) the code behavior answers again | same, `BehaviorRegistry.test.ts` |
| scenario over scenario                                | The newest run (exact connector first)                                                                                                                 | same                             |
| code over code                                        | The behavior loaded first                                                                                                                              | same                             |
| code over default                                     | The code behavior; with mode `extend` it can run the default itself (`ctx.defaultBehavior`)                                                            | same                             |
| a connector-less CALL                                 | As above, with no connector step                                                                                                                       | same                             |
| scenario rule for connector 2, CALL names connector 1 | Still beats code (kind ranks before connector)                                                                                                         | same                             |

## Params and disable in the order

Schema 1.6 `useBehavior` (#654) fits the order without a new step.

- **`mode: "disable"` is a step 3 rule.** It registers a scenario rule for each action of the behavior that has
  an `Accepted` answer on the station's version; the rule answers `ctx.accepted(action)` at once and starts
  nothing. Being a scenario rule it beats the behavior's own rule (step 4 or the default at step 5) and every
  other code behavior, for exactly the length of the run, and it follows the within-a-step rules like any scenario
  rule (newest run first, exact connector first; the rule names no connector, so age decides). Policy and
  override still come before it.
- **`params` are not a rule.** They change what the winning rule does, not who wins. The behavior that answers
  reads `ctx.params`: its declared defaults, then the station's selection, then each running scenario's `params`,
  oldest first so the newest run's key wins. The params are read when the CALL arrives, so a CALL that is being
  answered, and its follow-up, are not affected by a run that starts or ends later.
- **A built-in is selected without a rule.** `useBehavior` of a `default.*` id only sets a params layer; the
  default keeps answering at step 5, as it always did.
- **Disable answers before inbound validation.** Since #593 the rules answer before the inbound check, so under
  `inboundValidation: enforce` a malformed CALL to an action a disabled behavior covers gets the disable rule's
  `Accepted`, not a CALLERROR. Read disable as "answers in place of the behavior", never "answers after validation".

Tests: `packages/core/src/test/behavior/params.bun.test.ts` ("mode disable", "outranks a loaded code behavior").

## Scenario parking is not a rule

`RemoteStartTransaction` / `RequestStartTransaction` and `RemoteStopTransaction` / `RequestStopTransaction`
have an older mechanism: a `remoteStartTrigger` / `remoteStopTrigger` node that is waiting on a connector
registers it in the station (`_scenarioHandledConnectors`, `_scenarioStopHandledConnectors` in `ScenarioCallOwnership.ts`). That is
**parking**: when the CALL reaches the transaction default, the station answers `Accepted` and hands the
request to the waiting scenario (`remoteStartReceived`) instead of starting the transaction itself. It
also keeps `noteDefaultHandledRemoteStart` marks so that a trigger armed just after the default started a
transaction can warn that it raced it.

Parking belongs to the **default** behavior (`default.transaction`), so it follows from the order above:

- It is consulted only when the CALL **reaches step 5**. A `replace` rule of step 3 or 4 takes the CALL
  before the default runs; parking is not looked at, no request is handed to the waiting scenario and no
  transaction starts unless that rule does it.
- A code `extend` rule runs the default itself (`ctx.defaultBehavior`), so parking applies exactly as without
  the rule: the extend handler sees the CALL first, the default then parks or starts.
- A `csmsCallTrigger` with `behavior: "observe"` (the default) is not a rule: it observes the CALL and the
  default answers, parking included. That is what `remoteStartTrigger` is for.
- Policy and override come first, as for any CALL: a policy that refuses `RemoteStartTransaction` leaves the
  waiting trigger waiting.
- With the `default.transaction` param `remoteStart: "acceptOnly"` (#1135) the default answers and parks
  nothing: the waiting trigger keeps waiting ([Default behaviors](../entities/default-behaviors.md#remote-start-that-never-starts)).

The parking sets stay as they are because routing the same traffic through registry rules would change who
answers and when the race warning fires, which is not wire-neutral (design rule 4). The tests are
`packages/core/src/test/behavior/precedence.bun.test.ts` ("parking of RemoteStartTransaction relates to the
order").

## Which one to use

See [Scenario or behavior?](../analyses/scenario-or-behavior.md) for the choice between a scenario node and
a code behavior, with recipes.
