---
title: Scenario file format (v1.18)
type: concept
summary: The node-graph JSON format for scripted charge-point behavior — 35 node types, edges, triggers, EV settings, assertions with a two-axis verdict, `useBehavior` params and disable, the 1.6 decision and notify nodes with the read-only `$from` roots, the 1.8 timeout edges, the 1.9 parallel and join nodes, the 1.10 loop edges, the 1.11 `statusChange` `allowInvalidTransition`, the 1.12 `ocppVersions` / `csmsExpectations` template metadata, the 1.13 `maxDurationSeconds` bound, and the limits of the format — as exported by the editor and accepted by the CLI, daemon and MCP; JSON Schema is the source of truth.
sources:
  - packages/core/schema/scenario.schema.json
  - packages/core/src/cp/application/verification/csmsResponseValidation.ts
  - packages/core/src/cp/application/scenario/ScenarioTypes.ts
  - packages/core/src/cp/application/scenario/types/nodeData.ts
  - packages/core/src/cp/application/scenario/types/graph.ts
  - packages/core/src/cp/application/scenario/types/catalogs.ts
  - packages/core/src/cp/application/scenario/WaitControl.ts
  - packages/core/src/cp/application/verification/ScenarioAssertions.ts
  - packages/core/src/scenario/scenarioSchemaValidator.ts
  - packages/core/src/scenario/scenarioConnectionRules.ts
  - packages/core/src/scenario/scenarioGraph.ts
  - packages/core/src/scenario/scenarioGraphValidator.ts
  - packages/core/src/scenario/loadableScenario.ts
  - packages/core/src/scenario/deepPartialMatch.ts
  - packages/core/src/cp/domain/connector/ChargingCurve.ts
  - packages/core/src/cp/domain/connector/MeterRealism.ts
  - packages/core/src/cp/domain/connector/MeterValueBuilder.ts
  - packages/core/src/cp/domain/connector/OperatingPoint.ts
  - packages/core/src/cp/domain/connector/SessionIntent.ts
  - packages/core/src/cp/domain/connector/Connector.ts
  - packages/core/src/cp/domain/connector/ConnectorEnergy.ts
  - packages/core/src/cp/domain/connector/EvConnection.ts
  - "issue #453"
  - packages/core/src/cp/domain/connector/ChargingScheduleResolver.ts
  - packages/core/src/cp/domain/connector/MeterValueScheduler.ts
  - packages/core/src/cp/infrastructure/transport/OCPPMessageHandlerV201.ts
  - packages/core/src/cp/infrastructure/transport/v201/transactionMessagesV201.ts
  - packages/core/src/cp/infrastructure/transport/soap/OCPPSoapHandler.ts
  - packages/core/src/cp/infrastructure/transport/soap/soapConverters.ts (OCPP 1.5 meter sample mapping)
  - packages/core/src/cp/infrastructure/transport/soap/soapWireProfiles.ts
  - "issues #214, #240, #247, #239, #301, #332, #566, #654"
  - packages/core/src/cp/application/scenario/ScenarioRuntime.ts
  - packages/core/src/cp/application/scenario/resolveFrom.ts
  - packages/core/src/cp/application/scenario/ScenarioExecutor.ts
  - packages/core/src/cp/application/scenario/nodes/calls.ts
  - packages/core/src/cp/application/scenario/nodes/transaction.ts
  - packages/core/src/cp/application/scenario/nodes/triggers.ts
  - packages/core/src/cp/application/scenario/waits.ts
  - packages/core/src/cp/application/scenario/nodes/context.ts
  - packages/core/src/cp/application/scenario/nodes/policies.ts
  - packages/core/src/cp/application/scenario/nodes/meterValue.ts
  - packages/core/src/cp/application/scenario/nodes/branching.ts
  - apps/web/src/console/lib/scenarioLibrary.ts
related:
  - meter-realism.md
  - ../sources/scenario-json-schema.md
  - ../entities/scenario-templates.md
  - ../sources/example-scenarios.md
  - trace-format.md
  - control-plane.md
  - ../entities/cli.md
  - vehicle-profiles.md
  - charger-engine.md
updated: 2026-12-28
---

# Scenario File Format (v1.18)

A **node-graph JSON file** describing a scripted charge-point behavior: a
directed graph of typed nodes (status changes, transactions, meter values,
CSMS-call waits, ...) connected by edges, executed by the scenario engine.
This is the format the browser [Scenario Editor](../entities/web-console.md) exports/imports, the shape
`--scenario` / `--scenario-template-file` expect on the CLI, and what
`load_scenario` / `run_scenario_file` accept over the [Socket.IO control API](control-plane.md)
— see [issue #214](https://github.com/shiv3/ocpp-cp-simulator/issues/214).

A published **JSON Schema** (Draft 2020-12) lives at
[`packages/core/schema/scenario.schema.json`](../../packages/core/schema/scenario.schema.json) and is the
source of truth for field names, types, and the closed vocabularies (node
`type`, `OCPPStatus`, etc.). This document is a human-readable overview of
that schema, not a replacement for it.

## Status & scope

- **Version `1.18`** (`schemaVersion`). Files stamped `1.0` to `1.17` remain valid — 1.x
  is purely additive (see [Versioning](#versioning)).
- Covers the full 35-node discriminated union the scenario engine supports
  (see [Node types](#node-types) below).
- **Validation against this schema is advisory in this version**: the
  simulator warns (`console.warn` in the browser, stderr / server log on the
  CLI and daemon) on a mismatch but **never refuses to load a file** for a
  schema mismatch alone. This keeps every scenario file written before this
  schema existed — none of which carry `schemaVersion` or
  `createdAt`/`updatedAt` — working exactly as before.
- **One exception: an unknown node `type` refuses the load.** A node whose
  `type` is present but not one of the node types this simulator runs is a
  load error that names the node and its type, on every load path (CLI `--scenario`,
  `load_scenario`, `run_scenario_file`, templates, `--watch`, the web
  console's import), for example:
  `scenario node "call-1" has unknown type "ocppcall"`. In a `suite run` the
  template is a FAIL with that reason.
  Before, such a node was skipped with a warning, so a typo or a node from a
  newer version of the format could let a run pass with a step missing. A
  node without a `type` (a legacy START / END marked by its label only) still
  loads. A file of another major `schemaVersion`, or of a newer minor that uses
  an edge kind or a top-level field this simulator does not know, is refused
  too ([Reading a file of another version](#reading-a-file-of-another-version)).

## Versioning

Mirrors the [OCPP trace format](./trace-format.md#versioning)'s rules:

- Additive optional fields bump the **minor** version.
- Consumers **MUST ignore unknown fields** — real editor exports carry
  [xyflow](https://reactflow.dev/) UI fields (`width`, `height`, `selected`,
  `style`, ...) that this schema deliberately does not reject
  (`additionalProperties: true` at every object level: root, node, node
  `data`, and edge).
- Changing the meaning of an existing field, or removing one, is a new
  **major** version.
- A published version is immutable: any change that alters what a
  conformant file must look like is a new version, not an edit.

### Reading a file of another version

Ignoring unknown fields is safe for annotations, not for constructs that
change the flow or the verdict (a loop or timeout edge, a run bound). So a
simulator checks the declared `schemaVersion` against its own (currently
`1.16`) when it loads a file:

| Declared version                                                            | Result                                                                                                                                     |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| absent, not `major.minor`, or this version or older                         | Loads; unknown fields and edge kinds are ignored as above.                                                                                 |
| newer minor, only constructs this simulator knows                           | Loads, with an info note (`scenario declares schemaVersion "1.17", newer than this simulator (1.16); …`).                                  |
| newer minor, and an edge `kind` or a top-level field this one does not know | Refused: `scenario schemaVersion "1.17" is newer than this simulator (1.16) and uses what it does not know: edge "e2" has unknown kind …`. |
| another major (`"2.0"`, `"0.9"`)                                            | Refused: `scenario schemaVersion "2.0" is format version 2.x; this simulator reads 1.x (up to 1.16)`.                                      |

An unknown node `type` is refused whatever the version ([Status &
scope](#status--scope)). Unknown fields inside a node's `data` or an edge's
`loop` are not checked. The shipped templates declare the version they are
written for.

## Top-level fields

| Field                   | Type                                                                            | Required | Notes                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------- | ------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion`         | string                                                                          | No       | e.g. `"1.17"` (current); `"1.16"`, `"1.15"`, `"1.14"`, `"1.13"`, `"1.12"`, `"1.11"`, `"1.10"`, `"1.9"`, `"1.8"`, `"1.7"`, `"1.6"`, `"1.5"`, `"1.4"`, `"1.3"`, `"1.2"`, `"1.1"` and `"1.0"` remain valid — additive. Absent on files predating issue #214 — still valid.                                                                                                          |
| `id`                    | string                                                                          | Yes      | Stable scenario identifier.                                                                                                                                                                                                                                                                                                                                                      |
| `templateId`            | string                                                                          | No       | Set automatically when a built-in template is instantiated; absent on hand-authored scenarios. See [Template instances](#template-instances).                                                                                                                                                                                                                                    |
| `libraryId`             | string                                                                          | No       | Set by the web console on a connector's copy of a [Library](../entities/web-console.md#scenario-library) scenario: that scenario's `id` (v1.4). Absent on Library entries and on scenarios loaded by hand.                                                                                                                                                                       |
| `recordedFrom`          | object                                                                          | No       | `{ behaviorId, commit, seed, version }` (all required): set on a scenario made by [recording a behavior run](../analyses/scenario-or-behavior.md#record-a-run-as-a-scenario). Informational; the runtime ignores it.                                                                                                                                                             |
| `name`                  | string                                                                          | Yes      |                                                                                                                                                                                                                                                                                                                                                                                  |
| `description`           | string                                                                          | No       |                                                                                                                                                                                                                                                                                                                                                                                  |
| `targetType`            | `"chargePoint"` \| `"connector"`                                                | Yes      |                                                                                                                                                                                                                                                                                                                                                                                  |
| `targetId`              | number                                                                          | No       | Connector id if `targetType` is `"connector"`.                                                                                                                                                                                                                                                                                                                                   |
| `nodes`                 | [Node](#node-shape)`[]`                                                         | Yes      |                                                                                                                                                                                                                                                                                                                                                                                  |
| `edges`                 | [Edge](#edge-shape)`[]`                                                         | Yes      |                                                                                                                                                                                                                                                                                                                                                                                  |
| `createdAt`/`updatedAt` | string (ISO-8601)                                                               | No       | Most shipped templates omit these — kept optional so they still validate.                                                                                                                                                                                                                                                                                                        |
| `trigger`               | `{ type: "manual" \| "statusChange", conditions?: { fromStatus?, toStatus? } }` | No       | Auto-execution trigger (default: manual).                                                                                                                                                                                                                                                                                                                                        |
| `defaultExecutionMode`  | `"oneshot"` \| `"step"`                                                         | No       | Default: `oneshot`.                                                                                                                                                                                                                                                                                                                                                              |
| `enabled`               | boolean                                                                         | No       | Default: `true`.                                                                                                                                                                                                                                                                                                                                                                 |
| `evSettings`            | `Partial<EVSettings>`                                                           | No       | `modelName`, `batteryCapacityKwh`, `maxChargingPowerKw`, `initialSoc`, `targetSoc`, plus the v1.2 curve fields — see [Charging curve](#charging-curve-v12).                                                                                                                                                                                                                      |
| `strictCompatibility`   | boolean                                                                         | No       | Promote warning-severity assertion failures to run failures (default: `false`). Per-run `strict` option overrides.                                                                                                                                                                                                                                                               |
| `assertions`            | [Assertion](#assertions--verdicts)`[]`                                          | No       | Declarative pass/fail checks against the run's OCPP transcript.                                                                                                                                                                                                                                                                                                                  |
| `ocppVersions`          | `("1.6" \| "2.0.1" \| "2.1")[]`                                                 | No       | v1.12. OCPP versions the scenario's wire shapes are written for. Informational: loading a built-in template on a charge point speaking another version logs a warning and still loads.                                                                                                                                                                                           |
| `csmsExpectations`      | [CsmsExpectations](#csms-expectations-schema-112)                               | No       | v1.12. What the scenario needs from the CSMS to take its intended path. Informational; the runtime ignores it.                                                                                                                                                                                                                                                                   |
| `tags`                  | string[]                                                                        | No       | v1.14. Free-form labels for selecting scenarios. Informational: the runtime ignores them. The template catalogue reports a template's `tags`.                                                                                                                                                                                                                                    |
| `specRefs`              | string[]                                                                        | No       | v1.14. Specification requirement ids the scenario checks (`"B01.FR.02"` for 2.0.1, `"1.6:4.2"` for 1.6; see [Specification coverage](../entities/scenario-templates.md#specification-coverage)). Listed only when the run would fail or warn if the CSMS broke the requirement. Informational: the runtime ignores them. The template catalogue reports a template's `specRefs`. |
| `validateCsmsResponses` | boolean                                                                         | No       | v1.14. `false` opts the scenario out of the [check of the CSMS answers](#csms-answers-are-checked-1167), for a template that provokes broken answers on purpose. Absent or `true`: the answers are judged.                                                                                                                                                                       |
| `maxDurationSeconds`    | number                                                                          | No       | v1.13. Upper bound on the run in seconds of the station clock. When it has passed the run **ends normally** (not stopped): the flow is cut short, assertions are evaluated, `scenario_status` and the report carry `endedBy: "maxDuration"`. Absent or `0`: no bound. `run_scenario_template { "maxDurationSeconds" }` overrides it per run.                                     |

## Node shape

```json
{
  "id": "start-tx",
  "type": "transaction",
  "position": { "x": 400, "y": 1080 },
  "data": { "label": "StartTransaction", "action": "start", "tagId": "TAG-1" }
}
```

Every node has `id` (string), `type` (the discriminator — a closed
enum of the 40 values below), `position` (`{ x: number, y: number }`), and
`data` (an object requiring at least `label: string`; the rest of `data`'s
shape depends on `type`).

## Node types

| `type`               | Required `data` fields (beyond `label`)                                      | Notable optional fields                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `statusChange`       | `status`                                                                     | `allowInvalidTransition` (1.11, #618): send the StatusNotification even when the charge point's capability profile enforces the OCPP 1.6 §4.9 table; see [Status transitions](call-precedence.md#status-transitions-statustransitions).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `frameRule`          | none (`action` defaults to `"arm"`)                                          | `action` (`"arm"` \| `"release"` \| `"disarm"`), `rules` (the entries of `chargerCapabilities.faults`, see [Scripted faults](charger-presets.md#scripted-faults); required for `arm`), `ruleId` (for `release`; without it every held frame is released). 1.18. Rules a run armed are removed when it ends, the frames they held going out; a rule the station refuses (or a SOAP station) fails the run; the k6 engine has no wire rules and `export-k6` refuses a scenario with this node. Runs on one station arm their own rules and take out only those, in the order they armed them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `stationOption`      | `option`, `value` (for `set`)                                                | `action` (`"set"` default \| `"unset"`), `option` (`boot.onReconnect`, `meter.decimalSeparator`, `meter.emptyMeterValues`, `status.ocpp2Cadence`, `smartCharging.profilesLostOn` or `reservations.lostOn`, see [Station options](control-plane.md#station-options)), `value` as text (`true`/`false` for a flag, a comma separated list for `profilesLostOn` and `lostOn`, empty for none). 1.18. Sets the option in the `scenario` layer of the station options, in force at once; `unset` takes back what this run set. The layer belongs to the run and lasts as long as the run does. What a run wrote is gone when it ends, is stopped or fails, and when the station is removed; a reboot or a power loss (a `stationReboot` node, a CSMS `Reset`) does not end it while the run goes on, and the end of the run releases it on its own station only (a station that was removed or replaced is not touched), so a scenario can set an option and then reboot to test it. A value the station refuses (a decimal comma on 2.x) or does not know fails the run. Runs on one station: the later write wins; when it ends, the value of the older run still going shows again, else the layer below. Nothing is sent. The k6 engine runs the same station, so `export-k6` exports it. |
| `externalLimit`      | `action` (`"set"` \| `"clear"`)                                              | `connectorId`, `source` (required for `set`), `maxPowerW`, `maxCurrentA`, `side`, `ttlMs`, `limitSource`, `gridCritical`. #931, 1.17. See [note](#externallimit-notes).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `transaction`        | `action` (`"start"` \| `"stop"`)                                             | `tagId`, `batteryCapacityKwh`, `initialSoc`, `stopReason`, `idTokenType` (#599, 2.x `IdToken.type` of a start; default `ISO14443` for a hexadecimal `tagId` and `Local` for any other (#1198), or the type of the remote start the scenario waited for; the node's value wins), `ifNoTransaction` (stop: see [below](#steps-that-cannot-do-what-they-say))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `meterValue`         | `value`, `sendMessage`                                                       | `autoIncrement`, `outputKw`, `maxChargeKwh`, `incrementInterval`, `incrementAmount`, `stopMode`, `maxTime`, `maxValue`, `useCurve`, `curvePoints`, `autoCalculateInterval`, `ifNoTransaction` (see [below](#steps-that-cannot-do-what-they-say))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `delay`              | `delaySeconds`                                                               | `until`, `jitterSeconds` (1.6). See [note](#delay-until-and-seeded-jitter).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `notification`       | `messageType`, `payload`                                                     | Heartbeat, or StatusNotification with `payload.status`; any other type fails the run (use `ocppCall`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `connectorPlug`      | `action` (`"plugin"` \| `"plugout"`)                                         | See [note](#connectorplug-notes) below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `remoteStartTrigger` | —                                                                            | `timeout`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `remoteStopTrigger`  | —                                                                            | `timeout`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `statusTrigger`      | `targetStatus`                                                               | `timeout`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `reserveNow`         | `expiryMinutes`, `idTag`                                                     | `parentIdTag`, `reservationId`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `cancelReservation`  | `reservationId`                                                              |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `reservationTrigger` | —                                                                            | `timeout`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `start`              | —                                                                            | `triggerOn` (`"connect"` \| `"status"`), `targetStatus`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `end`                | —                                                                            |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `statusNotification` | `status`                                                                     | `errorCode`, `info`, `vendorErrorCode`, `vendorId`, `connectorId`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `unlockOutcome`      | `outcome` (`"Unlocked"` \| `"UnlockFailed"` \| `"NotSupported"`)             | Put back when the run ends (the value before the run's first `unlockOutcome`), unless it was changed in the meantime.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `configSet`          | `key`, `value`                                                               | Put back when the run ends: each key the run set gets its value from before the run, unless somebody else changed it in the meantime (a CSMS `ChangeConfiguration`, `SetVariables`); a write the station refused is not put back.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `dataTransfer`       | `vendorId`                                                                   | `messageId`, `data`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `csmsCallTrigger`    | `action`                                                                     | `timeout`, `payload`, `behavior`, `onBusy`, `hook` (v1.14; also on `remoteStartTrigger`, `remoteStopTrigger` and `reservationTrigger`), `connectorId`, `evseId` ([connector scope](#csmscalltrigger-payload-condition)). See [payload condition](#csmscalltrigger-payload-condition), [replace](#csmscalltrigger-replace-callresponse-from-and-usebehavior-schema-15) and [hook](#csmscalltrigger-hook-and-the-profile-root-schema-114).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `responseOverride`   | `action`                                                                     | `status` (needed by the default `mode`), `mode`, `errorCode`, `errorDescription`, `errorDetails`, `payload`, `frame`, `delayMs`, `times`, `persistent`. See [note](#responseoverride-notes) below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `inboundPolicy`      | `action`, `policy` (`"answer"` \| `"callerror"` \| `"ignore"`)               | `errorCode`, `errorDescription`. See [note](#inboundpolicy-and-certificate-quirks-notes) below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `certQuirks`         | `mode` (`"set"` \| `"clear"`)                                                | `preset`, `csrKeyAlgorithm`, `csrPemLineEndings`, `requiredCertificateSignatureAlgorithms`, `hiddenConfigurationKeys`, `renewBeforeExpirySeconds`. See [note](#inboundpolicy-and-certificate-quirks-notes) below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `connectionTrigger`  | `event` (`"connected"` \| `"disconnected"`)                                  | `timeout`. See [note](#connectiontrigger-notes) below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `ocppCall`           | `action`, `payload`                                                          | `skipValidation`, `applyResponse`, `messageType` (`"call"` \| `"send"`), `withinMs` (v1.14). See [note](#ocppcall-notes) below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `rawFrame`           | `frame`                                                                      | `waitMs`. One text frame sent as written; records the outcome. See [note](#rawframe-and-stationreboot-notes) below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `stationReboot`      | (none)                                                                       | Closes the socket and reconnects as after a local reset. See [note](#rawframe-and-stationreboot-notes) below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `callResponse`       | `kind` (`"result"` \| `"error"` \| `"none"` \| `"accepted"` \| `"rejected"`) | `payload`, `errorCode`, `errorDescription`, `skipValidation`. See [note](#csmscalltrigger-replace-callresponse-from-and-usebehavior-schema-15).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `useBehavior`        | `behaviorId`                                                                 | `mode` (`"use"` \| `"disable"`), `params` (1.6). See [note](#usebehavior-params-and-disable-schema-16).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `notify`             | `kind`, `status`                                                             | `requestId` (a number or a `$from`). 1.6. See [note](#the-schema-16-nodes).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `switch`             | `value`, `cases`                                                             | Edges leave by `sourceHandle` `case-<n>` or `default`. 1.6. See [note](#the-schema-16-nodes).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `choice`             | `options`                                                                    | Each option `weight`, `label`; edges leave by `sourceHandle` `option-<n>`. 1.6. See [note](#the-schema-16-nodes).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `setState`           | `key`, `value`                                                               | 1.6. See [note](#the-schema-16-nodes).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `parallel`           | —                                                                            | Runs every outgoing edge as its own branch. 1.9. See [note](#parallel-and-join-schema-19).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `join`               | —                                                                            | `mode` (`"all"` (default) \| `"any"`). 1.9. See [note](#parallel-and-join-schema-19).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `evReady`            | `ready` (boolean)                                                            | The EV is ready or not ready (`ev_ready`). 1.16. See [note](#station-verb-nodes-schema-116).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `presentToken`       | `tagId`                                                                      | `idTokenType`. Authorize.req for the token (`authorize`). 1.16. See [note](#station-verb-nodes-schema-116).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `powerCycle`         | `restoreAfterMs`                                                             | `transactions`, `txResumptionTimeoutSeconds`. Power loss with a timed restore (`power.loss`). 1.16. See [note](#station-verb-nodes-schema-116).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `networkFault`       | `action` (`"trigger"`), `ruleId`                                             | Fire a `manual-disconnect` rule of the station's network simulation (`network_sim.disconnect.trigger`). 1.16. See [note](#station-verb-nodes-schema-116).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `modem`              | `command`                                                                    | `sim`, `networkInterface`, `reporting`. One modem command (`modem.command`). 1.16. See [note](#station-verb-nodes-schema-116).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `setVehicle`         | `settings`                                                                   | Vehicle settings merged for the run (`set_ev_settings`). 1.16. See [note](#station-verb-nodes-schema-116).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

A trigger's `timeout` is in seconds; `0` or absent waits forever. A `delay` needs `delaySeconds`. A negative or non-numeric `timeout`, or a missing, negative or non-numeric `delaySeconds`, fails the node (the run ends in `error`) instead of silently meaning "forever" or "no delay".

`status` / `targetStatus` fields use the `OCPPStatus` enum: `Available`,
`Preparing`, `Charging`, `SuspendedEVSE`, `SuspendedEV`, `Finishing`,
`Reserved`, `Unavailable`, `Faulted`.

### `statusChange` ignores `errorCode`

A `statusChange` node moves the connector to `status` and reports it with `errorCode: "NoError"`. `errorCode`, `info`,
`vendorErrorCode` and `vendorId` belong to the `statusNotification` node and are not read here. A saved scenario that
carries them still runs, as it always did; the run's log warns once per node, and the validation reports
`statusChangeFieldIgnored` (a warning, `data.fields` lists them). Use a `statusNotification` node to send a status with an
error code.

### Steps that cannot do what they say

A step that would do nothing fails the run (state `error`, verdict BLOCKED)
instead of reading as done:

- `notification` with a `messageType` other than `Heartbeat` or
  `StatusNotification`, or a `StatusNotification` without `payload.status`:
  nothing would be sent. Send other messages with an `ocppCall` node.
- `transaction` `stop` when the connector has no transaction and no
  `transaction` `start` node ran before it in the run.
- `meterValue` with `autoIncrement` and a value bound (`maxValue`,
  `maxChargeKwh`, `stopMode: "evSettings"`) in the same case: the bound is counted from the transaction, and the wait used to
  return at once as if the energy had been delivered.

After a `start` node the transaction can be missing because the CSMS denied it
or because the station ended it (an answer that is not `Accepted`, a remote
stop, an EV-side disconnect). Both nodes then log a warning and the flow goes on,
so the assertions judge what the CSMS did. `ifNoTransaction` overrides this on
the node: `"skip"` always logs and goes on, `"fail"` always fails the run. A host whose callbacks cannot tell whether a transaction runs
(an embedder's own callback set without `onHasTransaction`) keeps the old
behaviour.

### `start` notes: `triggerOn: "connect"` fires on _every_ connect

A manual-trigger scenario whose start node uses `triggerOn: "connect"` (the
default) auto-starts once the charge point reaches `Available` after
BootNotification is accepted. It is armed **per connection**: losing the
WebSocket disarms it, so the scenario starts again on the next connect — even
if the previous run had already finished.

This matters for a long-lived simulator whose scenario answers CSMS-initiated
calls (a `remoteStartTrigger` responder, say). The run dies with
`Disconnected while waiting for remote start` when the socket drops, and
re-arming is what makes the simulator answer again after it reconnects rather
than going quietly unresponsive.

If a scenario must run only once per process, drive it with an explicit
`run_scenario` instead of `triggerOn: "connect"` — or, for a built-in
template, `run_scenario_template { "once": true }`, which loads the instance
with `enabled: false` (the walker skips it at every connect) and starts it
once (#352). A status oscillation on a still-connected charge point does
**not** re-fire the scenario.

The daemon and the browser's Local mode apply the same auto-start rules
(`matchAutoStart`, #411). A scenario is eligible when it is enabled, its
`trigger` is `manual` or absent, it has no `statusTrigger` node (those are
fired by the `statusChange` trigger instead), and its start node's
`triggerOn` matches — for `"status"`, the connector must be in
`targetStatus`. On each connector the first eligible scenario fires, and only
while the charge point is `Available` and nothing else runs on that
connector. Before #411, Local mode only considered the scenario the classic
connector card had selected, and only an explicit `manual` trigger.

Disabling a scenario releases its own "already fired" mark, so re-enabling it
re-arms it. It never releases another scenario's mark: before #411, a
disabled sibling on the same connector — a `run_scenario_template
{ "once": true }` instance, for example — let an unchanged scenario that had
already fired start again on the next connect or status change, in both
runtimes.

### `responseOverride` notes

`action` may be spelled in the 1.6 or the 2.0.1 vocabulary; on a 2.0.1
station the 1.6 name is translated (`RemoteStartTransaction` answers a
`RequestStartTransaction`) — see the
[action-name table](ocpp-versions-and-transports.md#version-agnostic-scenarios)
(#349). Which `status` values are valid depends on `action` (e.g. `action:
"RemoteStartTransaction"` only accepts `status: "Accepted" | "Rejected"`; see
`RESPONSE_OVERRIDE_STATUSES` in
[`types/catalogs.ts`](../../packages/core/src/cp/application/scenario/types/catalogs.ts), re-exported by `ScenarioTypes.ts`). The
schema types both fields as plain strings and does **not** enforce this
action → status constraint — encoding the full per-action status matrix
into JSON Schema would make the schema harder to read for little benefit
over the existing editor-side check. This is called out as a `$comment` in
the schema itself.

A node with no `mode` is the original one-shot `{ status }` override. `mode` (#1095) is one of `status`,
`callError`, `callResult`, `raw`, `callResultError`, `delay` and `noAnswer`, with the fields the mode needs;
`times` / `persistent` repeat it. The modes are described under
[response override modes](call-precedence.md#response-override-modes). The schema only requires `action`: a mode missing its
field fails when the node runs. The console form of the node edits `status`
only; the other fields are written in the scenario JSON.

### `inboundPolicy` and certificate quirks notes

**Issue #247**: `inboundPolicy` sets a persistent policy for CSMS→CP calls
(`policy: "callerror"` sends a CALLERROR with the given error code, `"ignore"`
sends no response, `"answer"` clears any prior policy). Policies survive
reconnects and are only cleared at the end of the scenario run or via another
`inboundPolicy` node with `policy: "answer"`. `action` may be spelled in
either version's vocabulary (#349); on 2.0.1 the policy is consulted before
payload validation, so it also covers a call the station would otherwise
refuse as malformed.

**Issue #247 Phase 3**: `certQuirks` (mode `"set"` or `"clear"`) arms
ChargePoint domain-specific certificate behaviors. Mode `"set"` supports an
optional `preset: "octt"` (encodes legacy OCTT behaviors: RSA CSR, CRLF PEM,
RSASSA-PKCS1-v1_5 signature algorithm only, hidden CpoName config — see
[steve-community/steve#2093](https://github.com/steve-community/steve/issues/2093)).
Explicit fields override preset values. Together with `inboundPolicy` and
declarative `assertions` (e.g., `ocpp_absent`, `no_unexpected`), certificate
quirks let you emulate certification-tool strictness to verify a CP's
conformance. `renewBeforeExpirySeconds` (2.x, #1157) is the one field that is
not a tool quirk: it makes the station renew an expiring certificate by
itself (A03.FR.02, see [Security profiles](security-profiles.md#station-initiated-renewal-a03)).

### `csmsCallTrigger` payload condition

`action` may be spelled in the 1.6 or the 2.0.1 vocabulary: a node waiting for
`RemoteStartTransaction` releases on a 2.0.1 `RequestStartTransaction` (#349;
[table](ocpp-versions-and-transports.md#version-agnostic-scenarios)).

**Issue #240**: `csmsCallTrigger` accepts an optional `payload` object — a
deep-partial subset the incoming CALL's payload must match (see
`packages/core/src/scenario/deepPartialMatch.ts`) for the wait to release. Only nested keys
present in `payload` are checked; extra keys on the actual CALL are ignored. A value may be a `$match` matcher (`{ "value": { "$match": { "includes": "Power.Offered" } } }`, `{ "key": { "$match": { "exists": false } } }`), as in a behavior's `match`.
A CALL of the awaited `action` whose payload does **not** match keeps the
wait parked — the non-matching frame is not consumed, so a later matching
CALL of the same action can still resolve it. Omitting `payload` (the
pre-#240 behavior) matches any payload.

The wait is station-wide: with two scenarios on connectors 1 and 2 of one
station, one `UnlockConnector` releases both. An optional `connectorId`
and/or `evseId` (2.x) scope it: only a CALL whose payload names that
connector (`connectorId`, or `evse.connectorId`) or that EVSE (`evseId` or
`evse.id`) releases it; other CALLs of the action are not consumed. The
scope works with `behavior: "observe"` only; with `"replace"` the node fails
and the connector goes into the `payload` condition instead.

```json
{
  "id": "wait-hard-reset",
  "type": "csmsCallTrigger",
  "position": { "x": 0, "y": 0 },
  "data": {
    "label": "Wait for hard Reset",
    "action": "Reset",
    "payload": { "type": "Hard" }
  }
}
```

### `csmsCallTrigger` hook and the `profile` root (schema 1.14)

**Issue #1166.** Many CSMS checks start on the CSMS side. A `csmsCallTrigger`, `remoteStartTrigger`, `remoteStopTrigger` or `reservationTrigger` may carry `hook`, the name of
something that makes the CSMS send the call the node waits for (a REST request, a script). Names are listed per OCPP
version under [Hook names](../entities/scenario-templates.md#hook-names).

- **A hint, by default.** A run without a hook runner (the web console, the daemon, RPC, JSON-Lines, MCP, open-ocpp-tck)
  behaves exactly as without the field: the node waits, with no error and no extra log line. Only a process that starts
  the run and supplies a runner can act on it; today that is the CLI suite driver. The runner is a per-run option of the process
  (core's `ScenarioHooks` port: `run(name, context, signal)`), never part of the scenario file or of any command
  surface ([Access control](access-control.md#hooks-run-only-in-the-process-that-starts-the-run)).
- **Same rules on all four nodes.** The remote start / stop captures (tag, reason) and the reservation id are untouched. With a runner, a `reservationTrigger` does not accept a reservation that already stands (only a new one, not the same id again), and an earlier remote start or stop cannot satisfy its node: those waits take only events after they armed.
- **Order.** The wait is armed first, then the hook starts, in the same tick: the node counts only calls that arrive
  after the hook started. A call the CSMS made earlier on its own (a `GetConfiguration` after boot) cannot release it.
  A retried wait (an operator's retry) arms again and starts the hook again.
- **Context.** The hook is told the charge point id, the connector id, the EVSE id, the id token of the connector's
  running transaction and the transaction id in the form the CSMS knows (the number it assigned on 1.6, the UUID the
  station sent on 2.x), each empty when there is none. The CLI runner passes them as `OCPP_CP_ID`, `OCPP_CONNECTOR_ID`,
  `OCPP_EVSE_ID`, `OCPP_ID_TOKEN` and `OCPP_TRANSACTION_ID`.
- **Failure.** A hook that exits non-zero or times out fails the node with its exit code (or "timed out") and the tail of
  its stderr, redacted, unless the awaited call has already arrived. A runner that rejects (an unknown name) fails it
  with its message.
- **Call arrived first.** The CSMS usually sends the call before it answers the request the hook made, so the call can
  arrive while the hook is still running. The node then goes on: what it waits for happened after the hook started, and
  killing the hook could cut off a request the CSMS is still handling. The hook keeps running until it ends or the run
  ends (it is aborted then). If it fails after the call, the run's log says so (`Hook "x" failed with exit code N: …; the
CSMS call had arrived`); the node's verdict stands.
- **Abort.** When the run is stopped, the node's timeout expires, or the wait is withdrawn before the call arrives, the
  hook's `AbortSignal` fires; the runner must stop the hook and what it started.
- **Without a profile or runner nothing changes**: `scenarioNeeds(scenario)` (`packages/core/src/scenario/scenarioNeeds.ts`)
  lists the hook names and the profile keys a scenario needs, walking every node's data and every edge through nested
  values, for the suite's SKIP decision before the run.

The **`$from` root `profile`** reads the free-form JSON the process passed with the run (the suite's profile file):
`profile.<key>[.<key>…]`, for example `{ "$from": "profile.id_tokens.valid" }`. It is read-only (the run holds a frozen
copy and a node that reads an object gets a copy), reads own properties only (no `constructor`, `__proto__` or
`toString`), and fails the run like any unresolved reference when the run has no profile (`needs a profile; this run has
none`) or the key is missing. There is no default-value syntax; in a `switch` a missing key matches an
`{ "$match": { "exists": false } }` case, which can supply a fallback. A `profile` reference needs no CALL, so the
[connection rules](#connection-rules) ignore it.

### `csmsCallTrigger` replace, `callResponse`, `$from` and `useBehavior` (schema 1.5)

**Issue #566.** By default a `csmsCallTrigger` only _observes_: the station answers the CALL with its own
behavior and the node waits for its arrival. Schema 1.5 lets a scenario _own_ the CALL, for any action and on
OCPP 1.6 and 2.x alike (the [charger engine](charger-engine.md#scenario-schema-15)
has the reasoning):

- `csmsCallTrigger.behavior`: `"observe"` (default, as before) or `"replace"`. With `replace`, a CALL that
  matches `action` (and `payload`, if given) is handed to the node: nothing answers it, and the station's
  default behavior for that action does not run, until a `callResponse` node answers.
- `csmsCallTrigger.onBusy`: what a second matching CALL gets while the first is still unanswered, in the shape
  of a `callResponse` (`kind`, `payload`, `errorCode`, `errorDescription`). Default: CALLERROR
  `GenericError`. A rule holds one open CALL; the second never reaches the default behavior.
- `callResponse`: `kind` `"result"` sends a CALLRESULT with `payload` (checked against the action's response
  schema unless `skipValidation` is true; a violation fails the run), `"error"` a CALLERROR with `errorCode`
  (default `GenericError`) and `errorDescription`, `"none"` stays silent on purpose. The node waits until the
  answer settled on the wire.
- `{ "$from": "call.payload.requestId" }` as a **whole value** anywhere in an `ocppCall` or `callResponse`
  `payload` reads from the CALL the branch took over: `call.action`, `call.messageId` or
  `call.payload.<key>[.<key>…]` (array items by index). A path that names nothing fails the run, as does a
  `$from` in a branch that holds no CALL. An object with other keys next to `$from` is an ordinary object.
- `useBehavior`: `behaviorId` selects a behavior loaded on the station (`cp.loadBehavior(behavior, { dormant:
true })`, or any loaded behavior). A dormant behavior is all or none: while a run that
  reached the node is alive it has its `onCall` rules, `main`, `on` hooks and `beforeSend`; when the last such run
  ends it has none of them. Data only: a scenario never carries code. The run fails if no behavior has that
  id. Schema 1.6 adds `params` and `mode`, see [below](#usebehavior-params-and-disable-schema-16).

A `replace` node that takes a `RemoteStartTransaction` (1.6, `idTag`) or `RequestStartTransaction` (2.x,
`idToken`, with its `type` and `remoteStartId`) is still a remote start: the next Start Transaction node carries
that tag, exactly as after a `remoteStartTrigger`, and not the station's own default (#1079).

The CALL is **branch-scoped**: parallel branches from Start each own the CALL their own `csmsCallTrigger`
took, and a `callResponse` answers the nearest one of its branch. The rule ends when its CALL is answered, so
the next CALL of the action is the station's again; a loop that reaches the node again arms it again.

| Case                               | Behavior                                                                                            |
| ---------------------------------- | --------------------------------------------------------------------------------------------------- |
| Disconnect before answering        | The CALL is abandoned and announced as `NoResponse`; the `callResponse` that follows fails the run  |
| Run ends or stops unanswered       | CALLERROR `InternalError` with a warning; silence needs `kind: "none"`                              |
| Answer after reconnect             | Not sent, settles `stale`; the run fails                                                            |
| Send failed or dropped             | `callResponse` receives `delivered: false` and fails the run                                        |
| Time before answering              | Never timed out by the simulator; `delay` nodes and the trigger's `timeout` bound it                |
| `callResponse` without an exchange | Fails the run (also when the CALL of its branch is already answered)                                |
| SOAP station                       | `behavior: "replace"` fails the run when the node arms; it never falls back to the default behavior |

`export-k6` exports all of these (the one exception is the `frameRule` node, which it refuses): the k6 bundle runs the same engine (since #1126, which removed the hand-written k6
runtime that refused them).

**Who wins when several things want the CALL.** A running scenario's `replace` rule wins over code behaviors,
whatever their order of loading; among scenarios the newest run wins, and a response override or an inbound
policy comes before both. The whole order, every pair of it, and how the older RemoteStart / RemoteStop parking
fits in are on one page: [Who answers an inbound CALL](call-precedence.md). If you are choosing between a
`replace` node, `responseOverride` and a TypeScript behavior, read [Scenario or
behavior?](../analyses/scenario-or-behavior.md).

**The scenario editor.** The browser Scenario Editor authors all of schema 1.5 and 1.6 (the 1.6 nodes of [this section](#the-schema-16-nodes) included): a `csmsCallTrigger` form
with `behavior` (`observe` / `replace`) and `onBusy`, a `callResponse` node and a `useBehavior` node (with its
mode and a params form), and it exports `schemaVersion: "1.16"`. A `switch` `value`, a `notify` `requestId` and a
`setState` `value` are edited as a typed constant or **Read from…** a `$from` root and path (the inspector's value
field, [web console](../entities/web-console.md#the-switch-and-choice-inspectors)); in an `ocppCall` / `callResponse`
payload a `$from` is typed in the payload JSON. The `useBehavior` id is free text.

```json
{
  "id": "own-update-firmware",
  "type": "csmsCallTrigger",
  "position": { "x": 0, "y": 0 },
  "data": {
    "label": "Own UpdateFirmware",
    "action": "UpdateFirmware",
    "behavior": "replace",
    "onBusy": {
      "kind": "error",
      "errorCode": "InternalError",
      "errorDescription": "busy"
    }
  }
}
```

### `connectorPlug` notes

Both actions drive the connector's [EV and cable
model](charging-sessions.md#ev-and-cable-model) (#453), the same operations the
control plane's `ev_plug_in` and `ev_disconnected` call; the node no longer
needs a status node beside it. A plug-in on an idle `Available` connector
reports `Preparing` (2.x `Occupied`) once; the `transaction` start that follows
finds the connector already there and sends no second one (#176, #496). A
plug-in on a transaction an EV-side disconnect suspended resumes `Charging`
(#846). In any other state the cable is recorded and the status stays. A
plug-out **during a
transaction** is an EV-side disconnect (`ChargePoint.evDisconnected`, #488):
`StopTransactionOnEVSideDisconnect` (2.x `TxCtrlr.StopTxOnEVSideDisconnect`,
default `true`) stops the transaction with `EVDisconnected`, or with `false`
keeps it as `SuspendedEV` (2.x: `TransactionEvent(Updated)`, `triggerReason`
`EVCommunicationLost`). A later `transaction` stop node then finds no running
transaction under `true` and does nothing. A plug-out without a transaction
returns a `Preparing` or `Finishing` connector to `Available` and leaves any
other status alone. The full matrix is in
[Charging sessions](charging-sessions.md#ev-side-disconnect-and-connection-loss).

The k6 export runs the same engine, so a plug-out behaves as above there too.

### `rawFrame` and `stationReboot` notes

**Issue #1169** (v1.14), the building blocks of the `rpc-*` templates.

- `rawFrame` sends `frame` to the open WebSocket exactly as written
  ([raw frames](expert-ocpp-calls.md#raw-frames-level-c-393): outside the 1.6 CALL queue, same network simulation and `Sent:`
  log line), so the text may be truncated, of an unknown action or invalid on purpose. It waits up to `waitMs` (default
  5000, at most 25000) and then goes on. **It never judges the outcome**: an answer, a socket closed by the CSMS and silence
  are all recorded (a `Raw frame outcome:` line of the scenario log, which the run's transcript reads) and a
  [`callerror_code`](#assertions--verdicts) assertion judges them. Only a station without an open socket, a `frame` that is
  not a string or a `waitMs` outside 0 to 25000 fails the run. The answer is not offered to `$from: "response"`. A CALLERROR with the id of
  the frame, `""` or `"-1"` (how a CSMS answers a message whose id it could not read) is matched to the frame. A CALLERROR with
  any other id is not consumed (it may belong to another call of the station): the wait goes on and ends as silence, but the
  outcome records that such a CALLERROR arrived, and the assertion detail names its code and id. After an answer the node keeps listening
  for a short settle window (300 ms, or until the socket closes), so a CSMS that answers and hangs up at once is seen to
  close before the next node reads the connection state; the close after the answer is recorded and shown in the assertion detail, and does
  not change the verdict.
- `stationReboot` closes the socket and reconnects the way a station does after a local reset (`LocalReset`): the new
  connection starts with a BootNotification, on 1.6 and on 2.x. It returns at once, once the reconnect is under way; follow it
  with a `connectionTrigger` for `connected` and a `statusTrigger` for `Available` (the boot was accepted). Under `suite run`
  a template with a `connectionTrigger` is allowed to lose its connection; every other template still fails on one.

### Station-verb nodes (schema 1.16)

Six nodes that each run **one control-plane operation the station already has**, so a scenario can cause the physical
or link event it tests instead of describing it for an operator. They add no station behaviour: what the operation does
on the [control plane](control-plane.md) is what the node does, its data is checked with that operation's own parameter
schema (a schema warning on load, a run failure when the node is reached), and a host that does not offer the operation
fails the run naming the node type. None of them waits longer than its operation: each returns at once.

| Node           | Operation                                                                      | Notes                                                                                                                                                                                                                              |
| -------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `evReady`      | `ev_ready` on the scenario's connector                                         | `ready: false` during a running transaction suspends it (`SuspendedEV`), `true` resumes it. Without a plugged-in cable the run fails.                                                                                              |
| `presentToken` | `authorize`                                                                    | Authorize.req for `tagId` (`idTokenType` on 2.x, default `ISO14443`); the answer is handled as for a token an operator presents. It does not start or stop a transaction by itself.                                                |
| `powerCycle`   | `power.loss` with `restoreAfterMs` ([power loss](power-loss.md))               | The socket vanishes with the transactions kept; power returns after `restoreAfterMs` of the station clock, with `transactions` / `txResumptionTimeoutSeconds` as `power.restore` takes them. Follow it with a `connectionTrigger`. |
| `networkFault` | `network_sim.disconnect.trigger` ([network simulation](network-simulation.md)) | Fires the `manual-disconnect` rule `ruleId`; `sim_disabled` or `rule_not_manual` fails the run. `action` has one value, `trigger`.                                                                                                 |
| `modem`        | `modem.command` ([cellular modem](cellular-modem.md))                          | `command` and its `sim`, `networkInterface` or `reporting`. A station without a modem model, or a refused transition, fails the run with its code (`no_modem_model`, …).                                                           |
| `setVehicle`   | `set_ev_settings`, the way the top-level `evSettings` applies                  | `settings` is merged onto the connector's EV settings and released with them when the run ends.                                                                                                                                    |

- **To take the station offline for a while**: configure a `manual-disconnect` rule with the `reconnectDelayMs` you
  need in the station's network simulation, `trigger` it, then wait with a `connectionTrigger` for `disconnected` and
  one for `connected`. Applying or clearing rules from the scenario is not in 1.16: it needs the station to hold a
  run's layer apart from the operator's configuration, which it does not today.
- **`powerCycle`** fails on OCPP-S (`unsupported_transport`) and while the power is already off (`already_powered_off`).
  The run goes on while the station is without power; its frames wait for the reboot like the station's own.
- **`presentToken`** is the control plane's `authorize`, nothing more: presenting a token to stop a running transaction,
  or as the second step of a start, is not modelled (the station does not do it on the control plane either).
- The web editor shows these steps with a label field only; their settings are written in the scenario JSON and kept
  when the step is edited.

### `connectionTrigger` notes

**Issue #240**: `connectionTrigger` parks the scenario until the charge
point's WebSocket reaches `event` (`"connected"` or `"disconnected"`).

- **Level-triggered**, like `statusTrigger`: if the connection is already in
  the target state when the node starts, it resolves immediately rather than
  waiting for a future transition.
- **Survives disconnect**: unlike every other wait node, `connectionTrigger`
  does **not** fail when the WebSocket drops — outlasting a disconnected span
  is the point. A node with `event: "connected"` that starts while
  disconnected — say, right after a `"disconnected"` wait resolved — parks
  across the disconnected span and resolves on the reconnect rather than
  erroring. Only the optional `timeout` (seconds; `0` / absent = wait
  forever) can end the wait early, with a timeout error.
- This node only _observes_ the connection state — it never causes a
  disconnect itself. Simulating network drops is out of scope here (see
  issue #239) — that is what [Network simulation](network-simulation.md) does.

### `$from` root `response` (schema 1.7)

`{ "$from": "response.payload.idTagInfo.status" }` reads the answer to the **latest `ocppCall` of the branch**,
so a scenario can branch on what the CSMS said:

| Path                                                       | Value                                                                |
| ---------------------------------------------------------- | -------------------------------------------------------------------- |
| `response.kind`                                            | `"result"` (CALLRESULT) or `"error"` (CALLERROR)                     |
| `response.action`, `response.messageId`                    | the action of the call and the id of its frame                       |
| `response.payload.<key>[.<key>…]`                          | the CALLRESULT payload (`kind: "result"` only; array items by index) |
| `response.errorCode`, `.errorDescription`, `.errorDetails` | the CALLERROR fields (`kind: "error"` only)                          |

- It is **branch-scoped, latest wins**, like `call`: a second `ocppCall` replaces it, parallel branches from Start
  each hold their own, and a branch that has had no answer yet fails the run when it reads one
  (`$from "response.kind" needs the answer to an ocppCall earlier in this branch`). Carry a value across a join or
  past the next call with `setState`.
- A path that names nothing fails the run, as on every root: `response.payload.…` on a CALLERROR, or
  `response.errorCode` on a CALLRESULT. Switch on `response.kind` first.
- It is read-only and whole-value, like all roots; nothing is derived. A call that fails the run (refused, no
  answer within 25 s) leaves no answer. A run resumed with `resumeFromNodeId` starts without one.
- The answer is the call's own, whether or not `applyResponse` let it change the station.

```json
{ "id": "auth", "type": "ocppCall", "data": { "action": "Authorize", "payload": { "idTag": "TAG-1" } } },
{ "id": "sw", "type": "switch",
  "data": { "value": { "$from": "response.payload.idTagInfo.status" }, "cases": ["Accepted", "Blocked"] } }
```

### `switch` `$match` cases (schema 1.7)

A `switch` case is normally a JSON constant compared by JSON equality. Schema 1.7 lets a case also be a
**matcher**: an object whose **only key is `"$match"`**. An object with other keys beside `$match` is still a
constant, so a 1.6 file means what it meant.

```json
{ "$match": { "in": ["Blocked", "Invalid", "Expired"] } }
{ "$match": { "gte": 20, "lt": 80 } }
{ "$match": { "exists": false } }
{ "$match": { "not": { "equals": "Charging" } } }
```

| Operator                           | Matches when the value…                                                                   |
| ---------------------------------- | ----------------------------------------------------------------------------------------- |
| `equals`                           | is JSON-equal to the argument (strict: `"30"` is not `30`)                                |
| `in`                               | is JSON-equal to one item of the array argument                                           |
| `gt` `gte` `lt` `lte`              | orders that way against the argument (a number or a string), see below                    |
| `exists`                           | is present (`true`, `null` counts) or missing (`false`)                                   |
| `startsWith` `endsWith` `includes` | is a string with that prefix, suffix or substring                                         |
| `not`                              | does not match the operators in its body (the same operators, one level: no nested `not`) |
| `minItems` `maxItems`              | is an array of at least / at most that many items (v1.14; a whole number ≥ 0)             |
| `minLength` `maxLength`            | is a string of at least / at most that many UTF-16 code units (v1.14; a whole number ≥ 0) |

- Several operators in one `$match` are **ANDed**. For OR put cases side by side, or use `in`. There is no
  `anyOf`, `allOf` or regular expression: a prefix test covers vendor keys and error codes.
- **Ordering**: two numbers compare numerically, two strings lexicographically (so ISO-8601 instants order
  correctly), and a string that is a canonical decimal number (`/^-?(0|[1-9]\d*)(\.\d+)?$/`) compares as that
  number, because OCPP carries Configuration and sampled values as strings. Any other pairing simply does not
  match. `equals`, `in` and bare constants never convert.
- **A missing value.** Everywhere else a `$from` that names nothing fails the run. In a `switch` `value` it
  instead goes to the first case that is exactly `{ "$match": { "exists": false } }`; with no such case the run
  fails as before (a root with nothing to read, such as `response` before any `ocppCall`, still fails). No other
  case matches a missing value: `{ "$match": { "not": { "exists": true } } }` or `{ "exists": false, "in": [...] }`
  match neither a missing value nor a present one.
- **Tolerant contract.** An unknown operator, an argument of the wrong type, an empty `$match` or a nested `not`
  never stops a file from loading; the `switch` that reaches it fails the run (`switch: cases[1]: $match: "in"
takes an array, got …`). `validateScenarioGraph` warns first: `unknownMatcher`, `badMatcherArgument`, and
  `unreachableCase` (a case identical to an earlier one, or after a matcher that matches every present value,
  `exists: true` or `not: { exists: false }`).
- A matcher answers yes or no; it never produces a value, so it stays inside [what the format will not
  do](#what-the-format-will-not-do). The editor shows a `$match` case as a short read-only chip (`in
Blocked|Invalid|Expired`, `≥ 80`, `missing`) and keeps it unchanged when you edit the rest; edit the operators in
  the JSON file for now. `export-k6` runs a `switch` like the simulator does, so matchers need no extra rule.

```json
{
  "id": "sw",
  "type": "switch",
  "data": {
    "value": { "$from": "response.payload.idTagInfo.status" },
    "cases": [
      "Accepted",
      { "$match": { "in": ["Blocked", "Invalid", "Expired"] } }
    ]
  }
}
```

### `ocppCall` notes

**Issue #389**: `ocppCall` sends an [expert OCPP call](expert-ocpp-calls.md) —
any station-initiated CALL of the station's OCPP-J version (`action`), with
`payload` as authored — and waits for the answer.

- A CALLRESULT is logged at `info`, a CALLERROR at `warn`, and the flow goes
  on either way: provoking a CALLERROR is a legitimate test step.
- A refused call — SOAP station, an action the station does not send, a
  schema-invalid `payload` without `skipValidation`, the OCPP 1.6 boot gate —
  or no answer within 25 s **fails the run**.
- `skipValidation: true` sends a schema-invalid `payload` for this node only;
  `applyResponse: true` lets the answer change the station's state (boot,
  transaction, authorization), which by default it does not.
- `withinMs` (v1.14) is the longest accepted time from the moment the CALL is written to the socket to the moment its answer
  arrives, in milliseconds. Time the call spends waiting in the station's queue behind an earlier CALL (the 1.6 one-CALL-in-flight
  rule) does not count. It is the longest accepted time: a later answer
  **fails the run** with the measured time, exactly `withinMs` passes, and a CALLERROR answer counts as an answer. Use it
  when lateness must stop the scenario; use a `response_time` assertion to judge it afterwards (with a severity). It is
  measured on the station clock — simulated time under a virtual clock, and real time under `--time-scale`. A `withinMs`
  that is not a non-negative number, or on a `messageType: "send"` (which is never answered), fails the run before
  anything is sent. No answer within 25 s still fails the run as before.
- Stopping the run while the call waits for its answer ends the run at once;
  the answer, or the call's failure, is then ignored.
- An OCPP 2.x IdToken in the `payload` without a `type` (`"idToken": { "idToken": "TAG-1" }`) is sent with the type of
  its token: `ISO14443` for a hexadecimal one, `Local` otherwise, as in a `transaction` node without `idTokenType`. So a
  token that the suite's profile replaces keeps a fitting type. A `type` that is there is sent as written, and with
  `skipValidation` nothing is filled in.
- The action is checked when the node runs, not by the schema: the same file
  can target 1.6 and 2.x stations only if the action exists on both.
- A `payload` that is not a JSON object (an array, `null`, a number, or text
  that does not parse) is saved as the text that was typed — never replaced by
  `{}` — and the editor flags it; the run then fails on that step.
- `notification` is not an alternative: in the simulator it knows only
  `Heartbeat` and `StatusNotification` (and reads only `payload.status` of the
  latter). `export-k6` runs them like the simulator.

**Issue #1096**: `messageType: "send"` sends an OCPP 2.1 SEND (RPC message type 6, e.g. `NotifyPeriodicEventStream`;
see [SEND messages](expert-ocpp-calls.md#send-messages-ocpp-21)) instead of a CALL. A SEND is unconfirmed, so the node
waits for nothing, records no `response` for `$from`, and `applyResponse` does not apply; the schema check and
`skipValidation` do. A station that is not 2.1 refuses it and fails the run, which an `export-k6` run (OCPP 1.6J only) does too.

### Controls on a parked wait

**Issue #240**: while a run is parked on a trigger wait (`remoteStartTrigger`,
`remoteStopTrigger`, `csmsCallTrigger`, `connectionTrigger`, `statusTrigger`,
`reservationTrigger`), an operator can act on the wait through the
`extend_scenario_wait` / `retry_scenario_wait` / `continue_scenario_wait`
[RPCs](control-plane.md#cp-command-methods), the MCP
`control_scenario_wait` tool, or the web console:

- **Extend** pushes the timeout back by N seconds. A wait without a timeout
  has nothing to extend (`invalid_params`). A later timeout error names the
  effective total, e.g. `Timeout waiting for remote start (90s)` for a 60 s
  node extended by 30 s.
- **Retry** withdraws the wait and arms it again with the node's full
  timeout. The node stays current; its start time restarts.
- **Continue** releases the wait as if it were satisfied, **without** the
  awaited event: nothing is captured from it. After a continued
  `remoteStartTrigger` the next Start Transaction uses its own `tagId` (or
  the charge point's idTag pool); after a continued `remoteStopTrigger` the
  Stop Transaction sends its own `stopReason`.

The executor owns the timeout of these nodes; `scenario_status` reports it as
`waitDeadlineAt` (epoch ms). A timeout still fails the run — nothing here
changes what an unattended run does — unless the node has a
[timeout edge](#timeout-edges-schema-18) (schema 1.8), which the run then
follows. The controls keep their meaning with one: Continue goes on along the
ordinary edge, an extended or retried wait takes the timeout edge only when
its new deadline passes. The auto-meter wait and `delay` are not
trigger waits and take no controls. With parallel branches the controls act on the most recently armed wait still parked; once it settles, the previous one is reachable again. While a wait is parked, `scenario_status` describes that one wait: `currentNodeId`, `currentNodeStartedAt` (restarted by a retry), `expectation` and `waitDeadlineAt` all belong to it, and so does the `timeout` a stop mid-wait records in the report.

Every control is recorded in the run report's `interventions` array, in
order: `{ kind, nodeId, at, seconds? }` (`at` in epoch ms, `seconds` for an
extension). It is informational — the verdict still comes from the
assertions alone, so a continued run can `PASS`.

### `externalLimit` notes

**Issue #931.** Sets (`action: "set"`) or clears (`action: "clear"`) an external electrical limit on the station: the
lease `electrical.limit.set` / `.clear` write ([External electrical limits](control-plane.md#external-electrical-limits-931)),
on the scenario's connector unless `connectorId` names another. `set` needs `source` and `maxPowerW` or `maxCurrentA`;
`ttlMs` defaults to 60 000. `clear` without `source` removes every source's limit on the connector. A request the
limit store refuses fails the run. The node returns at once. On OCPP 2.x, with
`SmartChargingCtrlr.ExternalControlSignalsEnabled` set (for example by a `configSet` step before it; the variable exists on a station with `chargerCapabilities.externalLimits`), the station
reports the limit: `NotifyChargingLimit`, `ClearedChargingLimit` and, during a transaction, `TransactionEvent`
`ChargingRateChanged` (K11-K13). The schema version is not raised by this node yet (see the PR of #931).

## Edge shape

```json
{ "id": "e1", "source": "start", "target": "boot-delay" }
```

`id`, `source`, `target` are required strings. xyflow adds further UI fields
(`sourceHandle`, `targetHandle`, `type`, `animated`, ...) which the schema
allows but does not require. `kind: "timeout"` (schema 1.8) makes the edge a
[timeout edge](#timeout-edges-schema-18) and `kind: "loop"` with a `loop` object
(schema 1.10) a [loop edge](#loop-edges-schema-110); without `kind`, or with any
other value, it is an ordinary edge (the schema enumerates `"timeout"` and
`"loop"` only, so another value is a schema warning, never a failure).

### Connection rules

The edge type does not say which nodes may connect; the rules below are what
`ScenarioExecutor` honours, written down in
[`scenarioConnectionRules.ts`](../../packages/core/src/scenario/scenarioConnectionRules.ts)
as `CONNECTION_RULES`, one entry per node type. The table is typed
(`ConnectionRuleTable`, keyed by every `ScenarioNodeType`), so a new node type
does not compile until it declares its rule. Where a run starts, where a
branch ends and which edge it takes next are stated once, in
[`scenarioGraph.ts`](../../packages/core/src/scenario/scenarioGraph.ts)
(`resolveOrigin`, `isTerminal`, `nextStep` / `successors`, and
`lowerScenario`, an in-memory index that is never persisted): the executor
walks the graph through it, and `validateScenarioGraph`
([`scenarioGraphValidator.ts`](../../packages/core/src/scenario/scenarioGraphValidator.ts))
reads the graph through the same functions, so the two cannot drift. The
checks are advisory like the schema: the web console's editor lists the
issues above the steps and never blocks Save.

Two kinds of rule are real. **How a node is left** (`out`):

| Node type                                               | `out`      | What the executor does                                                                                                                             |
| ------------------------------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start`                                                 | `parallel` | every outgoing edge becomes a branch, each with its own CALL slot                                                                                  |
| `parallel` ([schema 1.9](#parallel-and-join-schema-19)) | `fork`     | every outgoing edge becomes a branch with its own CALL slot; the node's branch waits for them at a `join` and goes on from it                      |
| `join` ([schema 1.9](#parallel-and-join-schema-19))     | `next`     | a branch a `parallel` started ends here; once the branches meet, the join runs once and the first edge is followed (else a plain step)             |
| `end`                                                   | `none`     | the branch stops; an edge out of it is never followed                                                                                              |
| `switch`, `choice` ([schema 1.6](#the-schema-16-nodes)) | `select`   | the node picks one `sourceHandle` (`case-N` / `default`, `option-N`) and only the edges with it are followed: several outgoing edges are the point |
| every other                                             | `next`     | the first edge to an existing node is followed; with more, the rest are ignored                                                                    |

Every row above counts ordinary edges only: a [timeout edge](#timeout-edges-schema-18) (`kind: "timeout"`,
schema 1.8) is never a next step, a Start branch or a `switch` / `choice` handle. It runs only out of a node whose
rule `waits` — the six trigger waits `remoteStartTrigger`, `remoteStopTrigger`, `statusTrigger`,
`reservationTrigger`, `csmsCallTrigger` and `connectionTrigger`, the nodes that park in `runTriggerWait` (`scenario/waits.ts`) — and only
when that wait's timeout expires (`timeoutStep` in `scenarioGraph.ts`). A [loop edge](#loop-edges-schema-110) (`kind: "loop"`, schema 1.10) is
likewise never a next step, a Start branch or a handle: it is followed out of its source after a round, and only by a
node whose `out` is `next` (`loopStep` in `scenarioGraph.ts`). A node's ordinary next edge is its first edge that is
neither a loop nor a timeout edge. The nodes that wait (`pauses` in `CONNECTION_RULES`) are `delay`, `meterValue`, `rawFrame`,
`ocppCall` and the six trigger waits; the `busyLoop` check reads that property.

**The CALL a branch holds** (`call`, [schema 1.5](#csmscalltrigger-replace-callresponse-from-and-usebehavior-schema-15)),
the one place where one node type must come before another on the path:

| Node                                                                                                        | `call`      | Needs                                                                                                                                                            |
| ----------------------------------------------------------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `csmsCallTrigger` with `behavior: replace`                                                                  | `takesOver` | nothing; the branch now holds a new, unanswered CALL                                                                                                             |
| `callResponse`                                                                                              | `answers`   | an unanswered CALL taken over earlier in the branch                                                                                                              |
| a `$from` on the `call` root in `ocppCall` `payload`, `switch` / `setState` `value` or `notify` `requestId` | `reads`     | a CALL taken over earlier in the branch, answered or not (a `$from` on `charger`, `connector`, `state` or `profile` reads the station or the run and needs none) |
| everything else                                                                                             | `none`      | —                                                                                                                                                                |

**The answer a branch holds** (`response`, [schema 1.7](#from-root-response-schema-17)) is tracked the same way,
independently of the CALL: an `ocppCall` _produces_ it (the latest answer replaces the earlier one), and a
`$from: "response.…"` in `ocppCall` `payload`, `callResponse` `payload`, `switch` / `setState` `value` or `notify`
`requestId` _reads_ it and fails the run on a path where no `ocppCall` came before in the branch. A branch from
Start begins without an answer; a path that reaches the node from another branch (a join) does not carry the
other branch's answer. `validateScenarioGraph` reports the read as `noResponseHeld` (error), advisory like the
others.

`validateScenarioGraph` reports `missingStart` (error: the run throws "No
start node found"), `multipleStart` (a Start other than the one the run starts
from: it starts nothing, and runs as an ordinary step, first edge only, only
if an edge reaches it), `edgeOutOfEnd`, `extraOutgoing` (a fork anywhere but
the Start the run starts from, and but a `select` node), `unpickableHandle` (an
edge out of a `switch` / `choice` whose `sourceHandle` the node never picks:
none, `case-N` beyond its cases, `option-N` beyond its options; the executor
always sets a handle and keeps only the edges with it, so such an edge never
runs), `duplicateHandle` (a later edge out of a `switch` / `choice` on a
handle an earlier edge already has, with `data.handle`: the executor takes
the first edge of the picked handle in file order, so the later ones never
run), `danglingEdge`, `unreachable` (no path from the Start the run starts
from; of a `select` node only the first edge of each handle it can pick
counts, so a node only a `duplicateHandle` edge leads to is unreachable), and, following the CALL along the edges the executor really takes (of a
`select` node, the first edge of each handle it can pick: `case-0` …
`case-<n-1>` and `default` for a switch with `n` cases, `option-0` …
`option-<n-1>` for a choice with `n` options):

- `noCallHeld` (error) — a `callResponse`, or a `$from` on the `call` root
  (`ocppCall` `payload`, `switch` / `setState` `value`, `notify` `requestId`), on a
  path whose branch holds no CALL: right after Start, after an `observe`
  trigger, or after a join from another branch. The run fails there.
- `callAlreadyAnswered` (error) — a second `callResponse` for one CALL. The run
  fails there.
- `callLeftOpen` (warning, on the trigger) — a `replace` trigger whose CALL its
  branch can end with, or drop by taking over another CALL, unanswered. The
  station then answers `InternalError` only when the run ends; silence on
  purpose is `callResponse` with `kind: "none"`.
- `unknownMatcher`, `badMatcherArgument`, `unreachableCase` (warnings, on a `switch`, with `data.handle` naming
  the `case-<n>`; not path-dependent) — see [`$match` cases](#switch-match-cases-schema-17).
- `statusChangeFieldIgnored` (warning, on a `statusChange` node, `data.fields`) — it carries `errorCode`, `info`,
  `vendorErrorCode` or `vendorId`, which that node never reads; see [`statusChange` ignores `errorCode`](#statuschange-ignores-errorcode).
- `edgeIntoStart` (warning) — an edge back into a Start that fans out. It is
  followed, but Start then runs as a step: the run goes on along its first
  edge only. Into a Start with one edge it is an ordinary loop.

and, for [timeout edges](#timeout-edges-schema-18) (schema 1.8):

- `timeoutEdgeOnNonWait` (warning, on the edge) — a timeout edge out of a node
  that is not a trigger wait, or out of one labelled "End": never followed.
- `timeoutEdgeNeverFires` (info, on the edge) — a timeout edge out of a wait
  whose `timeout` is `0` or absent: the wait never expires, so the edge never
  runs.
- `extraTimeoutEdge` (warning, on each but the first) — a wait with several
  timeout edges: only the first one to an existing node runs.
- `newerConstruct` (info, once, on the first timeout edge) — the file declares
  a `schemaVersion` below `1.8` and uses a timeout edge. A file without a
  `schemaVersion`, or with one that does not parse, is not reported. It runs
  the same either way; an older simulator would treat the edge as ordinary.

Reachability and the CALL analysis follow the timeout edge of a wait whose
timeout can expire, with the CALL state the wait was entered with.

and, for [`parallel` and `join`](#parallel-and-join-schema-19) (schema 1.9):

- `joinWithoutParallel` (warning) — a reachable `join` that no branch of a
  `parallel` meets at: it only ever runs as a plain step.
- `parallelWithoutJoin` (info) — a reachable `parallel` none of whose branches
  reaches a `join`: they just end, and nothing runs after the parallel.
- `newerConstruct` (info, once, on the first such node) — a `parallel` or
  `join` in a file that declares a `schemaVersion` below `1.9`.

The CALL analysis starts each branch of a `parallel` with no CALL, reports
`callLeftOpen` for a CALL open at the `parallel` or on arrival at a `join`,
and treats every `join` as a merge whose flow is reset (a `join` reached by a
branch no parallel started keeps its flow at run time: an accepted
approximation of an advisory check).

and, for [loop edges](#loop-edges-schema-110) (schema 1.10), all advisory:

- `loopEdgeIgnored` (warning, on the edge) — a loop edge out of an End, a `switch` / `choice` or the origin
  Start: never followed.
- `extraLoopEdge` (warning, on each but the first) — a node with several loop edges: only the first one to an
  existing node counts.
- `invalidLoop` (warning, on the edge, `data.problem`) — the `loop` object is malformed (see the
  [tolerant contract](#tolerant-contract)): the run fails when the loop's check is reached.
- `busyLoop` (warning, on the edge) — a loop edge without a `times` bound whose loop body (the header plus every
  node that reaches the source without passing through the header) has no node that waits. A plain back edge
  (no `kind`) is never reported.
- `loopWithoutExit` (info, on the edge) — a bounded loop edge whose source has no ordinary next edge: when a
  bound fires, the branch ends.
- `noCallHeld` / `noResponseHeld` (error, on the source with `edgeId` the loop edge) — `until.value` reads
  `call.…` / `response.…` where the branch holds no CALL / answer after the source ran.
- `newerConstruct` (info, once, on the first loop edge) — the file declares a `schemaVersion` below `1.10` and
  uses a loop edge. A file without a `schemaVersion`, or with one that does not parse, is not reported.
  Versions compare per part as numbers (`1.10` is above `1.9`). It runs the same either way; an older simulator
  would follow the edge as an ordinary one.

Reachability and the CALL analysis follow the loop edge out of its source, and the source's ordinary edge only
when the loop is bounded: an unbounded (or malformed) loop never exits, so what only the exit leads to is
`unreachable`.

Not constrained, because the executor needs nothing there: any step may follow
any step, including a wait (`*Trigger`) right after Start or after another
wait; loops and joins are allowed (Stop ends an endless loop); a CALL held
across a loop is fine as long as each pass answers it. An operator's
**Continue** on a parked `replace` trigger leaves the branch's CALL as it was;
the check does not model that manual escape. More generally, the CALL analysis
assumes a `replace` trigger always takes a CALL over, while at run time a
trigger that ends without one (it times out, which fails the run there; it is
continued or skipped; the run is stopped) takes nothing over, so a later
`callResponse` can still fail: an accepted false negative of an advisory check.

The executor still honours two legacy label tests, and the check mirrors them:
the run starts from the first node of type `start` **or labelled "Start"**, and
a node **labelled "End"** of any type ends its branch after it runs. Every
shipped template and every file in
[`docs/examples/scenarios/`](../examples/scenarios/) is clean (tested). Note
that a fork after a step, as the console's "+ Add parallel branch" builds when
the chain already has steps, is `extraOutgoing`: at run time only its first
branch runs.

#### Tolerant contract

The executor runs the shapes below without failing the run, and no validator
may turn them into a hard failure: they are diagnostics at most. Frozen by
[`ScenarioExecutor.permissive.test.ts`](../../packages/core/src/cp/application/scenario/__tests__/ScenarioExecutor.permissive.test.ts);
change the two together.

- An unknown node type: a `console.warn` ("Unknown node type: …"), then on
  along its first edge like any step. This is the executor's own behaviour on
  a graph it is handed in memory; a file or RPC load refuses such a node
  before it reaches the executor ([Status & scope](#status--scope)).
- An edge to a missing node: skipped, the next edge is tried; when every edge
  of a node points at a missing node the branch ends with a `console.warn`.
- An edge out of `end`: never followed.
- An edge back into `start`: followed, and `start` runs again as a step (on
  along its first edge only).
- A second `start`: starts nothing; the run starts from the first. Reached by
  an edge, it runs as an ordinary step (on along its first edge only).
- A `switch` / `choice` edge without a `sourceHandle`, or with one the node
  never picks (`case-N` beyond its cases, `option-N` beyond its options): never
  followed.
- Resuming (`resumeFromNodeId`) from an ordinary node runs every outgoing edge
  of it, each as its own branch; resuming from a `switch` / `choice` runs the
  node again (the picked handle is not persisted).
- A node labelled "Start" (when it comes first) or "End", of any type: acts as
  `start` / `end`.
- A `switch` or `choice` whose picked handle has no edge: the branch ends with
  an `info` log ("… chose "…", which has no edge; the branch ends").
- An edge with `kind: "timeout"` (schema 1.8) out of a node that is not a
  trigger wait, out of a wait without a timeout, or after the first one of a
  wait: never followed. A timeout edge to a missing node is skipped like any
  edge. Any other `kind` value: an ordinary edge.
- Loop edges (schema 1.10): any parseable `loop` loads and starts. A loop edge
  out of a node that does not leave by `next`, a second loop edge of a node, and a
  loop edge to a missing node are never followed. A malformed `loop` (not an object;
  `times` or `forSeconds` not a finite number of at least 0; `until` not an object
  or `until.cases` not an array; a bad case, as in a `switch`) fails the run only
  when that loop's check is reached, with a message naming the edge; a loop that is
  never reached never fails. Unknown keys in `loop` are ignored. An edge with a
  `loop` but no `kind: "loop"` is an ordinary edge and its `loop` is ignored.

The only graph shape that fails a run is one with nowhere to start: "No start
node found in scenario".

## Assertions & verdicts

An optional array of declarative pass/fail checks evaluated against the
run's captured OCPP transcript once a scenario finishes (see
`evaluateAssertions` in
[`ScenarioAssertions.ts`](../../packages/core/src/cp/application/verification/ScenarioAssertions.ts)).
A run is not finished when its last node returns: the executor first waits until every CALL the station sent
has been answered and the wire has been quiet for 250 ms (at most 2 s; skipped while the link is down and
cut short by a stop), so the frames that node caused (a fire-and-forget `dataTransfer`, the
StopTransaction.conf and status changes after a stop) are in the transcript the assertions read (#1077).
Each entry has `id` and `type` (one of `ocpp_sent`, `ocpp_received`,
`ocpp_absent`, `response_status`, `idtag_info_status`, `payload_match`,
`message_order`, `message_after`, `state_transition`, `no_unexpected`, `response_time`, `callresult_received`, `callerror_code`), plus
type-dependent fields (`action`, `direction`, `status`, `statuses`, `occurrence`,
`payload`, `of`, `targetStatus`, `actions`, `before`, `after`, `maxMs`, `node`, `errorCodes`, `warnCodes`, `onClosed`, `onNoAnswer`). `occurrence` is a 0-based index; on
`payload_match` it may also be `"any"` (v1.12): the assertion passes when any CALL of the action matches, or `"all"` (v1.14):
every CALL of the action must match (no such CALL fails, and the failure names the first CALL that does not match and its field).
`occurrence: "all"` is only valid on `response_time`, `payload_match` and `callresult_received` (the schema flags it elsewhere): on any other assertion type the assertion
fails with a reason saying so, instead of silently checking the first CALL.
`ocpp_sent` and `ocpp_received` pass when the CALL at that `occurrence` exists (default 0, the first). `ocpp_sent`,
`ocpp_received` and `ocpp_absent` read neither the payload nor the answer: a `payload` on them fails with a reason that
points to `payload_match` (it used to be ignored), and so does an `occurrence` on `ocpp_absent`.
`response_time` (v1.14) says how fast the CSMS answered: it takes `action`, `maxMs` and optionally `direction`
(default `sent`, the CALLs the station made) and `occurrence` (an index, `"any"` or `"all"`). It reads the capture times of
the CALL and of its answer (matched by `uniqueId`; if the same id is used by a later CALL in the same direction, an answer after
that later CALL belongs to it, and the earlier CALL counts as unanswered) in the transcript — not the time the assertion runs — and passes when
the answer came within `maxMs`; exactly `maxMs` passes. `"any"` passes when some CALL of the action was answered in time,
`"all"` when every one was. A CALLERROR is an answer and has a response time. A CALL nobody answered, an `action` that was
never called, a missing or negative `maxMs`, or a negative measured time (the answer stamped before its CALL: "cannot measure") fails.
A run with a `response_time` spec waits at its end for an outstanding CALL to be answered for up to the largest `maxMs` (plus a
quiet period), capped at 30 s, on real and `--time-scale` clocks, so a slow answer still within `maxMs` is not reported as missing; a
virtual clock cannot be waited on and keeps ending the run at once. Runs without such a spec wait exactly as before (at most 2 s). The result carries the measured time (`measuredMs`, and in `detail`: the
fastest answer for `"any"`, the slowest otherwise) and `frameRefs` of the CALL and answer frames. The times are wall time, as
the transcript's `ts`; on a run with a virtual clock they are the simulated time, so a scenario with a delayed fake CSMS
measures that delay. Combine with `severity: "warning"` to record a slow answer without failing the run.
`response_status` takes `status`, or `statuses` (v1.14, a non-empty list of strings, instead of `status`, not with it): it passes when the answer's status is any of them,
for an answer where the specification allows more than one (the DataTransfer templates, for a vendor id the CSMS does not know). A CALLERROR, no answer or a status outside the list fails. `idtag_info_status` takes `status` or `statuses` the same way (v1.14), for a test case that allows more than one authorization status (`cert201-authorize-invalid`: TC_C_02_CSMS accepts Invalid or Unknown).
`payload_match` reads the CALL by default. With `of: "response"` (v1.14) it matches `payload` against the CALLRESULT that
answered the CALL instead (paired by `uniqueId`), for answer fields the status assertions do not read: the `groupIdToken` or
`evseId` list of an `idTokenInfo`, a `totalCost`. `direction` (default `sent`: the station's CALL and the CSMS's answer;
`received` judges the station's own answer to a CSMS call) and `occurrence` (an index or `"any"`) still pick the CALL, and the
match is the same subset rule as for a CALL (extra keys ignored, arrays compared whole). A CALLERROR, no answer or no such
CALL fails. A failure names the first field that differs, as a path from the payload root, with the expected and the actual
value as the redacted transcript shows them, for example `answer to Authorize (uniqueId=…): field
idTokenInfo.groupIdToken.idToken: expected "G1", got "G2"`. `of: "call"` is the default; `of` on another assertion type,
or a value other than `call` and `response`, fails the assertion (the schema flags both).

```json
{
  "id": "group-token",
  "type": "payload_match",
  "action": "Authorize",
  "of": "response",
  "payload": { "idTokenInfo": { "groupIdToken": { "idToken": "GROUP-1" } } }
}
```

Before v1.14 the workaround was a `switch` on `{ "$from": "response.payload.<field>" }` after an `ocppCall`; it still works.
Since v1.14 a value inside a `payload_match` `payload` (either `of`) may be a [matcher](#switch-match-cases-schema-17)
instead of a constant: `{ "$match": { "maxItems": 4 } }` bounds an array, `{ "$match": { "in": ["Accepted", "Rejected"] } }`
allows several values, and `{ "$match": { "exists": false } }` requires a key to be absent. With `occurrence: "all"` this
checks a bound on every CALL, for example that the CSMS never asks for more variables in one GetVariables than the
station's `ItemsPerMessageGetVariables` (B06.FR.05; B05.FR.11 says the same for SetVariables):

```json
{
  "id": "items-per-message",
  "type": "payload_match",
  "action": "GetVariables",
  "direction": "received",
  "occurrence": "all",
  "payload": { "getVariableData": { "$match": { "maxItems": 4 } } }
}
```

A malformed matcher fails the assertion with the reason. The `csmsCallTrigger` payload condition takes `$match` matchers as well; a malformed matcher fails the node with the reason.
`callresult_received` (v1.14) passes when the `occurrence`-th CALL of `action` (direction default `sent`) was answered with a CALLRESULT; a
CALLERROR or no answer fails. It is for answers without a status to compare, a Heartbeat. `occurrence: "all"` passes when every CALL of the action was answered with a CALLRESULT (at least one must exist); the detail names the first CALL that got a CALLERROR or no answer. `"any"` is not supported.
`callerror_code` (v1.14, #1169) judges what the CSMS did with a bad message a `rawFrame` node (`node`) sent: `errorCodes` are the
CALLERROR codes that pass and the optional `warnCodes` pass with a warning. The sets are data of the template, so a reviewer changes them in
the JSON, and they are spelled as the version spells them (1.6 `FormationViolation` and `OccurenceConstraintViolation`; 2.x
`FormatViolation` and `OccurrenceConstraintViolation`). A CALLRESULT fails. A socket closed by the CSMS instead of an answer
(`onClosed`) and silence with the socket still open (`onNoAnswer`) are failures by default and a warning when the template says
`"warning"`; use that only where the specification leaves it open. A CALLERROR whose message id is not the frame's id passes only as a
warning; `"-1"` counts as the right id only for a frame whose id cannot be read (not valid JSON, OCPP-J 2.0.1 Part 4 4.2.3; OCPP-J 1.6 has no
such rule), for a frame with a readable id it is the wrong id. The detail of a case without an answer states the wait ("within 5000 ms"),
and names a CALLERROR with another id that arrived meanwhile. The result's severity is the one of the case that happened, so a warning case shows as a compatibility WARNING
(`WARN` in `suite run`) while a wrong code fails the run. `occurrence` is the Nth outcome of that node.
`idtag_info_status` reads `idTagInfo.status` (1.6) or `idTokenInfo.status` (2.x), and `state_transition` reads
the `status` (1.6) or `connectorStatus` (2.x) of the StatusNotification, so those two assertions hold on either version.
Three more types (v1.15) look past the frames: `station_state`, `message_interval` and `recovery_time`; see
[Station state, message intervals and recovery time](#station-state-message-intervals-and-recovery-time-schema-115).

**Connector scope.** Assertions read every frame of the station, whichever connector it is about. `ocpp_sent`, `ocpp_received`,
`ocpp_absent` and `state_transition` take an optional `connectorId` and/or `evseId` (2.x): only a CALL whose payload names that connector
(`connectorId`, or `evse.connectorId` on 2.x) or that EVSE (`evseId` or `evse.id`) counts, and a CALL that names none does not. Without them
the assertion stays station-wide, so a StatusNotification for connector 0 or for another connector satisfies `state_transition`; give
`connectorId` whenever several connectors (or several scenarios on one station) can report the status. Any other assertion type fails with
these fields instead of ignoring them.

```json
{
  "id": "a1",
  "type": "state_transition",
  "targetStatus": "Charging",
  "connectorId": 1
}
```

### Severity: conformance vs. compatibility

Each assertion optionally carries a `severity` field (`"failure"` or `"warning"`; default: `"failure"`):

- **`"failure"` (default)**: A normative OCPP conformance check. If it fails, the run's `conformanceVerdict` is `FAIL` and the overall scenario verdict fails.
- **`"warning"`**: A compatibility observation (e.g., an OCTT certification quirk): behavior that is legal per the OCPP specification but has been observed to trip a particular peer. If it fails, the run's `compatibilityVerdict` is `WARNING` and the run does **not** fail. Strict mode promotes such warnings to failures when either:
  - the scenario sets `strictCompatibility: true`, or
  - the run is started with `strict: true` (accepted by the `run_scenario`, `run_scenario_file`, and `run_scenario_template` RPCs; overrides the scenario-level setting). `run_scenario_file` and `run_scenario_template` suppress the connector's auto-start gate for their own load so that the run they start is the run the flag applies to (#314, #318).

The run report carries both axes alongside the overall `verdict`: `conformanceVerdict` (`PASS`/`FAIL`/`BLOCKED`/`SKIPPED`, from failure-severity assertions only) and `compatibilityVerdict` (`PASS`/`WARNING`/`FAIL`/`SKIPPED`, from warning-severity assertions only), plus the effective `strict` flag.

Each entry in the report's `assertions` array also carries `frameRefs` (#240): the `seq` (capture-order index) of the transcript frame(s) the assertion is about — the frame that satisfied it on pass, or the offending frame on failure (e.g. the unexpected CALL for `ocpp_absent`, the call and its response for `response_status`). Join `frameRefs` against the report's `transcript` entries (which share the same `seq`) to point a failed assertion straight at the relevant messages. It is omitted when no frame is relevant (a "never sent" miss, or a malformed spec).

**Example run report**:

```json
{
  "conformanceVerdict": "PASS",
  "compatibilityVerdict": "WARNING",
  "strict": false,
  "verdict": "PASS"
}
```

A scenario with no `assertions` produces a `SKIPPED` verdict and runs exactly as before, unless the run errored or was blocked (for example stopped while parked on a wait): then the overall verdict is `BLOCKED`, so the error is not hidden behind `SKIPPED`. The two axes stay `SKIPPED`.

### Station state, message intervals and recovery time (schema 1.15)

The other assertion types read OCPP frames only. These three judge what the station did: the power it
delivered under a CSMS limit, the spacing of its periodic messages, and how fast it was back after a fault. All three are
optional and change nothing for a scenario that does not use them.

**Clock and time base.** Every time is read in the time base of the transcript (the times `response_time` reads): the
station clock on a virtual clock, the wall clock otherwise. Durations in a spec and in a result are station-clock
milliseconds: on a `--time-scale` run a measured difference is multiplied by the scale, so `maxMs: 60000` means 60 s of
station time also at `--time-scale 60`. Measured durations are rounded to whole milliseconds; a bound itself passes.

**`station_state`** judges one quantity of the connector the scenario is bound to.

- `quantity`: Required. `acceptedW` (what the battery takes), `offeredW` (what the EVSE offers), `currentA`, `offeredCurrentA` (line currents), `scheduleLimitW` (the CSMS schedule limit, `null` when uncapped), `boundW` (the tighter of that limit and the charger cap, `null` when neither), `soc` (percent, `null` before the first tick), `activePhases`, `status` (the station's connector status, in the 1.6 names `Available`, `Preparing`, `Charging`, ... on every version), `limitedBy` (`schedule`, `charger`, `vehicle`, `suspended`, `none`), `energyWh` (the energy register). The numbers are the operating point's own values, as `$from connector.power.*` reads them, not the rounded MeterValues.
- `equals`: The value must be this. A number compares within `tolerance` when one is given, else exactly; a string or `null` compares exactly.
- `tolerance`: `{ "abs": n }` and/or `{ "pct": p }` around a numeric `equals`; the larger slack applies (`pct` is a percent of the absolute value of `equals`).
- `min`, `max`: Inclusive bounds; the value must be a number (`null` never passes). At least one of `equals`, `min`, `max` is required; all given ones must hold.
- `anchor`: Where time starts: `{ "action": "SetChargingProfile", "direction": "received", "occurrence": 0 }` (the capture time of that CALL; `direction` defaults to `sent`, `occurrence` to 0) or `{ "event": "power_restored" }` (see the events below). Absent: the start of the run.
- `afterMs`: Station-clock ms from the anchor to the instant (window `at`) or to the start of the window. Default 0.
- `window`: `at` (default): the value at that instant. `holds`: the value at the start of the window and every sample up to `durationMs` later pass. `reaches`: some value from the start of the window up to `durationMs` later passes; the result's `measuredMs` is the time it took.
- `durationMs`: Required for `holds` and `reaches`, not allowed for `at`.

What is sampled, and when: a run whose assertions include `station_state` samples the connector when it starts, on every
connector event that can change a sampled quantity (status, transaction, energy register tick, SoC, schedule limit,
charging profiles, EV settings, availability), every 1000 ms of station clock, and when it ends. The samples form a step
function: the value at a time is the latest sample taken at or before it. A run keeps at most 100 000 samples; past the
cap it stops sampling and treats the rest of the run like time after its end. Runs without a `station_state` assertion
take no samples and arm no timer.

A window the run did not cover is never a pass. When the instant, or the end of a `holds` window, lies after the end of
the run, the assertion fails with a detail that starts with `not evaluated:`; a `reaches` window that is still open
when the run ends fails the same way unless the value already passed. A value that breaks a `holds` bound inside the
part the run did cover fails as such. A missing anchor fails (`anchor not found: ...`), and so does a run that took no
samples (a runner that records none, such as the k6 export, which judges frames only).

```json
{
  "id": "limit-applied",
  "type": "station_state",
  "quantity": "acceptedW",
  "anchor": { "action": "SetChargingProfile", "direction": "received" },
  "window": "reaches",
  "durationMs": 2000,
  "max": 3700
}
```

**`message_interval`** takes `action`, `direction` (default `sent`), `minMs` and/or `maxMs`, `minCount` (default 2, at
least 2) and an optional `payload` that selects the CALLs that count, with the subset rule of `payload_match` (for example
`{ "eventType": "Updated", "triggerReason": "MeterValuePeriodic" }` on a TransactionEvent). It passes when at least
`minCount` such CALLs are in the transcript and every spacing between two consecutive ones lies within
[`minMs`, `maxMs`]. The spacing is measured over the whole run: a run with two transactions also measures the gap
between them, so narrow the CALLs with `payload` or keep such a run to one transaction. `measuredMs` is the widest
spacing on a pass and the offending one on a failure.

**`recovery_time`** takes `event`, `action`, `direction` (default `sent`), `maxMs` (required) and `minMs`. For each
`event` of the run, or only the `occurrence`-th one, it measures the time to the first CALL of `action` captured at or
after the event and before the next event of the same kind; every judged event must have one within the bounds. The
events are `connected` (every connection, the first included), `reconnected` (a connection after a disconnect seen in
this run), `disconnected`, `power_lost` and `power_restored`. No such event, or no such CALL before the next event or the
end of the run, fails. "After" is capture order: the station logs its first messages on a new socket (BootNotification)
before it announces the connection, so for `connected` and `reconnected` the frames captured since the preceding
`disconnected` belong to the new connection, and such a message counts as 0 ms. `measuredMs` is the slowest recovery.
Events are recorded only for runs whose assertions include `station_state`, `message_interval` or `recovery_time` (the
runtime is told so when the run starts); a runner that records none, such as the k6 export, which judges frames only,
fails `station_state` and `recovery_time` with a detail that starts with `not evaluated:` and measures
`message_interval` without a time scale.

Malformed specs (no `action`, an unknown `quantity` or `event`, `min` above `max`, a `tolerance` without a numeric
`equals`, a missing `durationMs`, a `minCount` below 2, ...) are flagged by the JSON Schema where it can express them,
logged as a warning when the run starts, and fail the assertion with the reason when it is judged. Each result of these
three types carries `evidence`, a line with the measured value and the bound, on a pass as on a failure, for example
`4 sent MeterValues CALL(s), spacing 10000 to 10500 ms; expected [9000, 11000] ms` or
`acceptedW = 3680 reached 500 ms after +0.000 s from received SetChargingProfile #0; expected <= 3700 within 2000 ms`.

### CSMS answers are checked (#1167)

Every run also judges what the CSMS sent back, once the run has ended and from the frames its transcript already holds
(the station's handling of an answer, its wire output and its timing are not touched, and a failure of the check never
breaks a run): each CALLRESULT against the response schema of the action of the CALL it answers (OCPP 1.6J, 2.0.1 and
2.1; an action with no bundled schema is not judged), and each CALLERROR against the frame rules: an error code the
version knows, and `errorDetails` that is a JSON object. The code lists are the version's own, so `FormationViolation`
and `OccurenceConstraintViolation` are 1.6 spellings and `FormatViolation` and `OccurrenceConstraintViolation` are 2.x
spellings; a CALLERROR that uses the other version's spelling is a violation and the entry says so. An answer whose CALL
is not in the transcript (sent before the run began) or whose id was already answered is counted in `unmatched` and not
judged; a CALL id reused before it was answered is matched to the newer CALL.

The report gains an additive `responseValidation` object (absent on older reports, on a scenario with
`validateCsmsResponses: false` and on 1.6S): `{ mode, checked, unmatched, violations[] }`. A violation is `{ kind
("schema" | "callerror_code" | "callerror_details"), action, uniqueId, callRef, frameRef, violation?, dialectCode?,
issues[], excerpt? }`; `callRef` and `frameRef` are `seq` values of the report's `transcript`, and `issues` and `excerpt`
are redacted like the transcript and capped.

What a violation does to the verdict is the run's `validateResponses` mode (an option of the CLI service's
`runScenario`; the JSON-Lines and RPC commands do not take it yet):

| Mode               | Effect                                                                                                                               |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `report` (default) | Listed in `responseValidation` only. Every verdict stays what it was before the check existed.                                       |
| `warning`          | Also a warning-severity assertion result `csms-response-schema` (`frameRefs` = the answers): `compatibilityVerdict` reads `WARNING`. |
| `failing`          | Also a failure-severity `csms-response-schema` result: the run `FAIL`s, also when it declares no assertions of its own.              |

### CSMS expectations (schema 1.12)

`csmsExpectations` is the machine-readable twin of a template's description: what the CSMS has to do for the scenario to
take its intended path. A CSMS test harness, an operator or an MCP client reads it instead of opening the graph.

```json
"csmsExpectations": {
  "calls": [
    { "action": "RemoteStartTransaction", "node": "trigger-remote-start",
      "example": { "connectorId": 1, "idTag": "CERT010" }, "expectedStatus": "Accepted" }
  ],
  "answers": [
    { "action": "Authorize", "when": { "idTag": "CERT023-INV" },
      "respond": { "idTagInfo": { "status": "Invalid" } } }
  ],
  "simulatorSteps": [{ "command": "ev_plug_in", "params": { "connector": 1 } }],
  "note": "free text"
}
```

- `calls` — the CSMS-initiated calls the scenario waits for, in order: `action`, the waiting `node`, an `example` payload
  that takes the intended path, the `expectedStatus` the charge point answers with, `optional` (the scenario has a timeout
  edge) and a `note`. An empty list means the scenario needs no CSMS-initiated call.
- `answers` — answers the CSMS must give to a call the charge point makes (an Authorize outcome, a DataTransfer status):
  `action`, a partial-match `when` on the request payload, and the `respond` payload. Anything else is answered the usual
  way (accepted).
- `tokens` — the role each id token of the scenario plays (`{"CERT023-INV": "invalid"}`; roles `valid`, `invalid`,
  `expired`, `blocked`, `list_a`, `list_b`, `list_c`). `suite run --profile` replaces a token by the profile's
  `id_tokens.<role>` when the profile has one, in the scenario, its assertions and the example payloads; without a
  profile entry the token stays. The runtime ignores it. A test requires every id token of a cert template to have a role.
- `simulatorSteps` — charge-point-side steps outside the CSMS that a status-triggered scenario waits for, as control-plane
  commands (`ev_plug_in`, `start_transaction`, …).
- Example payloads may hold the placeholders `<transactionId>` (the id of the running transaction), `<now+Ns>` (an ISO-8601 time N
  seconds ahead), `<uploadUrl>` and `<firmwareUrl>` (a URL the operator hosts). An OCPP 2.x IdToken without a `type` gets
  the type of its token (`ISO14443` when hexadecimal, else `Local`), after a profile has replaced the token; the bundled
  templates leave it out for that reason, and the template catalogue lists the examples with it. Everything else is
  literal.

The built-in templates all declare it, and `templateExpectations.bun.test.ts` drives each one from its declaration alone:
the run must end with every assertion passed. [`list_scenario_templates`](control-plane.md#cp-command-methods) returns it
with each template.

### OCTT strictness probe

The bundled `cert16-octt-strictness-probe` [template](../entities/scenario-templates.md) uses warning-severity `ocpp_absent` assertions for two CSMS behaviors that are valid per OCPP 1.6 but have been observed to break OCTT certification scenarios: an automatic `GetConfiguration` right after connect, and a `GetDiagnostics` during the sequence. By default such a run reports `OCPP conformance: PASS / compatibility: WARNING`; enable strict mode (`strictCompatibility: true` or per-run `strict: true`) to promote those warnings to failures when rehearsing for an official certification run.

## Validating a scenario file

```ts
import { validateScenarioSchema } from "../../packages/core/src/scenario/scenarioSchemaValidator";

const result = validateScenarioSchema(JSON.parse(fileContents));
if (!result.valid) {
  console.warn(result.errors); // advisory — do not reject on this
}
```

The simulator itself calls this at every import point (browser upload,
`--scenario` / `--scenario-template-file`, and the `load_scenario` /
`run_scenario_file` Socket.IO methods) and only ever warns — see [Status &
scope](#status--scope).

The hard gate is smaller and shared by the browser import
(`parseScenarioJSON`) and the daemon (`loadScenario`, `--watch` reloads):
`checkLoadableScenario` in
[`loadableScenario.ts`](../../packages/core/src/scenario/loadableScenario.ts)
rejects only a value that is not an object or lacks a non-empty string `id` or
`nodes` / `edges` arrays. Only a _missing_ value is filled in: a `name` that is
absent or `null` becomes the `id`, a `targetType` that is absent or `null`
becomes `"connector"`, each logged as an `info` diagnostic (by the daemon's
`--watch` reload too). A value that is present but wrong is never replaced:
a non-string `name`, a `targetType` other than `"chargePoint"` /
`"connector"`, and an `id` the daemon cannot address (blank once trimmed, or
too long) are refused by the daemon with the messages it always gave
(`scenario "targetType" must be one of "chargePoint" | "connector"`, …) and
loaded as written by the browser, with a warning. The `load_scenario` method's inline `scenario`
object is still checked by its wire schema, which requires `name` and
`targetType`.

### Checks before a run

Loading stays permissive, so the editor can open a scenario that is not
finished. A run is checked when it starts, by `preflightScenario`
([`scenarioPreflight.ts`](../../packages/core/src/cp/application/scenario/scenarioPreflight.ts)),
in the daemon (every `run_scenario*` method, `scenario run`, `suite run`,
auto-start triggers), in the k6 host and in `export-k6`:

- Refused, with `scenario "<id>" cannot run: …`: a graph diagnostic of
  severity `error` from `validateScenarioGraph` (the same list the editor
  shows: no START, a `callResponse` or a `$from` on a path that holds no
  CALL or answer, …), two nodes with one id, two assertions with one id or one
  without an id, `assertions` that is not a list, and an assertion the
  evaluator would fail without reading a frame (an unknown `type`, a field its
  type requires missing, such as `state_transition` without `targetStatus`).
  Before, these surfaced as a FAIL at the end of the run that read like a CSMS
  problem, or not at all.
- Printed and run: graph diagnostics of severity `warning` (a second edge that
  never runs, an unreachable node, …). For k6, `export-k6` prints them, not
  every simulated charger.

The JSON schema check above stays advisory. Browser local mode does not run
the check yet; the editor shows the graph diagnostics while the scenario is
drawn.

## Re-reading a scenario file (`--watch`)

A scenario file is read once, at load, and the in-memory definition is
authoritative from then on. A daemon started with
[`--watch`](../entities/daemon.md#file-hot-reload) (#314) also re-reads the file
a scenario was loaded from — via `--scenario`, `--scenario-template-file`,
`load_scenario { file }` or `run_scenario_file` — when it changes on disk, so
editing a graph by hand does not mean recreating the charge point. Five rules,
all of them contracts:

- The reload is **debounced** and a file whose bytes did not change is not a
  reload.
- A file that no longer parses is **rejected**: the previous good definition
  stays loaded, and nothing is half-applied.
- The reload **never mutates a connector mid-session**. With an open
  transaction, or with a run of that scenario in flight, the new definition is
  _held_ and installed when the session ends — an in-flight run always finishes
  on the graph it started with. Held, never dropped: the definition lands when
  the transaction is actually cleared, when the run's cleanup completes
  (including a run that simply reaches the end of its graph), or when a
  `cp.update` rebuilds the charge point out from under the session. "Cleared",
  not "announced": the `transaction_stopped` event fires before the transaction
  is dropped, so a reload released on it would still see the connector busy —
  which is why this holds with `set_auto_reset_to_available` off too.
- The reloaded definition keeps **the scenario id it was loaded under**, even if
  the file's own `id` was edited. Honouring a changed id would load a second
  scenario and leave the first one running on the old graph.
- A scenario that is **removed, or replaced** — by an inline `load_scenario`
  under the same id, or by a `scenario.definitions.replace` upload from the
  console — stops being watched, and an edit to the abandoned file never
  re-creates it or overwrites the replacement. The file is only authoritative
  for as long as the scenario it was loaded as is still the one on the
  connector.

Reloading replaces the definition; it does not itself start a run. It does go
through the ordinary auto-start gate, though, so a reloaded scenario whose
trigger already matches the connector's current state — a `connect` trigger on
an already-connected charge point, for instance — **may start immediately** on
the new graph. Anything else is run explicitly, as before.

## Template instances

Loading a built-in template does not hand you the template file: it produces an
_instance_ with its own `id` and a `templateId` field naming what it came from.
In the browser the id is unique per load
(`<templateId>-<cpId>-c<connectorId>-<timestamp>-<suffix>`), so two loads of
the same template are independent scenarios and editing one never touches the
other.

On the **daemon**, instantiating a template is idempotent per
(template, connector): the instance id is stable, `<templateId>-c<connectorId>`
(#338), so loading the template again replaces the earlier instance under the
same key, and discards its run if one is in flight. Without that, every pod
restart and every `run_scenario_template` left one more copy behind in
`--state-db` forever. A different template on the same connector, or the same
template on another connector, is untouched. An instance an older build
persisted under the clock-suffixed id above is recorded as such by the schema
v19 migration and removed on the first boot whose `--scenario-template`
installs its successor on that connector, or when the same template is loaded
on that connector at run time (`load_scenario_template`,
`run_scenario_template`), so it never runs beside the stable instance. A `--scenario-template` instance from a
configuration no longer in force is removed at boot — see
[Daemon → File hot-reload](../entities/daemon.md#file-hot-reload).

## Charging curve (v1.2)

`evSettings` describes an EV's _electrical_ behaviour as well as its battery
(#301). Every field is optional and absence keeps the pre-1.2 behaviour: flat
acceptance at `maxChargingPowerKw`, 230 V, single phase.

`evSettings.vehicleBehavior` (#835) is the one field that is not electrical: a
preset id or a policy that says when the vehicle asks for energy ([Vehicle
behavior](vehicle-behavior.md)). A scenario that sets it selects a reusable
behavior instead of reproducing every pause and resume with `statusChange`
nodes; absent keeps the historical behavior.

| Field           | Meaning                                                                            |
| --------------- | ---------------------------------------------------------------------------------- |
| `chargingCurve` | `{ socPercent, powerFraction }[]` — piecewise-linear power acceptance against SoC. |
| `currentType`   | `AC` or `DC`. DC has no reactive component.                                        |
| `phases`        | `1` (default) or `3`, AC only.                                                     |
| `voltageV`      | **Phase-to-neutral** volts. Default 230; see below for a non-positive value.       |
| `powerFactor`   | cos φ, AC only. Range `(0, 1]`; default 1.                                         |
| `attribution`   | Credit for imported data (#458); informational, changes nothing at run time.       |

`evSettings.bidirectional` (`{ maxDischargePowerKw, minSocPercent? }`, #1159)
lets the vehicle give energy back under an OCPP 2.1 discharge setpoint, on a
bidirectional connector; absent, the vehicle only charges
([Bidirectional charging](bidirectional-charging.md)).

The console can fill these fields from a saved
[vehicle profile](vehicle-profiles.md) (#458). The values are copied in, so the
scenario refers to no profile and runs without the catalog it came from; the
sources' credit comes with them in `attribution`, so an export carries it. A
preset picked afterwards writes a flat curve and an empty attribution (both
`[]`) and leaves the electrical fields empty ([Replacing a vehicle](vehicle-profiles.md#replacing-a-vehicle)).
An absent field still inherits the connector's value; the schema stays at its
current version, as `attribution` is an optional addition.

`chargingCurve` is normalized at every boundary it can enter through (sorted
by `socPercent`, points outside `0-100` / `0-1` dropped) — a scenario file may
list points in any order, and interpolation can otherwise assume a monotone
axis. "Every boundary" includes the **upload** path, not only the domain:
`Connector`'s `evSettings` setter protects what the simulator runs on, but a
scenario uploaded through the editor or the scenario library is written to
storage — and re-exported from it — without passing that setter, so the
normalization also runs where an upload is retargeted to its connector, the
one function both upload paths share. A curve is clamped to its first and last point rather than
extrapolated: a curve that starts at 20% says nothing about 10%, and inventing
a number there would be worse than admitting it.

**A curve may repeat a SoC to step, and at that SoC the last point wins.**
Two points at the same `socPercent` describe a vertical step: the earlier one
ends the ramp into it, the later one begins the run after it. Evaluated
exactly on the step, the value _after_ it is the answer — so a curve dropping
to `powerFraction: 0` at 50% pauses a battery sitting exactly at 50%, rather
than holding it at full power. The same rule applies at either end of a curve.

**A malformed `chargingCurve` is discarded, never thrown on.** A value that is
not an array, or whose entries are not objects with numeric `socPercent` and
`powerFraction`, is dropped exactly like a point that fails the range checks;
the result is an empty curve, which is flat acceptance at
`maxChargingPowerKw` — the same as no curve at all. That disposition matters
because such a value really does arrive: `packages/contracts/src/methods.ts` types
`evSettings` as an opaque object and validates none of its fields, so
`set_ev_settings` accepts anything, and schema validation of a scenario file
is [advisory](#status--scope) — the file loads past the warning. The guard
runs on the connector's `evSettings` setter (and so on the scenario/RPC
override path), where the stored browser default is read out of `localStorage`
— which both seeds the connector-domain override a fresh connector reads
before that setter ever runs _and_ fills the Settings page's own editor state,
so one guarded load serves both — and at the editor's import/hydration points.
Neither a meter tick nor either settings panel can be handed a curve it cannot
walk.

**Current is derived by type, not by one shared formula.** DC is `I = P / V`;
AC is `I = P / (V × phases × cos φ)`. Applying `powerFactor` to DC would report
a current the hardware could not draw — `Power.Factor` itself always reports
`1` on DC for the same reason, regardless of a configured `powerFactor`, and
the configured value on AC (default `1`), so it never disagrees with the
current derived from it in the same MeterValue.

**An amp-based charging profile is not violated by the report.** A
`ChargingRateUnit=A` period limit is converted to watts to cap the session,
and that wattage is converted back to the reported `Current.Import`. When the
connector declares an electrical model — any of `currentType`, `phases`,
`voltageV`, `powerFactor` — both halves use the same numbers, so a binding
amp limit is reported back as that amperage, and **never above it**. The
printed value carries that guarantee too: `Current.Import` is reported to one
decimal and `Power.Active.Import` to a whole watt, and rounding to nearest
rounds _up_, so a binding 16.06 A limit derived 16.06 A and then sent
`"16.1"`. A sample whose value a profile bounds is rounded **down** instead —
but only when rounding to nearest would cross the bound, never as a blanket
change of rounding mode, because flooring every sample would move
`22000 / 230 = 95.652…` from `"95.7"` to `"95.6"` and break the byte-identity
the pre-v1.2 path relies on. Under-reporting by less than one printed digit is
a rounding artefact; over-reporting is a profile violation, so that is the
half that holds. It applies to `Current.Import`, `Current.Offered`,
`Power.Active.Import` and `Power.Offered`, and to a per-phase leg against its
own third of the cap. `Voltage`, `Power.Factor`, `SoC` and the energy register
are not bounded by a charging profile and are printed unchanged.
Without that, the two halves disagreed: a 3-phase 10 A profile on a
`powerFactor: 0.5` connector resolved to `10 × 230 × 3 = 6900 W` and reported
`6900 / (230 × 3 × 0.5) = 20 A`, twice the limit. Both halves also divide by
the **phases actually in use**, not by the connector's wiring: a 10 A
single-phase profile caps a 3-phase connector at 2300 W, and dividing that
across three conductors reported 3.3 A for a line genuinely carrying 10.
`EVSettings.phases` is read in exactly one place in the domain — the helper
that resolves the active count — and neither conversion infers a phase count
of its own, so the wiring cannot stand in for the phases in use by accident. The phase count used is `min(connector phases, the period's
numberPhases)` — a profile cannot give a single-phase connector three phases
to draw on, and a CSMS restricting a 3-phase connector to one phase lowers the
cap. Any **positive** integer `numberPhases` counts, not only 1 and 3: OCPP
permits 2, so treating 2 as "absent" would cap the same profile at ×2 in one
half and ×3 in the other. Anything else — **zero**, fractional, negative,
non-finite, smuggled past the types by raw RPC — states no restriction that
can be honoured and falls back to the connector's own phase count, in every
branch of the conversion. Zero deserves naming: it looks legal, because the
bundled OCPP schemas ask only for an integer and the profile handlers do not
reject it, but a station cannot deliver on zero phases and taking it literally
divides by zero — the active count would be 0, and a positive `W`-based limit
would report `Current.Import` as `Infinity`, or `null` once serialised on
2.x. It is also not how OCPP expresses a pause; that is `limit: 0`. The
resolved active phase count is therefore never below 1, which is what makes
the current derivation's divisor safe. Its two companions are guarded the same
way: a `voltageV` that is not positive and finite reads as 230, and a
`powerFactor` outside `(0, 1]` reads as unity, so no divisor in the electrical
model can reach zero from an accepted input. This guarantee is about connectors that describe their electrics.
`GetCompositeSchedule` is deliberately outside it: that response restates the
CSMS's own profiles rather than metering a connector, so it never reads the
connector's electrical fields. On 1.6 (JSON and SOAP), 2.0.1 and 2.1 it
restates the cap metering applies at the 230 V reference (#323). Every
profile converts on the joint phase count — the tightest `numberPhases`
across the Tx-layer profile and the `ChargePointMaxProfile`, 3 when neither
states a positive integer — and the lower wattage wins each period. Asked in
the winning profile's own unit, the limit comes back verbatim (a negative
limit reads 0); asked in the other unit, it converts at 230 V on the joint
count and is rounded down to a multiple of 0.1 — the step the 1.6
`GetCompositeScheduleResponse` schema requires, applied on 2.0.1 and 2.1 too —
so it never announces more than the profiles allow (#524): a
3000 W / 1-phase `ChargePointMaxProfile` asked in A reads 13 A, not
13.04… A, and 6.123 A on one phase asked in W reads 1408.2 W. A limit
returned in its own unit is never rounded. `numberPhases` is the joint count, emitted only when a profile states
one (none is invented). So a single 6 A profile on `numberPhases: 1` reads
6 A or 1380 W on one phase, and a 10 A / 3-phase `TxProfile` under a
3000 W / 1-phase `ChargePointMaxProfile` reads 10 A or 2300 W on one phase,
the cap the meter enforces. Consecutive periods merge only when they restate
the same limit, unit and `numberPhases`, so 6 A / 3 phases followed by
18 A / 1 phase stays two periods though both are 4140 W.

**One operating point per sample (#327).** `Connector.operatingPoint()` is the
only resolver: a pure function that reads the schedule limit, active phase
count, battery acceptance, EVSE offer, line currents, voltage, power factor and
SoC once, from one instant, out of seven named input terms (`at`, `schedule`,
`vehicle`, `session`, `charger`, `fault`, `meter`; `OperatingPointInputs`). The energy register
(`MeterValueScheduler`) accumulates against the point's `accumulationCapW` and
`MeterValueBuilder` only formats the rest, so the samples of a MeterValue
describe one instant. The resolution (`OperatingPoint.ts`) imports nothing from
the transport layer or `ocpp/`. Readers (the console, `reportedActivePowerW`,
the behavior snapshot `ctx.connector(id).power`) call `operatingPoint()` and
need no bookkeeping. A schedule crossing (`scheduleLimitChange`) is announced
by the two tick owners instead: the register tick and the code that sends a
sample set (`Connector.announceScheduleCrossingNow()`, called after the read).

The register and `Power.Active.Import` agree **only for a connector with a
charging curve and a `maxChargingPowerKw`**: there `accumulationCapW` is the
accepted power, so one tick adds exactly what the sample reports. Without a
curve (or without a finite `maxChargingPowerKw`) the register follows its own
increment or bezier trajectory under the schedule limit alone, and
`Power.Active.Import` is the vehicle ceiling under that limit, or 0 when
neither is known. `accumulationCapW` is the upper bound on one tick's register
delta, not a cap on acceptance, and three invariants are pinned by test:

| State                                  | `accumulationCapW`                                                                 |
| -------------------------------------- | ---------------------------------------------------------------------------------- |
| curve and finite `maxChargingPowerKw`  | `acceptedW`                                                                        |
| no curve, or no finite vehicle ceiling | `boundW`: the schedule limit narrowed by the charger cap (`Infinity` with neither) |
| energy offer suspended (`SuspendedEV`) | 0                                                                                  |

Outside `Charging` the bound is the same as when charging (the scheduler ticks
through `SuspendedEVSE`; whether it ticks at all is not the point's decision),
whereas `acceptedW` is 0. The point also carries `limitedBy`
(`schedule`, `charger`, `vehicle`, `suspended`, `none`), a diagnostic that never
reaches the wire.

**The charger cap (#327).** `chargerCapabilities` (`cp.create` parameter, a
blueprint's `params`, `charge_points.charger_capabilities`) declares per
connector what the hardware delivers, in watts (`maxDeliveryPowerW`). It is the
third operand of the one narrowing, `boundW = min(schedule limit, charger cap)`,
and `boundW` is what acceptance, the offer, **both** `accumulationCapW` branches
and the rounding bound of every sample read, so the cap narrows the energy
register, `Power.Active.Import`, `Power.Offered` and `Current.Import` together
and none of them can contradict another. A connector the capability does not
list has no cap and resolves byte for byte as before. It is not the vehicle's
`maxChargingPowerKw` (what the EV accepts) and not a charging profile (what the
CSMS allows); the aggregate of a station is modelled only when
`chargerCapabilities.powerSharing` asks for it ([Power sharing](power-sharing.md),
#608): the connector's share is a `stationShareW` term that narrows the cap, so
without it connectors are never clamped to a sum. `GetCompositeSchedule`
restates the CSMS profiles, not hardware, and is unaffected. When the schedule
and the cap are equal `limitedBy` names the schedule, the term an operator can
change at run time.

**The vehicle's demand (#835).** A `demand` input (`DemandTerm.requestedW`)
carries what the [vehicle behavior](vehicle-behavior.md) asks for now. It caps the
acceptance after the curve (`acceptedW`, both `accumulationCapW` branches and the
rounding ceiling) and nothing else: the offer, the schedule limit and the charger
cap are not moved by it, so a demand can lower delivered power but never raise
it. No `demand` (no behavior set) resolves byte for byte as before; a demand of
0 accepts nothing and keeps the offer. The point also carries `demandW`,
`conversionEfficiency` and `inputW` (the AC input power, `acceptedW / efficiency`
for a DC vehicle with a configured efficiency).

**Meter realism (#614–#617).** A seventh input, `meter` (`MeterTerm`), carries the
opt-in [meter realism](meter-realism.md) of the connector: seeded voltage, power
and current fluctuation, a power ramp-up, independent per-phase quantities and an
export term are resolved in `resolveOperatingPoint` (new fields `deliveryFactor`,
`exportW`, `exportCurrentA`, `phaseDetail`), so the builder still only formats.
`{}` (nothing configured) resolves byte for byte as before.

**`Power.Offered` is gated on the EVSE energizing the connector.** `offeredW` is
non-zero for a running transaction in `Charging` **or `SuspendedEV`** and 0 in
`SuspendedEVSE`, `Preparing`, `Finishing` and every state outside a session. In
`SuspendedEV` the EVSE still offers energy and the vehicle takes none (OCPP 1.6
§7.7 `SuspendedEV`; 2.0.1 `ChargingStateEnumType`), and `Power.Offered` is the
maximum power offered to the EV (1.6 §7.31 Measurand; 2.0.1 Part 2 §3.50
MeasurandEnumType), so it reads the offer there while `Power.Active.Import`
reads 0. `SuspendedEVSE` withholds energy, so it offers nothing. Before #327 the
offer was gated on `Charging` alone and read 0 in `SuspendedEV`.

**A session's opening and target SoC come from its `SessionIntent` (#327).**
`resolveSessionIntent()` (`SessionIntent.ts`) is the one place that decides
them: the transaction's own `initialSoc` / `targetSoc`, else the connector's EV
settings default. The SoC-from-register derivation, its inverse, the curve's
opening SoC and the target-SoC auto-stop all read it, so they cannot disagree
about the session. A target is session intent, not a car property:
`EVSettings.targetSoc` stays as the default a session copies. The writers of
the session's own values are the `startTransaction` options `targetSoc` and
`stopAtTarget` (`Transaction.targetSoc` / `Transaction.stopAtTarget`, persisted
with the transaction in `connector_runtime.transaction_json`, so a restart
keeps them without a migration) and its `initialSoc` argument. Today the one
caller is auto-traffic's [`sessionModel: "intent"`](control-plane.md#background-traffic);
`stopAtTarget` on the transaction wins over the connector's `stopAtTargetSoc`.

**Known limitation, not a guarantee: a connector declaring none of the four
electrical fields keeps the pre-1.2 mismatch.** It converts an amp limit with
`A × 230 V × numberPhases` (OCPP §7.21's default of 3 when the period names
none) and derives the current back at one phase, so a 10 A profile caps at
6900 W and reports 30 A. That is the same contradiction the rule above
removes, and it is wrong in the same way — it is preserved only because every
scenario written before v1.2 has no electrical fields, and changing it would
change their MeterValues. The byte-identity of that path is the guarantee; the
30 A is a defect inside it, recorded here so that correcting it later is
recognised as a deliberate behaviour change rather than mistaken for a
regression. Declaring any one of `currentType`, `phases`, `voltageV` or
`powerFactor` opts a connector into the corrected conversion today.

**A `Voltage` sample names the volts that produced `Current.Import`.** A
`voltageV` of zero, negative or non-finite is out of contract and is treated
as 230 V in the current derivation; the sample reports that 230, not the
configured number. Reporting the raw value put two numbers in one MeterValue
that could not both be true — `Voltage = 0` beside a current divided by 230 —
which is the same defect the `Power.Factor` rule below fixes, and gets the
same answer: report what was used, so the substitution is on the wire rather
than silent.

**A `Power.Factor` of unity is written `1.0`.** That is the literal every
pre-1.2 connector put on the wire, and settings with no electrical fields must
produce byte-identical MeterValues — a promise about the strings, since a
raw-payload or snapshot consumer compares text, not parsed numbers. Every
unconfigured connector resolves to unity (no `powerFactor`, or DC, or a value
outside `(0, 1]`), so all of them keep `"1.0"`. A configured non-unity value is
still reported exactly, which is what the rule below is for.

**A `Power.Factor` sample is never rounded.** It names the exact number that
produced `Current.Import` in the same message, so `powerFactor: 0.004` reports
`0.004`, not `0.00`. Rounding the sample to two decimals while deriving the
current from the full value made a single MeterValue contradict itself, and
rounding the derivation to match would divide by zero.

**`powerFactor: 0` is out of range, and the substitution for it is visible.**
cos φ = 0 means no real power flows, so `I = P / (V × phases × cos φ)` has no
finite answer. `packages/core/schema/scenario.schema.json` gives `powerFactor` an
`exclusiveMinimum` of 0, so every load path warns about a 0 — schema
validation here is [advisory](#status--scope), so the file still loads — and
neither browser panel can produce one: both clamp to `0.01`, the smallest
value their `step` expresses. A value outside `(0, 1]` therefore still
reaches the domain, from a file loaded past the warning or from raw RPC,
which validates no `evSettings` field at all. There it is treated as unity,
and the reported `Power.Factor` sample names that `1` — so the substitution
is on the wire rather than silent. What changed is that it is no longer
_accepted_ anywhere and then quietly reinterpreted.

**The curve lowers demand and never raises it, for both the reported sample
and the register it feeds.** Effective power is `min(curve-derived power,
ChargingScheduleResolver limit)`, so an active `SetChargingProfile` always
wins — a curve cannot let a session draw above a limit the CSMS set. With a
curve configured, the energy register and derived SoC accumulate at that same
effective power, not just `Power.Active.Import` — a `powerFraction: 0` point
stops delivery outright rather than only zeroing the reported number.
Without a curve, accumulation is unchanged from before v1.2: the
increment/bezier trajectory a scenario configures is its own contract,
independent of `maxChargingPowerKw`, and only the charging-profile limit caps
it. That trajectory describes the energy delivered **in the session**, and is
shifted so that its **own first point** lands on whatever the register already
reads when the session starts — `Energy.Active.Import.Register` is cumulative
for the life of the connector, `StartTransaction` records `meterStart` as
whatever it already reads, and nothing ever resets it. So the register never
moves backwards between sessions, and a curve whose maximum is below the
current register still delivers.

The shift is by the curve's own starting ordinate, not by the register alone.
A curve may legitimately begin above zero — only _negative_ and _descending_
ordinates are forbidden (below), and the curve editor's number inputs carry no
`min`, so it can still write one — and adding the register to such a curve
would deliver
twice what it describes: a connector at 50 kWh running a 50→60 kWh curve would
jump to 100 kWh. What a curve fixes is the **shape** of a session's delivery;
where its ordinates start says nothing about where the register is. The two
readings coincide for a zero-based curve, which is every curve written so
far.

**A tapering curve slows the energy register; it never freezes it, and it
never decreases it.** `curvePoint.value` is _cumulative_ energy delivered in
the session, in kWh, and the auto-meter assigns it to the register outright
rather than adding a delta, so a trajectory that descends over elapsed time
drove `Energy.Active.Import.Register` backwards, below `meterStart`, and a
`meterStop` below `meterStart` is a protocol violation a strict CSMS rejects
(issue #332). The scheduler's own `Math.max(delivered, …)` never caught it: that
clamp lives inside the branch that applies a charging-profile cap, so it ran
only while a profile was in force — the _unusual_ case. The rule is therefore
stated where both runtimes can see it: `curvePoint.value` carries
`minimum: 0` in [`packages/core/schema/scenario.schema.json`](../../packages/core/schema/scenario.schema.json),
and the ordering rule — which JSON Schema cannot express — is checked
alongside it by `validateScenarioSchema`.

**An out-of-contract curve is normalized on load, not rejected.** Schema
validation is advisory by design — no scenario file, including one authored
before a rule existed, is ever refused for a schema mismatch — so a descending
curve keeps loading and every load path logs the warning it already logged for
any other mismatch, naming the offending point:
`/nodes/1/data/curvePoints/2/value must be >= 5, the value already delivered at
an earlier time`. At runtime `normalizeCurvePoints` sorts the curve by time,
raises every ordinate to the running maximum (floor 0) and discards entries
that are not `{ time, value }` pairs of finite numbers, logging one line per
correction on the connector's own logger. A corrected point keeps every other
field it carried — `curvePoint` is `additionalProperties: true`, so a point may
hold metadata, and a read-back must not lose it from the corrected points only. The register then **plateaus** where
the curve descends: energy already delivered is never un-delivered. The
correction clamps rather than drops, so the curve's time span — which
`autoCalculateInterval` divides into a tick interval, and which the auto-meter
reads as its stop condition — survives intact.

That normalization sits on `Connector`'s `autoMeterValueConfig` setter, the
one boundary every path that can configure an auto-meter funnels through:
the browser panels, the CLI's own service, and the control plane's
[`set_auto_meter_config`](control-plane.md#cp-command-methods), whose payload schema
validates no field of the config at all. The stored _and emitted_ config is
the normalized one, so a read-back and a subscribed UI both see the trajectory
the scheduler will actually run. A curve already within contract is returned by
identity and fires no change event.

**A malformed `curvePoints` is discarded, never thrown on** — the same
disposition `chargingCurve` has, and for the same reason: `set_auto_meter_config`
validates no field of the config it is handed, so a value that is not an array
at all, or an array of nulls, strings, or objects missing `time` or `value`,
genuinely reaches the normalizer. Every such entry is dropped and the result is
an empty curve, which the scheduler reads as a register that holds still. What
must not happen is a _throw_: a value the connector previously accepted in
silence — `""`, `{ length: 0 }`, `["a", 1]`, `[{ time: 0 }]` — has to stay
accepted, because throwing out of the setter takes the RPC and the connector's
configuration with it. `time` and `value` must both be finite values of type
`number`; a coercible string like `"5"` is dropped rather than coerced, which
matches `chargingCurve` and the schema's own `type: "number"`. A `curvePoints`
that is absent or `null` is the one case that still throws, exactly as it did
before — the field is required, and inventing an empty curve for it would add a
key the caller did not write.

Nothing normalizes a curve on the way _out_: the editor writes the points it
was given into the node's `curvePoints`, so a file it exports can still be one
that warns on load. That matches `chargingCurve`, which is likewise guarded on
the way in and not on the way out — the file is a record of what was asked
for, and the correction is the runtime's.

The one caller that treats a schema failure as fatal is `export-k6`, which is
a build step rather than a load: `ocpp-cp-sim export-k6` on a scenario with a
descending curve exits with the diagnostic above and writes nothing, so the
generated k6 export can never be handed a trajectory that runs the register
backwards.

The
register is integer watt-hours — a fractional `meterStop` is rejected by a
strict CSMS with a `FormationViolation` that leaves the transaction stranded
in Charging — so the auto-meter rounds what it reports and carries the
sub-watt-hour remainder into the next tick instead of re-rounding an
already-rounded value. Without that carry, any per-tick delta under 0.5 Wh is
destroyed rather than deferred: a curve tapering to 1000 W with a 1-second
interval delivers 0.28 Wh a tick, so the register and the SoC derived from it
would sit at their starting value forever while `Power.Active.Import` kept
reporting 1000 W. The carry is reset whenever the auto-meter starts or stops,
so a session always begins on a whole watt-hour.

For the same reason, an auto-meter's `maxValue` stop condition is judged on
the delivered energy rather than on the published integer. A fractional cap
below the next half-watt-hour boundary — 10.4 Wh — is reached exactly by the
delivered value and then published as 10; a check on what was published would
never fire, and the scheduler would tick forever republishing the same 10.

The guarantee holds **across transactions**, not only within the first one. A
connector's second session starts from its cumulative register, not from zero,
so a bezier trajectory read as an absolute value would have been behind that
register from its first tick: uncapped it assigned a value below `meterStart`,
and capped it saw a negative delta, clamped it away and delivered nothing
until the trajectory climbed back past the old register — or forever, once the
register had passed the curve's maximum. Offsetting the trajectory by the
register at session start is what makes the second session behave like the
first.

**"Session start" means the curve's value at `t = 0`, not its earliest
point.** The two are the same reading for a curve that begins at or after
session start, which is every curve written by hand. They differ for one that
begins _before_ it and crosses `t = 0` — `curvePoint.time` is a plain `number`
in the JSON schema with no minimum, and the curve editor's time input has no
`min` either, so such a curve is legal and reachable. Points `(-10s, 5 kWh)`
and `(10s, 15 kWh)` read 10 kWh at session start, so ten seconds in they have
delivered 5 kWh, not the 10 that baselining at the earliest point would claim.
The [k6 export](../entities/cli.md#export-k6) baselines identically, and since #329 draws the same shape _between_
the points too: since #1126 it runs this very engine, and the curve evaluation lives in one module,
[`packages/core/src/cp/domain/connector/meterCurve.ts`](../../packages/core/src/cp/domain/connector/meterCurve.ts).
(Before #329 the export interpolated piecewise-linearly, which differs from the Bezier by up to 2.5 kWh on the uneven
`(0,0) (5,5) (20,20)` ramp.)

`Power.Offered` / `Current.Offered` are the EVSE's own offer —
`min(maxChargingPowerKw, charger cap, ChargingScheduleResolver limit)` — **not** what the
curve says the battery accepts. A 100 kW charger still offers 100 kW to a
nearly-full battery that the curve says only draws 10% of it; conflating the
two would make a charger appear to shrink as a car fills up.

On a 3-phase AC connector, `Current.Import` and `Power.Active.Import` are also
reported per phase (`L1` / `L2` / `L3`). The three power legs sum to the
aggregate `Power.Active.Import`; the three current legs each carry the same
value as the aggregate `Current.Import`, because a per-phase line current is
what `I = P / (V × phases × cos φ)` already computes — three legs of a
three-phase supply do not add up to a larger current. Energy registers are not
split — a meter has one.

**Per-phase samples are emitted only when all three phases are actually in
use.** The phase count is the connector's wiring narrowed by the tightest
`numberPhases` any applicable profile imposes — the Tx-layer profile and the
`ChargePointMaxProfile` are composed for phases **independently** of the watt
cap, because they are independent constraints and the profile that supplies
the lower wattage need not be the one that restricts the phases. A Tx profile
holding a connector to one phase stays in force even when a three-phase
station profile is what caps the watts.

**Every amp-based limit is converted on that joint phase count, not on its
own `numberPhases`.** The two constraints are independent, but the A → W
conversion depends on both, so it runs only once both are known. Converting
each profile separately and taking the tighter wattage afterwards let a limit
be exceeded on the phase actually in use: a 10 A three-phase `TxProfile`
became 6900 W beside a 3000 W single-phase `ChargePointMaxProfile`, the 3000 W
won, and delivery on the one permitted phase was about 13 A — over a 10 A
limit still in force. The joint count applies to a connector with no
electrical model too, where it can only ever narrow the cap. Under a profile restricting
a 3-phase connector to one or two phases, only the aggregate is reported: the
station must not claim consumption on phases the CSMS said it may not use, and
because OCPP's `numberPhases` says how _many_ phases, never _which_, naming a
subset of `L1` / `L2` / `L3` would invent an allocation the profile never
expressed. The restriction suppresses the per-phase detail only; the aggregate
number is unchanged, since the watt cap already governs it. `Voltage`,
`Power.Offered` and `Current.Offered` are not emitted per phase at all — the
first would be three copies of one configured phase-to-neutral value, and the
other two describe what the EVSE offers rather than what it draws, so neither
can claim consumption anywhere.

**`phase` on the wire is OCPP-version-dependent.** 1.6-J, 1.6-S SOAP, 2.0.1
and 2.1 all carry a `phase` attribute on `SampledValue`, so the L1/L2/L3 tag
survives onto the wire alongside the aggregate (untagged) sample. OCPP 1.5
SOAP's `SampledValue` has no `phase` attribute at all — sending the per-phase
samples there would produce three extra values indistinguishable from the
aggregate (same measurand, context and unit), so the 1.5 mapper drops them
and sends only the aggregate.

**OCPP 1.5 drops `Power.Offered` and `Current.Offered` entirely, and a 1.5
MeterValues.req never carries two samples with the same measurand.** OCPP 1.5
has no Offered measurand. Both used to be relabelled onto
`Power.Active.Import` / `Current.Import`, which was indistinguishable from
correct while offered and accepted power were always the same number. Under a
curve they differ, so a 1.5 connector sampling both would have sent
`Power.Active.Import = 100000` and `Power.Active.Import = 10000` in one
message — identically labelled, contradictory, with nothing on the wire to
tell a CSMS which was which. The 1.5 mapper drops the unsupported sample
instead, exactly as it already did for `Power.Factor`, `SoC`, `Frequency` and
`RPM`. The tradeoff is deliberate: a 1.5 connector configured to sample _only_
the Offered measurands gets no power sample at all, which is a smaller loss
than two answers to the same question. Every other version keeps both.

**A MeterValues request with no samples is never sent.** When every measurand
a connector is configured to sample is one its OCPP version does not define —
a 1.5 connector sampling only `Power.Offered` and `Current.Offered` is the
reachable case — the request would carry an empty value list, which OCPP
requires not to be empty and a conforming CSMS rejects. The send is skipped
and a warning names the version and the configured measurands, because from
the CSMS side "no MeterValues at all" and "MeterValues the CP could not
express" look identical, so the reason has to be visible locally. Relabelling
an Offered sample onto `Power.Active.Import` to have something to send would
be worse: it is the aliasing that was removed above, and here it would report
the EVSE's offer as the station's consumption with nothing to reveal the
substitution. Nothing is lost that was not already unavailable — as soon as
one supported measurand is configured, the request goes out with it.

**A `limit: 0` period moves the connector to `SuspendedEVSE`, once per
crossing.** A charging profile whose active period allows nothing pauses
delivery, and the connector reports that by moving between `Charging` and
`SuspendedEVSE`; resuming moves it back, or to `SuspendedEV` when the EV
stopped asking for energy meanwhile (#871). The transition is edge-triggered, so
repeated samples at one limit report it once — but it is announced from the
first resolve made in a state that can act on it, not from the first resolve of
any kind. A crossing seen while the connector is still `Preparing`, which is
where a scenario's first MeterValue lands, would otherwise be the only edge
ever reported and would be discarded unheard.

**"Once per crossing" means once per crossing _per transaction_.** The
edge-detection state is per session: it is re-armed when a transaction begins,
so the first resolve of a new session always announces the state it finds, and
it is disarmed mid-session whenever no profile is in force — in **every**
status, including the ones the pause listener ignores, so a profile withdrawn
while the car itself is paused (`SuspendedEV`) cannot silence the next crossing
of the same session. Both halves are needed, because the two ways a pause can
end are different: a profile can be cleared, or the session under it can end.
Only a `TxProfile` is cleared when a transaction stops — a `TxDefaultProfile`
or a station `ChargePointMaxProfile` at `limit: 0` deliberately survives it,
nothing samples between sessions to produce the uncapped resolve that would
disarm the detection, and without the re-arm the next transaction was moved to
`Charging` on acceptance and then reported `Charging` with its meter capped at
zero, its opening pause never announced.

**Every sample in one MeterValue describes one instant.** The watt cap and the
active phase count are both derived from the charging schedule, and each used
to resolve against its own clock reading: a period boundary falling between
the two took the cap from one period and the phase divisor from the next, so a
10 A three-phase period capped at 6900 W and was then divided as one phase and
reported as 30 A. They are resolved together from a single instant, and that
instant governs **every** clock-dependent question the resolve asks — not only
period selection. Named in full, it decides: which Tx-layer profile applies
(`TxProfile` / `TxDefaultProfile`, by `validFrom` / `validTo`), which station
`ChargePointMaxProfile` applies (same validity test), which schedule period of
each is active, and the `numberPhases` restriction in force. The two
active-profile lookups each took their own clock reading, so a profile whose
validity window opened or closed between the readings could be applied a
moment early or omitted a moment late — the same defect as the period
boundary, one layer up.

**A transaction opens on its own SoC, never the previous session's.** Stopping
a transaction deliberately leaves `socPercent` in place — disconnect/reconnect
paths and post-boot StatusNotifications describe the connector with it — so a
connector that finished at 95% still reads 95% when the next car plugs in.
Starting a transaction replaces any SoC that is **not waiting for it** —
derived from the meter, or set while an earlier session was running — with this
session's opening value, `transaction.initialSoc ?? evSettings.initialSoc`,
which is what `socFromMeterValue` computes on the first meter tick anyway. Without that,
the charging curve was evaluated against the previous battery for exactly one
scheduler interval — the interval that sets the session's opening power — and
for the whole session when meter/SoC sync is off, since nothing would correct
it. An SoC set while the connector was **idle** survives: a value typed into the
side panel before pressing Start, or `initialSoc` handed to
`StartTransaction`, describes the car plugged in now. It is claimed by the
session that starts next and belongs to that session only — a second
transaction with no `initialSoc` of its own falls back to
`evSettings.initialSoc` like any other. What decides is whether a transaction
was **running** when the value was written, not where the value came from:
written mid-session it describes the car then charging, and is replaced when
the next session begins. Replaced by the fallback when there is nothing to
replace it with, too: if neither the transaction nor `evSettings` names an
opening SoC, the leftover is cleared rather than kept, so the session opens on
the same `0` that `socFromMeterValue` and the curve resolve an absent
`initialSoc` to. Keeping it there was the leftover surviving by omission — for
one scheduler interval with meter/SoC sync on, and for the whole session with
it off. Running means begun and not yet stopped, which is not
the same as a transaction object being attached — a rejected `StartTransaction`
leaves one attached with a stop time already stamped, and the connector is idle
from that moment, so an SoC entered before retrying by hand survives into the
retry. Whether a value is still waiting is
**persisted with it** (`connector_runtime.soc_awaits_next_transaction`, schema
v12) rather than inferred on restore: a session that has ended leaves a value
that is session-owned and transaction-less, which nothing else in the snapshot
distinguishes from one set while the connector was idle. Rows written before
v12 carry no value and are read as "not waiting", so the next transaction opens
on its own SoC. The auto-meter's own cursors are deliberately _not_ persisted:
the sub-watt-hour carry is worth at most half a watt-hour and resets when a
scheduler starts, and the curve offset is re-derived when the strategy
restarts — storing an offset against a register that has since moved would be
worse than recomputing it.

**A claimed SoC becomes the session's baseline, not just its value.** Keeping
an idle-set SoC is only half of honouring it: `socFromMeterValue` derives SoC
as `transaction.initialSoc ?? evSettings.initialSoc` plus delivered energy, so
with meter/SoC sync on — the default — the first meter update would recompute
from the EV default and overwrite the number the operator entered. Claiming a
pending SoC therefore adopts it as the transaction's `initialSoc`, so every
derivation reads one number: the meter-to-SoC conversion, its inverse used by
the target-SoC auto-stop, and the SoC the charging curve is evaluated at. Being
owned and being derived from are different questions, and answering only the
first left the session running on a figure nobody entered.

**The curve is evaluated at the transaction's (or EV settings') `initialSoc`
before the first synced SoC, not 0%.** `connector.soc` is `null` until the
first synced meter tick — the normal state for a `Transaction.Begin` sample,
and for the whole session when SoC sync is disabled — so evaluating the curve
at 0 would taper (or not taper) power for the wrong reason. The fallback
order is: the connector's own synced SoC, then the transaction's
`initialSoc`, then the EV settings' `initialSoc`, then `0` as the last
resort.

The Settings page's "Default EV Settings" panel and the scenario editor's
"Scenario EV Settings" panel both expose `currentType`, `phases`, `voltageV`,
`powerFactor` and an editable `chargingCurve` point list, alongside the five
pre-1.2 fields — the v1.2 fields are not JSON/RPC-only. Both clamp
`powerFactor` to `[0.01, 1]`; the scenario editor's field left empty means
"inherit the default", not zero.

**The Settings page saves the electrical model it displays, and can always be
made to.** Its four electrical controls always render a specific value — AC,
single-phase, 230 V, cos φ 1 when nothing is set — so Apply writes those values
rather than leaving the fields absent, and the editable draft is seeded with
them too. Seeding matters as much as saving: with the draft left unseeded the
panel matched the stored state exactly whenever nothing was stored, so the
"anything to apply?" check said no and the button was disabled — the displayed
model could only be saved by someone who happened to change an unrelated field
first. Apply is enabled exactly when the screen and the stored settings
disagree, which includes a fresh page, the state right after Reset, and an
override saved before v1.2 had electrical fields. Absent fields mean "no electrical model", which selects the
pre-1.2 A → W conversion at three phases, and the page would then have been
showing single-phase while the connector metered as three: a 16 A profile
reported as 48 A. The scenario editor's panel is different by design — a field
left empty there means "inherit", and it displays empty rather than a value it
does not hold.

## `useBehavior` params and disable (schema 1.6)

**Issue #654.** `useBehavior` is how a scenario _tunes_ or _switches off_ what the station does, without
reimplementing it. Every deviation from the default is data; every new behavior is code selected by data
([Scenario or behavior?](../analyses/scenario-or-behavior.md)). Both fields are optional, so a 1.5 node means the
same as before.

| Field    | Values            | Meaning                                                                                                                                                                                               |
| -------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mode`   | `"use"` (default) | Select the behavior for the run; `params` are its knobs.                                                                                                                                              |
|          | `"disable"`       | For the run, every CALL of the behavior's actions is answered with `ctx.accepted(action)` of the station's OCPP version and **nothing follows**. Takes no `params`.                                   |
| `params` | JSON object       | Keys of the behavior's params (`behavior.list` reports the schema and defaults per behavior; the [defaults page](../entities/default-behaviors.md#params) lists the built-in ones). JSON values only. |

`behaviorId` may name a loaded behavior or a built-in `default.*` one (`default.firmware`, `default.logs`,
`default.signedFirmware`, `default.reset`, `default.unlock`, `default.lifecycle`): `{ "behaviorId": "default.firmware", "params": {
"stepMs": 30000, "failAt": "InstallationFailed" } }` is the whole feature for a firmware test.

- **Merge.** The behavior sees its declared `defaults`, then the keys its station's selection set (`--behavior-params`,
  `cp.behaviors.set`), then the keys of each running scenario (the newest run on top), key by key, one level
  deep. A key replaces the whole value.
- **Validation, at arm time.** The merged object is checked against the behavior's params schema when the node
  runs. A wrong type, a value outside an enum or range, a key the schema does not know or params for a behavior
  that declares none fail the run with the reason; nothing is armed and nothing is converted (`"2000"` is not
  `2000`). `params` that are not a JSON object, or `disable` with `params`, fail the run the same way.
- **Lifetime.** The params and the `disable` rules end with the run, like the rules of `csmsCallTrigger` replace;
  a loop that reaches the node again replaces its own params instead of stacking them. A `ctx.params` is fixed
  when a CALL arrives: an update already running keeps the values it started with.
- **Precedence.** `disable` registers scenario rules, so it outranks the behavior's own rule and every code
  behavior ([call precedence](call-precedence.md#params-and-disable-in-the-order)). The answer has no
  follow-up: `default.reset` disabled answers `Accepted` and does not reset, `default.transaction` disabled
  answers a `RemoteStartTransaction` `Accepted` and starts nothing. An action of the behavior that has no
  `Accepted` answer on the station's version is left alone; a behavior with none at all fails the run.
- **No code.** A `params` value is data. A string in it is never evaluated, a module path or URL is not a thing a
  param can be, and the same holds on every surface that takes params (`--behavior-params`, `cp.behaviors.set`,
  `cp.create`, MCP).

`export-k6` runs `useBehavior` with `params` and `mode` like the simulator does (the k6 bundle is the same engine).

```json
{
  "id": "use-fw",
  "type": "useBehavior",
  "data": {
    "label": "Fail the install after 30 s steps",
    "behaviorId": "default.firmware",
    "params": { "stepMs": 30000, "failAt": "InstallationFailed" }
  }
}
```

### The schema 1.6 nodes

**Issue #654, step 3.** The bounded set of nodes the format gained after params, each one a verb the station
already has on `ctx` or a listed decision node ([the test](#what-the-format-will-not-do)). All are additive and
optional: a 1.5 file means what it meant. In the order the issue lists them:

| Addition                                         | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `callResponse` `kind: "accepted"` / `"rejected"` | Answers the CALL the branch took over with `ctx.accepted(action)` / `ctx.rejected(action)`: the valid `Accepted` / `Rejected` answer of that action on the station's OCPP version (`{}` for 1.6 `UpdateFirmware`, `{ "status": "Accepted" }` on 2.x). No `payload` (the run fails if one is given). `onBusy` takes the same kinds. The 1.6 spelling of an action works on a 2.x station.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `notify`                                         | `kind` `firmwareStatus`, `signedFirmwareStatus`, `logStatus` or `diagnosticsStatus`, a `status` from that notification's vocabulary and an optional `requestId` (`signedFirmwareStatus` needs one). Sends the notification and goes on at once: it does not wait for the CSMS, unlike `ocppCall`. A status outside the vocabulary fails the run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `switch`                                         | `value` (a constant or a `$from`) is compared with each of `cases` (JSON constants, no `$from`; since 1.7 also [`$match` matchers](#switch-match-cases-schema-17)) case by case: a constant by **JSON equality** (the same type and value, object keys in any order, never a conversion: `1` is not `"1"`), a `$match` case by its operators (ordering operators read a canonical decimal string as a number). The branch goes on along the edge whose `sourceHandle` is `case-<n>` for the first matching case, else `default`. A chosen handle with no edge ends the branch, with an info line in the log.                                                                                                                                                                                                                                                                                                                                                       |
| `$from` roots `charger`, `connector`, `state`    | Besides `call` ([above](#csmscalltrigger-replace-callresponse-from-and-usebehavior-schema-15)): `charger.id`, `.ocppVersion`, `.status`, `.connectorIds` as `ctx.charger` reports them; `connector.id`, `.status`, `.availability`, `.transactionId`, `.idTag`, `.power.acceptedW` / `.offeredW` / `.soc` / `.limitedBy` as `ctx.connector(id)` reports them, for the connector the scenario is bound to; `state.<key>[.<key>…]` for what `setState` stored. All read-only, whole values only. A path that names nothing, or a `connector` root in a station-level scenario, fails the run. A `$from` works in `ocppCall` and `callResponse` payloads, in `notify` `requestId`, in a `switch` `value` and in a `setState` `value`. On the `call` root each of them needs a CALL held by the branch ([connection rules](#connection-rules)). Anywhere else in a node a `$from` fails the run when the node runs; it used to reach the station as the object itself. |
| `delay` `until`, `jitterSeconds`                 | See [below](#delay-until-and-seeded-jitter).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `choice`                                         | A seeded, weighted pick among `options` (at least two; `weight` above 0, default 1). The branch goes on along the edge whose `sourceHandle` is `option-<n>`. The draw comes from the scenario's seeded stream, so the same seed gives the same pick; a missing edge ends the branch.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `setState`                                       | Stores a JSON `value` (a whole value may be a `$from`) under `key` (letters, digits and underscores, not starting with a digit). The state is the run's: shared by its parallel branches, fresh at every start, **not persisted** (a run resumed after a daemon restart starts with an empty state).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

On OCPP 2.x the `connector` root also reads `tariffCost`, the
[tariff and cost](tariff-and-cost.md) the CSMS sent for the connector's
transaction (`connector.tariffCost.finalCost.amount`); absent when it sent
none, so a `switch` sees it as missing.

```json
{
  "nodes": [
    {
      "id": "pick",
      "type": "switch",
      "position": { "x": 0, "y": 0 },
      "data": {
        "label": "Idle?",
        "value": { "$from": "connector.status" },
        "cases": ["Available", "Charging"]
      }
    },
    {
      "id": "idle",
      "type": "notify",
      "position": { "x": 0, "y": 0 },
      "data": {
        "label": "Report",
        "kind": "logStatus",
        "status": "Uploading",
        "requestId": 7
      }
    }
  ],
  "edges": [
    { "id": "e1", "source": "pick", "target": "idle", "sourceHandle": "case-0" }
  ]
}
```

The console's list editor reuses an input edge (id and every field, including `sourceHandle`, `type` and fields it does not know) for each source/target pair it draws again when it rebuilds the edges after an insert, move or removal; only a new pair gets a new id. Saving never lowers a newer `schemaVersion` than the editor's.

The editor never changes which edge a `switch` / `choice` runs. Every edge that existed keeps its `sourceHandle`, or
its lack of one: a lane whose fork edge has no handle (never taken; `unpickableHandle`) stays without one, a lane
keeps `case-1` when the lane before it is removed, and an edge that replaces another out of the same node (a step
inserted right after the node, first in its lane or in a chain) takes over that edge's handle, or none. Only an edge
the user adds gets a handle chosen for it:

- a new lane (**+ Add parallel branch**): the first handle the node can pick that no other edge out of it has
  (`case-0` … `case-<n-1>`, then `default` for a switch with `n` cases; `option-0` … `option-<n-1>` for a choice);
  when every one is taken it gets none rather than a duplicate, and the check reports `unpickableHandle`. Turning a
  chain into a fork keeps the chain's own continuation as the first lane, with the handle it had;
- the one edge of a `switch` / `choice` just placed in a chain: `default` / `option-0`.

Editing a switch's cases or a choice's options as a list in the inspector is the one edit that rewrites handles,
because the user asked for it: reordering or removing an item renumbers `case-<n>` / `option-<n>`, so each edge on
an item moves with it in the same change (same id, place and fields; a `default` edge, an edge without a handle and
one on an index past the list are left alone). Removing an item whose lane leads somewhere asks first and then
removes that lane's edge only; its steps stay.

Without a handle the node would end its branch (#822 review).

#### `delay` `until` and seeded jitter

`until` is an ISO-8601 instant on the station's clock: the node waits until then **or** for `delaySeconds`, whichever
is longer, so `delaySeconds` stays the required floor (use `0`) and an instant that has passed adds nothing. An
`until` that is not a date fails the run. `jitterSeconds` (a number of at least 0) adds a draw from 0 to
`jitterSeconds`, in whole milliseconds, from the scenario's seeded stream: the same seed gives the same wait, and
`0` draws nothing. `export-k6` runs both (a seeded stream per charge point, `SEED`).

### Timeout edges (schema 1.8)

A wait that times out fails the run; a **timeout edge** says where to go
instead. It is an edge with `kind: "timeout"`:

```json
{
  "id": "e-late",
  "source": "wait-charging",
  "target": "log-late",
  "kind": "timeout"
}
```

- **Where it runs.** Out of the six trigger waits (`remoteStartTrigger`,
  `remoteStopTrigger`, `statusTrigger`, `reservationTrigger`,
  `csmsCallTrigger`, `connectionTrigger`) — `waits` in `CONNECTION_RULES` —
  when the node's `timeout` (seconds, above 0) expires. The run logs
  `<timeout message>; "<node>" goes on along its timeout edge to "<target>"`
  (`info`) and the branch goes on along the **first** timeout edge to an
  existing node, file order. The branch keeps its run: the run does not fail.
- **Without one** the wait fails the run with its timeout message, exactly as
  before 1.8.
- **Never a next step.** Successor selection — a step's first edge, Start's
  fan-out (and resuming from a node), a `switch` / `choice` handle — ignores
  timeout edges entirely, whatever their file order or `sourceHandle`. A wait
  whose event arrives leaves by its first ordinary edge; with none its branch
  ends.
- **Nothing is captured.** A timed-out wait captures nothing, as a continued
  one: after a `remoteStartTrigger` the next Start Transaction uses its own
  `tagId`; after a `remoteStopTrigger` the Stop Transaction its own
  `stopReason`. A timed-out `csmsCallTrigger` with `behavior: "replace"` took
  **no CALL over**: along the timeout edge the branch holds the CALL it held
  before the wait (none, if it held none), so a `callResponse` there needs a
  CALL from earlier in the branch.
- **Operator controls** keep their meaning (see
  [Controls on a parked wait](#controls-on-a-parked-wait)): Extend and Retry
  move the deadline, and the timeout edge runs when the new deadline passes;
  Continue and a step-mode skip go on along the ordinary edge; Stop stops.
- **Older files.** No semantics depends on `schemaVersion`: an edge without
  `kind: "timeout"` is ordinary in every version, and a timeout edge works in
  a file of any declared version (the validator says `newerConstruct`).
  `export-k6` runs a timeout edge like the simulator.

The `delay` node and the auto-meter wait of a `meterValue` are not trigger
waits and take no timeout edge.

### Parallel and join (schema 1.9)

Start already runs its edges as parallel branches; schema 1.9 forks anywhere
and meets the branches again. When a branch from Start fails, its sibling
branches are cancelled the same way (their waits are withdrawn, they run no
further node) before the run reports `error`. Two node types, data `label` only plus a join's
`mode`:

```json
{ "id": "fork", "type": "parallel", "position": { "x": 0, "y": 0 }, "data": { "label": "Fork" } },
{ "id": "meet", "type": "join", "position": { "x": 0, "y": 0 }, "data": { "label": "Meet", "mode": "any" } }
```

- **`parallel`** runs every outgoing ordinary edge to an existing node as its
  own branch, each with a fresh flow (its own CALL slot), and its own branch
  waits. A CALL the forking branch still holds unanswered is answered
  `InternalError` there: the flow after the join is fresh. With no outgoing
  edge, or labelled "End", nothing is forked and its branch ends.
- **Pairing.** Each branch knows the innermost `parallel` execution that
  started it. A branch that reaches a `join` **arrives**: its open CALL, if
  any, is answered `InternalError` at once, and the branch ends there (it does
  not run the join). The first arrival names the join (and its mode) for that
  execution; an arrival at another join counts as an arrival. Nested
  `parallel` / `join` pairs work: the inner join goes on in the outer branch,
  which can then arrive at the outer join.
- **`mode: "all"`** (the default, and any value other than `"any"`): once
  every branch of the execution has arrived or ended without arriving (an
  `end`, a dead end, a cancelled branch), the forking branch goes on **once**
  from the join — the join runs as a step and its first ordinary edge is
  followed — with a fresh flow. If no branch arrived, nothing goes on: the
  forking branch ends (logged).
- **`mode: "any"`**: the first arrival goes on at once (once), and every other
  branch of the execution is **cancelled** immediately: its parked trigger
  wait is withdrawn, its `delay` / sleeps resolve (a cancelled delay keeps
  nothing alive), it runs no further node, its open CALL is answered
  `InternalError` at once, and it logs that it was cancelled. Cancelling a
  branch cancels the branches of any `parallel` inside it.
- **Failure.** A branch that fails fails the run, as a Start branch does; its
  siblings are cancelled. An error of a branch that was already cancelled is
  logged (`warn`), not raised.
- **A join no parallel started** (on a path from Start, or after a resume) is
  a plain step: logged (`info`), then on along its first edge with the
  branch's flow.
- **Stop, pause, step** keep their meaning: stop ends every branch at once,
  pause and step hold each branch at its next node. With several live
  branches `scenario_status` reports the node the latest one entered (or the
  latest parked wait), as for Start's branches.
- **Resume** (`resumeFromNodeId`): from a node inside a branch, that branch
  runs alone and the join it reaches is a plain step; from a `parallel` the
  node runs again (it has no effect of its own) and its branches meet as in a
  fresh run; from a `join` its edges run as from any resume point.

The InternalError a cancelled or arriving branch sends is a CALLERROR with
`errorCode: "InternalError"` and `errorDescription` "The scenario cancelled
the branch / reached a join / forked the branch at a parallel before it
answered this call" — the error a run end sends for a CALL still open.
Silence on purpose is still `callResponse` `kind: "none"` before the join.
`export-k6` runs both node types. The console editor does not offer them
yet: they are kept out of `ScenarioNodeType` (as `ScenarioFlowNodeType`) and
reach a run through a file.

### Loop edges (schema 1.10)

Today a loop is any edge back to an earlier node, and it repeats forever (Stop ends it). A **loop edge** gives
that edge an exit, built like conditional branching:

```json
{
  "id": "e9",
  "source": "meter",
  "target": "meter",
  "kind": "loop",
  "loop": {
    "times": 10,
    "forSeconds": 7200,
    "until": {
      "value": { "$from": "connector.power.soc" },
      "cases": [{ "$match": { "gte": 80 } }]
    }
  }
}
```

- **Bounds.** All three are optional and any satisfied bound exits: `times` (rounds), `forSeconds` (seconds of the
  station clock, the executor's `SimClock`, so a virtual clock in tests) and `until` (a value and cases). No bound,
  or no `loop` at all, loops forever as a plain back edge does. A plain back edge without `kind` is unchanged in
  every way.
- **Do-while.** The loop edge is followed out of its **source** node `S`, only when `S` leaves by `next` (not the
  Start fan-out, a `switch` / `choice`, an End). The check runs at the end of each round, right after `S` ran:
  count the round, then exit if `times` rounds are done (`times: 0` behaves like `1`), or `forSeconds` have passed
  since the loop was entered (`>=`), or `until` matches. A round that crosses the `forSeconds` deadline completes;
  interrupting a round part-way (a parallel branch and a join with a timer) is future work.
- **`until` is a `switch`.** `value` and `cases` are read exactly as a `switch`'s: constants by JSON equality,
  `{ "$match": { … } }` matchers, no `$from` inside a case, the same roots (`call`, `response`, `charger`,
  `connector`, `state`, `profile`). A missing value matches only an `{ "$match": { "exists": false } }` case; with no such case
  it fails the run with the usual `$from` error. `until` is evaluated only when `times` and `forSeconds` did not fire.
- **Exit.** The run logs (`info`) which bound fired and after how many rounds, drops the loop's state and goes on
  along `S`'s ordinary next edge (the first edge that is not a loop edge). With none, the branch ends.
- **Several loop edges** out of one node: the first (file order) to an existing node counts, the rest are ignored.
- **Counters are per branch.** Rounds and the loop's start time live on the branch (parallel branches in the same
  loop count separately). They start afresh whenever the branch arrives at the loop's header by anything other than
  the loop edge itself, an ordinary edge or the branch starting there, so a nested loop restarts when the outer body
  enters it again; arriving along the loop edge keeps them. A `parallel` / `join` inside the loop body keeps them
  too: the branch that goes on after the join carries its loops' counters.
- **Resume.** A branch that starts or resumes inside a loop body has no counters: they start at 0, and `forSeconds`
  counts from when that branch's walk began. After a restart a loop therefore runs its full bounds again. Resuming
  at the loop's source node itself treats that node as done and goes on along its ordinary edges (the loop edge is
  not followed).
- **k6.** `export-k6` runs loop edges like the simulator (same engine, #1126).
- **In the editor.** The web console's Steps and Graph views draw a loop edge as a Repeat block whose header
  says its bounds ("Repeat 10 times / for 2 h / until … (whichever first)") and edits them inline, `until`
  with the switch step's value field and case list; a Repeat added in the middle of a lane is a loop edge with
  `times: 3`, and its last bound cannot be removed while steps follow it. See
  [web console: scenario editor](../entities/web-console.md#scenario-editor-steps-and-graph).

The `dataflow-charge-to-soc` template uses one: `meter` loops back to itself with `forSeconds: 7200` and an
`until` on `connector.power.soc`.

### What the format will not do

The format does **sequence, wait, select, loop and read**. A node may _read_ a value through `$from` from a
whitelisted root and _compare it_ (JSON equality, or a [`$match`](#switch-match-cases-schema-17) yes/no test); it
never derives a value. A request that needs one of the
things below is answered with "write a behavior and select it with `useBehavior` and `params`":

| The format will not…                                              | Because                                                                                               |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| do arithmetic                                                     | A value computed from another is a program; a constant is a param.                                    |
| build strings (`${cpId}-${requestId}.log`)                        | Templating is a language, and every runtime would have to implement it.                               |
| iterate over connectors or other collections                      | A scenario is bound to one connector; looping over a collection is code.                              |
| define fragments with arguments (sub-flows, functions)            | Arguments make a call graph.                                                                          |
| read host services outside the `$from` roots                      | The roots are the contract between a run and the station.                                             |
| transform an outgoing payload                                     | A transform is a function; use a behavior's `beforeSend`.                                             |
| run overlapping instances of one rule                             | A scenario is one run; an always-on, overlapping rule is a behavior.                                  |
| carry code, a module path, a URL to code or a script in any field | The trust line: code enters only from files named on the command line (`--behavior`), selected by id. |

**The test for a new node.** A proposed node must be one of: (1) a **parameter** of a behavior, (2) a **wait**,
(3) a **verb** the station already has on `ctx` (`send`, `plugIn`, `startCharging`, `notify`, …), or (4) one of the
listed decision nodes (an equality `switch`, a seeded `choice`, `setState`: schema 1.6 ships all three). If it needs
a `default` branch of its own it is a `switch` in disguise; if it needs two values it is a function. Otherwise it
is a behavior.

**Budget.** Schema 1.6 ships params, `disable` and the nodes of [the section above](#the-schema-16-nodes), and stops: a later version needs a written case that params and those nodes did not
cover. Schema 1.8 adds [timeout edges](#timeout-edges-schema-18): a wait's other outcome, not a new verb or value. Schema 1.9 adds
[`parallel` and `join`](#parallel-and-join-schema-19): sequencing, as Start's fan-out already was, with no shared variables or
event handlers between branches (the run's `setState` state was already shared). Schema 1.10 adds
[loop edges](#loop-edges-schema-110): the exit a loop lacked, not a new verb or value. Schema 1.16 adds the
[station-verb nodes](#station-verb-nodes-schema-116): operations the station already has on the control plane, which a
scenario could only describe for an operator before (a maintainer decision is open on whether this case meets the rule). The parity of scenario nodes and `ctx` members is kept in
[Scenario or behavior?](../analyses/scenario-or-behavior.md#node--ctx-parity).

## Changelog

- **v1.16**: Six node types, `evReady`, `presentToken`, `powerCycle`, `networkFault`, `modem` and `setVehicle`, each one
  control-plane operation the station already has ([Station-verb nodes](#station-verb-nodes-schema-116)). The graph
  validator reports `newerConstruct` for them in a file that declares an older version. Purely additive — a file
  without them means what it always meant, and `1.15` and older files remain valid.
- **v1.15**: Three assertion types read more than frames: `station_state` (`quantity`, `equals`, `tolerance`, `min`, `max`, `anchor`, `afterMs`, `window`, `durationMs`), `message_interval` (`minMs`, `maxMs`, `minCount`, `payload`) and `recovery_time` (`event`, `minMs`, `maxMs`); their results carry `evidence`. Purely additive — absent means what it always meant, and `1.14` and older files remain valid.

- **v1.14**: A `csmsCallTrigger` may carry `hook` (#1166; a hint without a hook runner), and `$from` gains the read-only root `profile`. A scenario may carry `tags` (an array of strings, for selecting scenarios; the runtime ignores them) and `specRefs` (specification requirement ids, #1170; the runtime ignores them), and the
  template catalogue reports them. An assertion may be of type `response_time` (`action`, `maxMs`, `occurrence` an index, `"any"` or `"all"`): the CSMS
  answered within `maxMs`. An `ocppCall` node may carry `withinMs`: a later answer fails the run. The assertion result
  gains `measuredMs`. Two nodes, `rawFrame` and `stationReboot`, and two assertion types, `callresult_received` and `callerror_code` (`node`, `errorCodes`, `warnCodes`, `onClosed`, `onNoAnswer`), serve the `rpc-*` templates (#1169). A scenario may set `validateCsmsResponses: false` to opt out of the check of the CSMS's answers (#1167). A `payload_match` may carry `of: "response"` to match the answer to the CALL instead of the CALL. A `payload_match` `payload` may hold `$match` matchers, `$match` gains `minItems` and `maxItems` (arrays) and `minLength` and `maxLength` (strings), and `payload_match` and `callresult_received` take `occurrence: "all"`. `response_status` and `idtag_info_status` may carry a `statuses` list instead of `status`. `connectorId` and `evseId` scope a `csmsCallTrigger` and the assertions `ocpp_sent`, `ocpp_received`, `ocpp_absent` and `state_transition`; `ifNoTransaction` says what a `transaction` stop or a value-bounded `meterValue` does without a transaction. Purely additive — absent means what it always meant, and `1.13` and older files remain valid, except that the runtime now fails [steps that would do nothing](#steps-that-cannot-do-what-they-say).

- **v1.13**: A scenario may carry `maxDurationSeconds`: the run ends normally after that much station-clock time
  (`endedBy: "maxDuration"` on the status and the report). The open-ended built-in templates
  (`status-triggered-actions`, `multi-status-monitor`, `smart-charging`, `full-charging-cycle`, `remote-start-auto-meter`)
  carry one. Purely additive — absent means no bound, and `1.12` and older files remain valid.

- **v1.12**: A scenario may carry `ocppVersions` and `csmsExpectations` (see [CSMS expectations](#csms-expectations-schema-112));
  `payload_match` accepts `occurrence: "any"`. Purely additive — absent means what it always meant, and `1.11` and
  older files remain valid. `idtag_info_status` and `state_transition` also read the 2.x payload shapes.

- **v1.11**: A `statusChange` node may carry `allowInvalidTransition: true` (#618): its status change is
  reported even when the charge point's [capability profile](call-precedence.md#status-transitions-statustransitions)
  sets `statusTransitions: "enforce"` and the change is not in the OCPP 1.6 §4.9 transition table. Without
  that profile the field changes nothing. Purely additive — absent means what it always meant, and `1.10` and
  older files remain valid. The web editor has no control for it but keeps it when the node is edited.

- **v1.10**: An edge may carry `kind: "loop"` with `loop: { times?, forSeconds?, until? }`: it is followed out of
  its source after each round (do-while) until a bound is satisfied, then the branch goes on along the source's
  ordinary edge. `until` reads `value` / `cases` exactly like a `switch`. Counters are per branch. The graph
  validator gains `loopEdgeIgnored`, `extraLoopEdge`, `invalidLoop`, `busyLoop`, `loopWithoutExit` and
  `newerConstruct`. Purely additive — an edge without the field means what it
  always meant, and `1.7` and older files remain valid. See [the note](#loop-edges-schema-110).

- **v1.9**: Adds the `parallel` and `join` node types (`join` `mode`:
  `"all"` | `"any"`): fork a branch anywhere and meet the branches again, with
  branch-scoped cancellation for `any`. The graph validator gains
  `joinWithoutParallel` and `parallelWithoutJoin`, and `newerConstruct` covers
  them. Purely additive — no existing node fans out differently, and `1.8` and
  older files remain valid. See [the note](#parallel-and-join-schema-19).

- **v1.8**: An edge may carry `kind: "timeout"`: out of a trigger wait it runs
  when the wait's timeout expires, instead of failing the run; ordinary
  successor selection ignores it. The graph validator gains
  `timeoutEdgeOnNonWait`, `timeoutEdgeNeverFires`, `extraTimeoutEdge` and
  `newerConstruct`. Purely additive — an edge without the field means what it
  always meant, and `1.6` and older files remain valid. See
  [the note](#timeout-edges-schema-18).
- **v1.7 (`$match`)**: A `switch` case may be `{ "$match": { … } }` (operators `equals`, `in`, `gt`, `gte`, `lt`,
  `lte`, `exists`, `startsWith`, `endsWith`, `includes`, `not`; ANDed), and a `switch` `value` whose `$from` names
  nothing goes to a `{ "$match": { "exists": false } }` case. Adds the advisory `unknownMatcher`,
  `badMatcherArgument` and `unreachableCase` diagnostics. Purely additive. **One reading changes**: an object
  constant whose only key is `$match` was a plain constant in 1.6 and is now a matcher. See
  [the note](#switch-match-cases-schema-17).
- **v1.7 (response)**: Adds the `$from` root `response` — the answer (`kind`, `action`, `messageId`, `payload`,
  `errorCode`, `errorDescription`, `errorDetails`) to the latest `ocppCall` of the branch — and the advisory
  `noResponseHeld` graph diagnostic. Purely additive — `1.6` and older files remain valid. See
  [the note](#from-root-response-schema-17).

- **v1.6 (recordedFrom)**: Issue #654, step 2. Adds the optional top-level `recordedFrom` (`behaviorId`, `commit`, `seed`, `version`) that
  a scenario recorded from a behavior run carries. Shipped within 1.6, purely additive — informational, ignored by the runtime.
- **v1.6 (nodes)**: Issue #654, step 3. Adds the `notify`, `switch`, `choice` and `setState` node types;
  `callResponse` `kind` gains `"accepted"` and `"rejected"`; `delay` gains `until` and `jitterSeconds`; `$from`
  gains the read-only roots `charger`, `connector` and `state`. Shipped within 1.6 (the budget above), purely
  additive — `1.5` and older files remain valid. See [the note](#the-schema-16-nodes).
- **v1.6**: Issue #654. `useBehavior` gains `params` (a JSON object, validated against the behavior's params
  schema when the node runs) and `mode` (`"use"` | `"disable"`); `behaviorId` may name a built-in `default.*`
  behavior. Purely additive — `1.5` and older files remain valid. See
  [the note](#usebehavior-params-and-disable-schema-16).
- **v1.5**: Issue #566. `csmsCallTrigger` gains `behavior` (`"observe"` | `"replace"`) and `onBusy`; adds the
  `callResponse` and `useBehavior` node types and the `{ "$from": … }` payload reference. Purely additive —
  `1.4` and older files remain valid. See
  [the note](#csmscalltrigger-replace-callresponse-from-and-usebehavior-schema-15).
- **v1.4**: Adds the optional `libraryId` (string): on a connector's copy of
  a web console [Library](../entities/web-console.md#scenario-library)
  scenario, the `id` of the Library scenario it was made from; absent on
  Library entries and on scenarios loaded by hand. The console uses it to list
  which connectors use a Library scenario and to re-push an edit to them; the
  runtime ignores it. Purely additive — `1.3` and older files remain valid.
- **v1.3**: Issue #389. Adds the `ocppCall` node type (an expert OCPP call:
  `action`, `payload`, optional `skipValidation` / `applyResponse`). Purely
  additive — `1.2`, `1.1` and `1.0` files remain valid.
- **v1.2 (amended)**: Issue #332. `curvePoint.value` gains `minimum: 0`, and
  the prose rule that a curve's ordinates never decrease with time. **No
  version bump**: this narrows an existing field rather than adding one, and
  the values it now rejects were never meaningful — an ordinate is cumulative
  energy delivered, so a descending one drove the register backwards. It is
  not a compatibility break either, because schema validation is advisory:
  such a file still loads, warns naming the point, and runs a normalized
  curve. Only `export-k6`, which treats a schema failure as fatal, refuses it.
- **v1.2**: Issue #301. Adds the charging-curve and electrical fields to
  `evSettings` — `chargingCurve`, `currentType`, `phases`, `voltageV`,
  `powerFactor` (`(0, 1]`). All optional: settings without a `chargingCurve` keep flat
  acceptance at `maxChargingPowerKw`, which is what every file written before
  this produced. Purely additive, so `1.1` and `1.0` files remain valid. (A
  `rampShape` field — a ramp from session start to full acceptance — was
  proposed alongside these but dropped before release: wiring it in needs a
  ramp-duration setting `EVSettings` doesn't have, and inventing one would
  make up a number rather than expose a real control; it never shipped.)
- **v1.1**: Issue #240. Adds the `connectionTrigger` node type (waits for the
  WebSocket to connect/disconnect) and an optional `payload` deep-partial
  match condition on `csmsCallTrigger`. Both purely additive — files stamped
  `schemaVersion: "1.0"`, or no `schemaVersion` at all, remain valid.
- **v1.0**: Initial published schema (issue #214). Adds the optional
  `schemaVersion` field; documents the existing on-file shape used since the
  scenario editor's introduction. Later additive optional fields
  (`strictCompatibility`, `templateId`) were folded into this version — every
  one is optional, and consumers must ignore unknown fields.
