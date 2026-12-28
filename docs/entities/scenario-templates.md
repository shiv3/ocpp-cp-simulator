---
title: Built-in scenario templates
type: entity
summary: The scenario JSON files shipped inside the package — six general-purpose flows, six `dataflow-*` showcases of the schema 1.7 data-flow features and the 1.10 loop edge, six `resilience-*` failure / recovery scenarios, 32 OCPP 2.0.1 / 2.1 variants of the core flows, the CP-side certification-style cases and the resilience scenarios, the 47 `cert16-*` OCPP 1.6 certification test-case templates and the OCTT strictness probe — plus eight opt-in `rpc-*` RPC robustness templates two opt-in `tariff-*` cost templates and three opt-in `station-option-*` templates, and how template instances behave.
sources:
  - packages/core/src/utils/scenarioTemplates.ts
  - packages/core/src/utils/scenarioTemplatesCert201.ts
  - packages/core/src/utils/scenarios/*.json
  - packages/core/src/cp/application/verification/callErrorCodeAssertion.ts
  - packages/core/src/utils/scenarios/README.md
  - packages/core/src/test/goldenWire/templateExpectations.bun.test.ts
  - packages/core/src/utils/tckContract.templateIds.test.ts
  - apps/cli/src/__tests__/tck-contract/tck.templatePins.golden.bun.test.ts
  - "issue #346"
  - "issue #1166"
  - "issue #1169"
  - "issue #1170"
  - scripts/spec-coverage.ts
  - docs/spec-requirements/ocpp-201.json
  - docs/spec-requirements/ocpp-j-201.json
related:
  - suite-driver.md
  - ../concepts/scenario-format.md
  - ../concepts/power-loss.md
  - ../concepts/network-simulation.md
  - ../concepts/web-console-i18n.md
  - ../sources/cert16-templates-readme.md
  - ../sources/steve-verify-readme.md
  - cli.md
updated: 2026-12-28
---

# Built-in scenario templates

> **The `cert16-*` ids are an external contract.** open-ocpp-tck addresses the
> templates by id, so the set of ids only grows: a rename or removal keeps the
> old id working as an alias for at least one minor release, and
> `tckContract.templateIds.test.ts` fails otherwise. See
> [CLI → TCK contract](cli.md#tck-contract) (#346). The assertion ids of every template and the OCPP versions it
> declares are pinned too (`tck.templatePins.golden.bun.test.ts`); see
> [Contract stability](../concepts/contract-stability.md).

Every built-in template is a flat `ScenarioDefinition` JSON file under
[`packages/core/src/utils/scenarios/`](../../packages/core/src/utils/scenarios/) — the same
[scenario format](../concepts/scenario-format.md) the editor exports and the
example files under `docs/examples/scenarios/` use — wrapped by
[`scenarioTemplates.ts`](../../packages/core/src/utils/scenarioTemplates.ts) into the
editor-facing `ScenarioTemplate` interface. Because they are plain files, the
daemon's `--scenario-template-file` can load any of them straight off disk
without going through the loader.

The web console displays each template's `name` and `description` through its
locale tables (`templates.<id>.name` / `.description`, see
[web console internationalization](../concepts/web-console-i18n.md)). The
English table must repeat the file's text word for word and every locale must
keep its OCPP message names, so a change to either field goes with a change to
`apps/web/src/i18n/locales/*/templates.json` in the same commit (#807). Every
template needs an `en` entry (`i18n.test.ts`, #817) and then one in `ja`, `zh-CN` and `fr`;
a template without one would show the file's own text in every language.

## Where templates are used

| Surface                                                          | How                                                                                                                                 |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| [Web console](web-console.md) Scenario Editor                    | Pick a template from the dropdown; `cert16-*` templates auto-start once the connector reaches `Available` (`triggerOn: "connect"`). |
| [CLI](cli.md#startup-scenarios) startup                          | `--scenario-template <id> --scenario-connector <list>`                                                                              |
| [Control plane](../concepts/control-plane.md#cp-command-methods) | `list_scenario_templates`, `load_scenario_template`, `run_scenario_template`                                                        |
| [MCP endpoint](mcp-endpoint.md)                                  | `scenario_templates`, `run_scenario_template`                                                                                       |

## What a template declares

Every template carries three things next to its graph, so a headless run (CLI `--json`, MCP, a CSMS test harness)
needs no knowledge of the graph and ends in a verdict (schema 1.12):

- **`ocppVersions`** — the OCPP versions its wire shapes are written for (`["1.6"]` for the `cert16-*` set,
  `["2.0.1", "2.1"]` for the `-201` ones, all three for the version-agnostic ones). Loading a template on a charge point
  that speaks another version still works but logs a warning.
- **`csmsExpectations`** — what the CSMS must do for the intended path: the CSMS-initiated `calls` in the order the
  scenario waits for them (action, example payload, the status the charge point answers with), the `answers` it must give
  to a call the charge point makes (an Authorize outcome, a DataTransfer status), and, for the status-triggered
  templates, the `simulatorSteps` that drive them. See
  [Scenario format → CSMS expectations](../concepts/scenario-format.md#csms-expectations-schema-112).
- **`assertions`** — the checks the run is judged by, so a run on the intended path reports `PASS` and a run that went
  elsewhere reports `FAIL` instead of `SKIPPED`. A template with a deliberate alternative path
  (`remote-start-timeout-fallback`, `dataflow-authorize-branch-*`) asserts the primary one; the others are reached by
  answering differently and then fail the primary assertions on purpose.

`list_scenario_templates` (and the daemon-level `scenario.templates`, the MCP `scenario_templates` tool) returns all of it
per template: `id`, `name`, `description`, `targetType`, `ocppVersions`, `tags` (when the template declares them, schema 1.14), `csmsExpectations` and `assertions` (id, type,
description). The test `templateExpectations.bun.test.ts` runs every template against the fake CSMS driven by its
declaration alone and requires every assertion to pass, so the metadata cannot drift from the graph.

Assertions look at what the charge point and the CSMS exchange, not at meter registers: whether `MeterValues` frames go
out depends on the station's configuration, so no template asserts on them.

## Open-ended templates and their end

Five general-purpose templates have no end of their own that an unattended run can count on, so each carries a
`maxDurationSeconds` (schema 1.13) and says in its `csmsExpectations.note` what ends it. The bound is station-clock time
(it shrinks with [`--time-scale`](cli.md#time-scale)); when it passes the run ends **normally** (state `completed`,
`endedBy: "maxDuration"`, assertions evaluated), not as a stop.
A cut that lands while a wait node is still parked is different: the run never saw what it was waiting for, so
`scenario_status` and the report list that node in `endedWhileWaitingOn` and the verdict is `BLOCKED`, whatever the
assertions say (an absence passes on a run that never got that far). This holds in the daemon, the browser and the k6
host. A cut during a delay, a loop or metering keeps the verdict of its assertions.

| Template id                | Ends when                                                                                                       | Bound |
| -------------------------- | --------------------------------------------------------------------------------------------------------------- | ----- |
| `status-triggered-actions` | never by itself: the Available trigger re-fires on every Available, so the Heartbeat loop repeats               | 60 s  |
| `multi-status-monitor`     | never by itself: three status triggers wait for the connector, the Charging branch meters up to 20 kWh          | 120 s |
| `smart-charging`           | the connector reaches Finishing (the Charging branch meters up to 30 kWh until then)                            | 120 s |
| `full-charging-cycle`      | its Auto MeterValue node has metered 25 kWh or 300 s (500 Wh per 5 s), then the transaction stops               | 330 s |
| `remote-start-auto-meter`  | the transaction is stopped (RemoteStopTransaction or locally): the Auto MeterValue node has no limit of its own | 120 s |

`run_scenario_template { "maxDurationSeconds": N }` overrides the bound per run (`0` removes it).

Every other bundled template is bounded the same way, so that a CSMS that never acts can neither hang a run (in the
web console, the daemon or the TCK image; `suite run` caps each template at 120 s anyway) nor let it pass. Each wait
node (`csmsCallTrigger`, `remoteStartTrigger`, `remoteStopTrigger`, `reservationTrigger`, `statusTrigger`,
`connectionTrigger`) has a finite `timeout`: a wait that had `0` (wait forever) has 300 s, and its expiry fails the run
with the node's timeout error. Each template has a `maxDurationSeconds` derived from its graph: the sum of its wait
timeouts, delays, meter windows (`maxTime`; an `evSettings` meter counts 300 s) and loop `forSeconds`, plus 30 s,
rounded up to 10 s and at least 120 s. It is an upper bound of a run in which every wait takes its whole timeout, so a
wait's own timeout fires first and names the node. A template that declared a bound keeps it. The catalogue test in
`templateExpectations.bun.test.ts` fails for a template that waits forever or has no bound.

## Running a set: `suite run`

`ocpp-cp-sim suite run` runs the `cert16-*` (1.6) or `cert201-*` (2.0.1)
templates, or the ones picked with `--select` / `--tag`, against one CSMS and
reports PASS / FAIL / WARN / SKIP per template ([CLI: suite run](cli.md#suite-run)).
A template is selected by its id (substring) and by the versions it lists in
`ocppVersions`. `tags` are optional template metadata; a template without them
is reachable by id only. A template without assertions is SKIP, and a template
that waits for a CSMS-initiated call the CSMS never sends ends BLOCKED, which
the suite counts as FAIL. The runner and its seam to the simulator:
[Suite runner and the StationDriver seam](suite-driver.md).

## Instance ids

`run_scenario_template` and `load_scenario_template` answer `{ scenarioId }` with the **instance id**
`<templateId>-c<connector>`, e.g. `cert16-tc010-remote-start-c1`: one stable instance per template and connector, replaced
when the template is loaded again (see [Template instances](#template-instances)). Pass it, or the plain template id
together with the `connector` of the call, to `scenario_status`, `scenario_report`, `get_scenario`, `run_scenario`,
`stop_scenario` and `scenario_reset`; an id that names a scenario of its own always wins. `scenario_status` and the report
also carry `transactionId` / `transactionIds`, so a harness that has to answer with a `transactionId`
(RemoteStopTransaction, a TxProfile) reads it there.

## General-purpose templates

| Template id                | Name                             | Description (from the file)                                                                                                            |
| -------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `essential-cp-behavior`    | Essential CP Behavior            | Auto-start on connect: plug in, wait for RemoteStart, run a transaction with auto-meter (stops at the EV's target SoC), then plug out. |
| `full-charging-cycle`      | Full Charging Cycle              | Complete charging cycle with AutoMeterValue                                                                                            |
| `multi-status-monitor`     | Multi-Status Monitor (Parallel)  | Monitor multiple statuses in parallel and execute different actions                                                                    |
| `remote-start-auto-meter`  | Remote Start + Auto MeterValue   | Wait RemoteStartTransaction → Start charging → AutoMeterValue                                                                          |
| `smart-charging`           | Smart Charging (Auto MeterValue) | Auto-increment MeterValue when Charging, stop when Finishing                                                                           |
| `status-triggered-actions` | Status-Triggered Auto Actions    | Auto-execute on status change (Heartbeat loop when Available)                                                                          |

All six target a single connector (`targetType: "connector"`).

`essential-cp-behavior` meters every session it runs on a connector, not only
the first. Each session starts from the cumulative register (`meterStart` of
session N+1 is `meterStop` of session N), and its Auto MeterValue node holds
until that session's own target is reached. The target is `meterStart`
plus capacity × (targetSoc − initialSoc). A 1.6 `StopTransaction.conf` never
affects a transaction that began after its request was sent, even when the
CSMS answers late or the CALL has already timed out (#367).

Its declarative `evSettings` are a 10 kWh "Compact EV" at 70 % → 80 % (50 kW), so the
Auto MeterValue node reaches the target in about 75 s and the run gets to its
RemoteStopTransaction trigger in reasonable time; the original 75 kWh, 20 % → 80 %
session took about 54 minutes (#1078).

`smart-charging` waits for Finishing in a branch beside its Auto MeterValue node (`parallel` /
`join`), not after it: a stop during the meter takes the connector through Finishing to
Available at once, so a wait armed only after the meter returned would never see it (#1080).

## Certification templates (`cert16-*`)

47 templates (46 `cert16-tcNNN-*` files plus `cert16-reservation-basic` for
TC_046) implement the **Charge Point side** of OCPP 1.6 certification
test cases (OCPPSC numbering: `cert16-tc001-cold-boot` ↔ TC_001, …). They
synchronize on incoming CSMS calls and drive CP-side behavior; they do not
validate CSMS payloads — verifying wire content is up to the operator or the
CSMS-side tooling. The full mapping table (test case, profile, CSMS-side
operator action), the numbering note, configuration side effects, the
per-action `responseOverride` status matrix, and the out-of-scope list live in
the raw README summarized at
[cert16 templates README](../sources/cert16-templates-readme.md).

Profiles covered: Core, RemoteTrigger, LocalAuthList, Reservation,
SmartCharging, Firmware, plus the Authorize-outcome cases (TC_023.x, issue
#181). Security / certificate test cases (TC_073–TC_088) and offline
transaction cases are out of scope for the `cert16-*` set; the
[power-loss primitive](../concepts/power-loss.md) and the
[resilience templates](#resilience-templates-resilience-) cover recovery after an outage.

`cert16-octt-strictness-probe` is a special template: it uses
warning-severity `ocpp_absent` assertions to flag CSMS behaviors that are
legal in OCPP 1.6 but known to break OCTT certification runs — see
[Scenario format → OCTT strictness probe](../concepts/scenario-format.md#octt-strictness-probe).

The [steve-verify](../sources/steve-verify-readme.md) harness drives all 47
`cert16-*` templates against a real SteVe CSMS.

`cert16-meter-values` is not an OCTT test case. It sends one `MeterValues` without a transaction and checks that the Central
System answers it with `MeterValues.conf` (section 4.7, `specRefs` `1.6:4.7`); see
[Checks on answers that carry no status](#checks-on-answers-that-carry-no-status).

## Hook-driven CSMS test cases: SetChargingProfile variants

**Issue #1324.** Five more OCPP 2.0.1 Part 6 CSMS test cases of block K on the existing `set_charging_profile` hook
name. Each asks only that the CSMS sends the calls; the profiles are what our hook asks for, so nothing is cited. Each
TxDefaultProfile on EVSE 1 uses a stack level of its own (a CSMS keeps the profiles of earlier templates and may refuse a
second one with the same purpose, EVSE and stack level). The
TxProfile one starts a transaction first and fills `<transactionId>` with its id. The NotSupported one arms a
`responseOverride` (`mode: callError`, `errorCode: NotSupported`), as a charge point without smart charging would answer.

| Template id                                  | Hook(s)                        | Comparable Part 6 case | What happens                                                                   |
| -------------------------------------------- | ------------------------------ | ---------------------- | ------------------------------------------------------------------------------ |
| `cert201-set-charging-profile-all-evse`      | `set_charging_profile`         | TC_K_10_CSMS           | a `TxDefaultProfile` with `evseId` 0, `Accepted`                               |
| `cert201-set-charging-profile-recurring`     | `set_charging_profile`         | TC_K_19_CSMS           | a `Recurring` `Daily` `TxDefaultProfile` on EVSE 1, `Accepted`                 |
| `cert201-set-charging-profile-tx-running`    | `set_charging_profile`         | TC_K_60_CSMS           | a `TxProfile` with the running transaction's id, `Accepted`                    |
| `cert201-set-charging-profile-multiple`      | `set_charging_profile` (twice) | TC_K_70_CSMS           | a `TxDefaultProfile` on EVSE 1, then a `ChargingStationMaxProfile`, `Accepted` |
| `cert201-set-charging-profile-not-supported` | `set_charging_profile`         | TC_K_15_CSMS           | a `TxDefaultProfile`, answered with a CALLERROR `NotSupported`                 |

## Hook names

**Issue #1166.** Every node of the `cert16-*` and `cert201-*` templates that waits for a call only the CSMS can cause carries a `hook`: the `csmsCallTrigger`, `remoteStartTrigger`, `remoteStopTrigger` and `reservationTrigger` nodes (`HOOKED_NODE_TYPES`). The `csmsCallTrigger` nodes of the `cert16-*` and `cert201-*` templates carry a `hook`: the name of what makes the CSMS send the call. Without a hook runner the field changes nothing (the node waits, as before), so no run, golden fixture, template id or TCK contract test differs. The suite's driver can supply a runner that maps each name to a command of the operator's profile; a template whose hook is not in the profile is SKIP with the missing name (`scenarioNeeds` lists them).

| Hook                                                   | OCPP 1.6 call (`cert16-*`)            | OCPP 2.0.1 / 2.1 call (`cert201-*`)   | Used by                                                                                                          |
| ------------------------------------------------------ | ------------------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `remote_start`                                         | `RemoteStartTransaction`              | `RequestStartTransaction`             | tc010, tc011, tc026, tc059, `cert201-remote-start`, `cert201-remote-start-stop`, `cert201-remote-start-rejected` |
| `remote_stop`                                          | `RemoteStopTransaction`               | `RequestStopTransaction`              | tc011, tc012, tc028, `cert201-remote-stop`, `cert201-remote-start-stop`, `cert201-remote-stop-rejected`          |
| `reset_soft`, `reset_hard`                             | `Reset` Soft / Hard                   |                                       | tc014, tc013                                                                                                     |
| `reset_on_idle`, `reset_immediate`                     |                                       | `Reset` OnIdle / Immediate            | `cert201-reset-onidle`, `cert201-reset-immediate`                                                                |
| `get_configuration`                                    | `GetConfiguration`                    |                                       | tc019 (both)                                                                                                     |
| `change_configuration`                                 | `ChangeConfiguration`                 |                                       | tc021                                                                                                            |
| `get_variables`, `set_variables`                       |                                       | `GetVariables`, `SetVariables`        | `cert201-get-variables-*`, `cert201-set-variables-*`                                                             |
| `trigger_status_notification`                          | `TriggerMessage` (StatusNotification) | `TriggerMessage` (StatusNotification) | tc054, `cert201-trigger-message`                                                                                 |
| `trigger_message`                                      | `TriggerMessage` (answered Rejected)  | `TriggerMessage` (answered Rejected)  | tc055, `cert201-trigger-message-rejected`                                                                        |
| `unlock_connector`                                     | `UnlockConnector`                     | `UnlockConnector`                     | tc017, tc018, tc031, `cert201-unlock-ongoing-transaction`                                                        |
| `clear_cache`                                          | `ClearCache`                          | `ClearCache`                          | tc061, `cert201-clear-cache`                                                                                     |
| `reserve_now`                                          | `ReserveNow`                          | `ReserveNow`                          | `cert16-reservation-basic`, tc048-1..4, tc051, `cert201-cancel-reservation`, `cert201-reserve-now-*`             |
| `cancel_reservation`                                   | `CancelReservation`                   | `CancelReservation`                   | tc051, tc052, `cert201-cancel-reservation*`                                                                      |
| `send_local_list`                                      | `SendLocalList`                       | `SendLocalList`                       | tc043-1, -3, -4                                                                                                  |
| `send_local_list_full`, `send_local_list_differential` | `SendLocalList` Full / Differential   | `SendLocalList` Full / Differential   | tc043-5 (two nodes)                                                                                              |
| `get_local_list_version`                               | `GetLocalListVersion`                 | `GetLocalListVersion`                 | tc042-1, tc042-2                                                                                                 |
| `update_firmware`                                      | `UpdateFirmware`                      | `UpdateFirmware`                      | tc044-1..3                                                                                                       |
| `get_diagnostics`                                      | `GetDiagnostics`                      |                                       | tc045-1                                                                                                          |
| `set_charging_profile`                                 | `SetChargingProfile`                  | `SetChargingProfile`                  | tc056, tc057, tc066, tc067                                                                                       |
| `clear_charging_profile`                               | `ClearChargingProfile`                | `ClearChargingProfile`                | tc067                                                                                                            |
| `get_composite_schedule`                               | `GetCompositeSchedule`                | `GetCompositeSchedule`                | tc066                                                                                                            |

A `statusTrigger` waits for a connector status, not for a call. In `cert16-tc051` and `cert201-cancel-reservation` its `Available` follows the `CancelReservation` call that the `cancel_reservation` hook causes, so it needs no hook of its own; `templateHooks.test.ts` checks that every bundled template with a `statusTrigger` has a hooked node before it. With a hook, a `reservationTrigger` ignores a reservation that already stands (only a new one counts), and a `remoteStartTrigger` / `remoteStopTrigger` is event-driven, so a call that arrived before the wait was armed never satisfies it.

One name per action (plus the variant the template distinguishes: Soft / Hard, OnIdle / Immediate, Full / Differential, the answer the station is armed to give to a TriggerMessage). A hook that starts a transaction needs `OCPP_ID_TOKEN`, which is empty until a transaction runs: a profile supplies the token itself (for example from `id_tokens.valid`). The `cert16-*` and `cert201-*` templates keep their literals (`idTag`, payload conditions) as they are, since replacing one by a `profile` reference would change a run without a profile. Where a `$from: "profile.…"` would help later (the tag a `ReserveNow` or `RemoteStartTransaction` hook sends, the key a `GetConfiguration` asks for) is a follow-up, not part of this change.

### Payload contracts of the hook names

The names below serve the CSMS-initiated calls of the OCPP 2.0.1 Part 6 CSMS test cases (168 of the 251 start with a
call the CSMS under test must send). They are documented ahead of the templates that will use them, so a profile can
name them without a warning. `update_firmware`, `set_charging_profile`, `clear_charging_profile` and
`get_composite_schedule` from the table above also name the 2.x call. The same data is in
`packages/suite/src/hookContracts.ts` (`HOOK_CONTRACTS`); a test checks that each bundled `csmsCallTrigger` with a hook
waits for the call its contract names, on every OCPP version of the template.

**The contract.** A hook makes the CSMS send `OCPP_CALL_ACTION` with `OCPP_CALL_PAYLOAD`, the template's own example
of the call (its `csmsExpectations.calls[]` entry) with placeholders resolved (`<transactionId>`, `<now+Ns>`,
`<uploadUrl>`, `<firmwareUrl>`; a `connectorId` / `evseId` of 1 follows the profile). The **template chooses** the
fields listed under that heading: the CSMS sends them as the example gives them, because later steps or assertions of
the template depend on them. The **CSMS chooses** the fields under its heading (an id it generates, data only it holds);
the template does not depend on their value, at most on the station echoing it. `a | b` means one of them. A field
in neither column is optional and left to the CSMS. A template whose hook is not under `hooks` (and with no `default`)
is SKIP naming it, as for the names above; a template naming a hook that is in neither table is SKIP whatever the
profile has.

| Hook                           | OCPP 1.6 call        | OCPP 2.0.1 / 2.1 call        | Template chooses                                                                                                                              | CSMS chooses                                                     | Note                                                                                        |
| ------------------------------ | -------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `update_firmware` (2.x)        |                      | `UpdateFirmware`             | `firmware.location`, `firmware.retrieveDateTime`, `firmware.installDateTime`, `retries`, `retryInterval`                                      | `requestId`, `firmware.signingCertificate`, `firmware.signature` | `firmware.location` usually `<firmwareUrl>`                                                 |
| `set_charging_profile` (2.x)   |                      | `SetChargingProfile`         | `evseId`, `chargingProfile`                                                                                                                   |                                                                  | a TxProfile's `chargingProfile.transactionId` is `<transactionId>`                          |
| `clear_charging_profile` (2.x) |                      | `ClearChargingProfile`       | `chargingProfileId` \| `chargingProfileCriteria`                                                                                              |                                                                  |                                                                                             |
| `get_composite_schedule` (2.x) |                      | `GetCompositeSchedule`       | `evseId`, `duration`, `chargingRateUnit`                                                                                                      |                                                                  |                                                                                             |
| `set_display_message`          |                      | `SetDisplayMessage`          | `message.id`, `message.priority`, `message.state`, `message.message`, `message.startDateTime`, `message.endDateTime`, `message.transactionId` |                                                                  | `message.transactionId` is `<transactionId>` for a message bound to the running transaction |
| `change_availability`          | `ChangeAvailability` | `ChangeAvailability`         | 1.6: `connectorId`, `type`; 2.x: `operationalStatus`, `evse`                                                                                  |                                                                  | 2.x without `evse`: the whole station                                                       |
| `get_charging_profiles`        |                      | `GetChargingProfiles`        | `evseId`, `chargingProfile` (the criteria)                                                                                                    | `requestId`                                                      |                                                                                             |
| `customer_information`         |                      | `CustomerInformation`        | `report`, `clear`, `idToken` \| `customerIdentifier` \| `customerCertificate`                                                                 | `requestId`                                                      |                                                                                             |
| `get_display_messages`         |                      | `GetDisplayMessages`         | `id`, `priority`, `state`                                                                                                                     | `requestId`                                                      |                                                                                             |
| `install_certificate`          |                      | `InstallCertificate`         | `certificateType`                                                                                                                             | `certificate`                                                    | a PEM certificate the CSMS holds; its content is not judged                                 |
| `get_transaction_status`       |                      | `GetTransactionStatus`       | `transactionId`                                                                                                                               |                                                                  | `<transactionId>`, or absent to ask about queued messages in general                        |
| `get_monitoring_report`        |                      | `GetMonitoringReport`        | `monitoringCriteria`, `componentVariable`                                                                                                     | `requestId`                                                      |                                                                                             |
| `publish_firmware`             |                      | `PublishFirmware`            | `location`, `checksum`, `retries`, `retryInterval`                                                                                            | `requestId`                                                      | `location` usually `<firmwareUrl>`                                                          |
| `get_log`                      |                      | `GetLog`                     | `logType`, `log.remoteLocation`, `log.oldestTimestamp`, `log.latestTimestamp`, `retries`, `retryInterval`                                     | `requestId`                                                      | `log.remoteLocation` usually `<uploadUrl>`                                                  |
| `unpublish_firmware`           |                      | `UnpublishFirmware`          | `checksum`                                                                                                                                    |                                                                  |                                                                                             |
| `set_network_profile`          |                      | `SetNetworkProfile`          | `configurationSlot`, `connectionData`                                                                                                         |                                                                  | the CSMS may put the URL it serves into `connectionData.ocppCsmsUrl`                        |
| `reset_evse`                   |                      | `Reset` with `evseId`        | `type`, `evseId`                                                                                                                              |                                                                  |                                                                                             |
| `get_base_report`              |                      | `GetBaseReport`              | `reportBase`                                                                                                                                  | `requestId`                                                      |                                                                                             |
| `set_variable_monitoring`      |                      | `SetVariableMonitoring`      | `setMonitoringData`                                                                                                                           |                                                                  |                                                                                             |
| `set_monitoring_level`         |                      | `SetMonitoringLevel`         | `severity`                                                                                                                                    |                                                                  |                                                                                             |
| `get_installed_certificates`   |                      | `GetInstalledCertificateIds` | `certificateType`                                                                                                                             |                                                                  |                                                                                             |
| `delete_certificate`           |                      | `DeleteCertificate`          |                                                                                                                                               | `certificateHashData`                                            | of a certificate the station reported in a GetInstalledCertificateIds answer                |
| `clear_variable_monitoring`    |                      | `ClearVariableMonitoring`    |                                                                                                                                               | `id`                                                             | ids of monitors the station reported                                                        |
| `clear_display_message`        |                      | `ClearDisplayMessage`        | `id`                                                                                                                                          |                                                                  |                                                                                             |
| `set_monitoring_base`          |                      | `SetMonitoringBase`          | `monitoringBase`                                                                                                                              |                                                                  |                                                                                             |
| `get_report`                   |                      | `GetReport`                  | `componentCriteria`, `componentVariable`                                                                                                      | `requestId`                                                      |                                                                                             |
| `data_transfer`                | `DataTransfer`       | `DataTransfer`               | `vendorId`, `messageId`, `data`                                                                                                               |                                                                  |                                                                                             |

The 1.6 security extension calls (`GetLog`, `InstallCertificate`, `DeleteCertificate`, `GetInstalledCertificateIds`) are
not given 1.6 names here; the names above serve 2.x until a 1.6 template needs them.

## Hook-driven CSMS test cases

**Issue #1324.** Templates for the OCPP 2.0.1 Part 6 CSMS test cases that begin with a call only the CSMS can send, driven by
hook names of the table above. The hook makes the CSMS send the call (the payload is the template's own `csmsExpectations`
example, so one `default` hook command serves them all, as in `e2e/suite/profile.yaml`), the station answers, and the run
judges what the CSMS does with the message the station sends next: a `callresult_received` assertion, together with the
always-on response schema check. The call itself and the station's answer are asserted too, but they test the simulator,
so they are not cited (see [Specification coverage](#specification-coverage)). A profile that maps a hook name to a command of
its own must send the call `$OCPP_CALL_ACTION` / `$OCPP_CALL_PAYLOAD` name: `trigger_message` now stands for several
requested messages.

| Template id                              | Hook              | Comparable Part 6 case | The CSMS must                                                                                    | `specRefs` |
| ---------------------------------------- | ----------------- | ---------------------- | ------------------------------------------------------------------------------------------------ | ---------- |
| `cert201-trigger-meter-values-evse`      | `trigger_message` | TC_F_11_CSMS           | answer the MeterValues the station sends for EVSE 1                                              | none       |
| `cert201-trigger-meter-values-all`       | `trigger_message` | TC_F_12_CSMS           | answer the MeterValues the station sends for every EVSE                                          | none       |
| `cert201-trigger-transaction-event-evse` | `trigger_message` | TC_F_13_CSMS           | answer the TransactionEvent Updated (triggerReason Trigger) of the running transaction on EVSE 1 | none       |
| `cert201-trigger-transaction-event-all`  | `trigger_message` | TC_F_14_CSMS           | answer the same event, triggered without an EVSE                                                 | none       |
| `cert201-trigger-log-status`             | `trigger_message` | TC_F_15_CSMS           | answer LogStatusNotification Idle                                                                | none       |
| `cert201-trigger-firmware-status`        | `trigger_message` | TC_F_18_CSMS           | answer FirmwareStatusNotification Idle                                                           | none       |
| `cert201-trigger-heartbeat`              | `trigger_message` | TC_F_20_CSMS           | answer the Heartbeat (with `currentTime`, schema check)                                          | none       |
| `cert201-reset-no-transaction-onidle`    | `reset_on_idle`   | TC_B_20_CSMS           | answer the BootNotification after the reboot; `Accepted` is a warning-severity check             | none       |

Why no `specRefs`: the answers to MeterValues and TransactionEvent (J01.FR.18, J02.FR.19), to a Heartbeat (G02.FR.03) and
to a BootNotification (B01.FR.02) are each cited by one other template already, and a requirement is cited in one place
only; LogStatusNotification and FirmwareStatusNotification have no CSMS-side requirement in the list. The reset template
accepts any boot status as a pass (B02 and B03 let the CSMS answer `Pending` or `Rejected`) and warns on anything but
`Accepted`, which the test case expects of a station it already accepted. The transaction templates use the token
`CERT-TRG01` with role `valid`.

## OCPP 2.0.1 / 2.1 variants

Until the variants existed only the two `dataflow-*-201` templates targeted 2.x: the `cert16-*` set speaks 1.6 (its
assertions read `StartTransaction`, `idTagInfo`, `StatusNotification.status`) and the `resilience-*` assertions read 1.6
payloads. 32 templates copy the graph of a 1.6 template, which the engine runs unchanged on either version
([version-agnostic scenarios](../concepts/ocpp-versions-and-transports.md#version-agnostic-scenarios)), and swap what is
version specific: the `csmsExpectations` payloads (2.x `RequestStartTransaction`, `Reset` `Immediate` / `OnIdle`,
`ReserveNow` with `id` / `idToken` / `evseId`, `ChangeAvailability` `operationalStatus`), the Authorize answer
(`idTokenInfo`) and the assertions (`TransactionEvent` `Started` / `Ended` with `stoppedReason`, `connectorStatus`
`Occupied` / `Reserved` / `Unavailable`). All declare `ocppVersions: ["2.0.1", "2.1"]`: the wire shapes are the same in both,
and `templateExpectations.bun.test.ts` runs each of them on both versions against the fake CSMS, every assertion passing.
The golden wire fixtures pin the 2.0.1 run.

| Group (ids)                                                                                                                                    | Variant of                                         | What changes on 2.x                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `essential-cp-behavior-201`, `remote-start-auto-meter-201`, `full-charging-cycle-201`                                                          | the 1.6 general-purpose template                   | `RequestStartTransaction` / `RequestStopTransaction`; transactions are `TransactionEvent`s.                                                                                                                                           |
| `cert201-cold-boot`, `-charging-plugin-first`, `-charging-id-first`, `-ev-side-disconnect`                                                     | `cert16-tc001`, `tc003`, `tc004`, `tc005`          | `Occupied` instead of `Preparing` / `Charging`; `stoppedReason: EVDisconnected`.                                                                                                                                                      |
| `cert201-remote-start`, `-remote-start-stop`, `-remote-stop`, `-remote-start-rejected`, `-remote-stop-rejected`                                | `cert16-tc010`, `tc011`, `tc012`, `tc026`, `tc028` | `RequestStartTransaction` carries an `idToken`, a `remoteStartId` and an `evseId`; the transaction id is the charge point's UUID.                                                                                                     |
| `cert201-reset-immediate`, `-reset-onidle`                                                                                                     | `cert16-tc013`, `tc014`                            | `Immediate` ends the running transaction; `OnIdle` with one running is answered `Scheduled`.                                                                                                                                          |
| `cert201-unlock-ongoing-transaction`                                                                                                           | `cert16-tc017`                                     | An unlock during an authorized transaction is answered `OngoingAuthorizedTransaction`; the 1.6 `Unlocked` / `UnlockFailed` outcomes (`unlockOutcome`) do not exist, so `tc018` has no variant.                                        |
| `cert201-authorize-invalid`, `-authorize-expired`, `-authorize-blocked`                                                                        | `cert16-tc023-*`                                   | Answered with `idTokenInfo.status`; no `TransactionEvent` follows.                                                                                                                                                                    |
| `cert201-reserve-now-faulted`, `-occupied`, `-unavailable`, `-rejected`, `-cancel-reservation`, `-cancel-reservation-rejected`                 | `cert16-tc048-*`, `tc051`, `tc052`                 | `ReserveNow` with `id`, `expiryDateTime`, `idToken`, `evseId`.                                                                                                                                                                        |
| `cert201-trigger-message`, `-trigger-message-rejected`, `-clear-cache`, `-data-transfer`                                                       | `cert16-tc054`, `tc055`, `tc061`, `tc064`          | `TriggerMessage` names an `evse`; `ClearCache` is answered `Rejected` unless the authorization cache is enabled, so only its arrival is asserted.                                                                                     |
| `resilience-authorization-rejected-201`, `-connector-fault-recovery-201`, `-ev-disconnect-recovery-201`, `-temporary-unavailable-recovery-201` | the four 1.6 resilience templates                  | `connectorStatus`, `TransactionEvent` and `idTokenInfo` assertions; `ChangeAvailability` carries `operationalStatus` and an `evse`. `resilience-communication-loss-recovery` and `-power-loss-recovery` already ran on every version. |

The `cert201-*` ids carry no OCA test-case number: they are CP-side cases in the style of the 1.6 set, not a claim of
coverage of a numbered Part 6 case, and they are not part of the TCK id contract above. Cases whose 1.6 graph needs a 1.6-only
mechanism (the local list, firmware and diagnostics, smart-charging profiles, `unlockOutcome`) have no variant yet.

### Checks on answers that carry no status

Three `cert201-*` / `cert16-*` templates and two assertions on the charging-session templates judge a CSMS answer that has no status to
compare, so each `specRefs` entry fails the run when the CSMS breaks it (#1209). No profile state is needed beyond the `valid` token the
charging templates already use.

| Template                                                     | Requirement                            | Judged on                                                                                                                                                          |
| ------------------------------------------------------------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cert201-charging-plugin-first`, `cert201-charging-id-first` | `E01.FR.12`, `E02.FR.02` / `E03.FR.02` | the `TransactionEvent` that carries the `idToken` is answered with `idTokenInfo` whose `status` is `Accepted` (`idtag_info_status`; the schema leaves it optional) |
| `cert201-charging-plugin-first`                              | `J02.FR.19`                            | every `TransactionEvent` of the run is answered with a CALLRESULT (`callresult_received`, `occurrence: "all"`)                                                     |
| `cert201-meter-values`, `cert16-meter-values`                | `J01.FR.18`, `1.6:4.7`                 | the `MeterValues` the station sends outside a transaction is answered with a CALLRESULT                                                                            |
| `cert201-notify-event`                                       | `N07.FR.03`, `N08.FR.02`               | an alert and a periodic `NotifyEvent` are each answered with a CALLRESULT; the always-on response check fails an answer with any field but `customData`            |

`callresult_received` with `occurrence: "all"` needs at least one such CALL, so a run that never sent one cannot pass.

## Data-flow templates (`dataflow-*`)

Six templates that show off what a scenario can read and branch on (schema 1.7):
the `$from` roots `response`, `call` and `connector`, and `switch` cases written as
`$match` matchers. They need no certification setup; the CSMS only has to answer the way
the case being demonstrated needs. The `-16` / `-201` pairs differ only in the payload
shape (OCPP 1.6 `idTag` / `idTagInfo` against 2.0.1 `idToken` / `idTokenInfo`).

| Template id                                     | Shows                                                                                                                                                                                                                                                          |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dataflow-authorize-branch-16` / `-201`         | `ocppCall` Authorize, then a `switch` on `response.payload.idTagInfo.status` (`idTokenInfo` on 2.0.1): Accepted starts a session, `$match in` Blocked / Invalid / Expired, ConcurrentTx, and `default`.                                                        |
| `dataflow-call-error-handling`                  | `ocppCall` DataTransfer, then `response.kind`; on a result `response.payload.status`, on a CALLERROR `response.errorCode` with `$match` `in` / `endsWith` / `startsWith`. Each outcome reports itself with its own DataTransfer `messageId`. Version-agnostic. |
| `dataflow-charge-to-soc`                        | A bounded loop edge (schema 1.10): the `meter` step (7 s a pass) loops back to itself until `connector.power.soc` matches `$match gte 80` (`until`) or 2 hours (`forSeconds: 7200`) have passed, then stops the transaction. No `switch` node.                 |
| `dataflow-remote-start-reauthorize-16` / `-201` | `csmsCallTrigger` with `behavior: "replace"`, a `callResponse` Accepted, then Authorize with the tag read from the CALL (`$from call.payload.idTag`) and a `switch` on the answer. The session that follows starts with that same tag (#1079).                 |

The `cert16-tc023-*` templates are untouched: their ids are part of the TCK contract and
their golden frames pin them. `dataflow-authorize-branch-*` covers the same ground (one
Authorize, a different answer each time) in one file and reads the answer instead of
relying on a pre-registered tag per outcome. Each template is run by
`packages/core/src/test/goldenWire/dataflowTemplates.bun.test.ts` against the fake CSMS
with several answers, asserting the branch taken, and is validated with
`validateScenarioGraph` (no findings).

## Hook-driven CSMS test cases: firmware outcomes

**Issue #1324.** OCPP 2.0.1 Part 6 CSMS test cases of block L (and TC_K_44), driven by the existing `update_firmware`
and `get_composite_schedule` hook names. Each firmware template starts with a `useBehavior` node that sets
`default.firmware` (`train: true`, `stepMs: 1000`, and `failAt` or `reboot` where the case needs it), so the station
walks the 2.x status train to the outcome of the case. They judge the CSMS: it must answer every
`FirmwareStatusNotification`, and the `SecurityEventNotification` where one follows, with a CALLRESULT that passes the
response schema check. After `Installed` with a reboot the CSMS must answer the BootNotification; that it answers
`Accepted` (the case's validation) is a warning, since a CSMS may answer `Pending` to any boot. The dates and the
signing certificate are what our hook asks for, so L01.FR.11 and L01.FR.15 are not cited. TC_L_04 (RevokedCertificate)
is not built: the station has no revocation check to report it.

| Template id                                           | Hook(s)                  | Comparable Part 6 case | What happens                                                                                     |
| ----------------------------------------------------- | ------------------------ | ---------------------- | ------------------------------------------------------------------------------------------------ |
| `cert201-update-firmware-install-scheduled`           | `update_firmware`        | TC_L_02_CSMS           | `installDateTime` 5 s ahead: ..., `InstallScheduled`, `Installing`, `Installed`, then a boot     |
| `cert201-update-firmware-download-scheduled`          | `update_firmware`        | TC_L_03_CSMS           | `retrieveDateTime` 3 s ahead: `DownloadScheduled`, `Downloading`, ..., `Installed`, then a boot  |
| `cert201-update-firmware-invalid-certificate`         | `update_firmware`        | TC_L_05_CSMS           | answered `InvalidCertificate`; an `InvalidFirmwareSigningCertificate` security event follows     |
| `cert201-update-firmware-invalid-signature`           | `update_firmware`        | TC_L_06_CSMS           | `Downloading`, `Downloaded`, `InvalidSignature` and an `InvalidFirmwareSignature` security event |
| `cert201-update-firmware-download-failed`             | `update_firmware`        | TC_L_07_CSMS           | `Downloading`, `DownloadFailed`                                                                  |
| `cert201-update-firmware-install-verification-failed` | `update_firmware`        | TC_L_08_CSMS           | `Downloading`, `Downloaded`, `Installing`, `InstallVerificationFailed`                           |
| `cert201-update-firmware-installation-failed`         | `update_firmware`        | TC_L_09_CSMS           | `Downloading`, `Downloaded`, `Installing`, `InstallationFailed`                                  |
| `cert201-get-composite-schedule-station`              | `get_composite_schedule` | TC_K_44_CSMS           | the composite schedule of the whole station (`evseId` 0) for 300 s in A, `Accepted`              |

## `remote-start-timeout-fallback` (timeout edge, schema 1.8)

Waits 30 s for a `RemoteStartTransaction`. On the answer it starts a session with
automatic meter values; if the wait times out, its `kind: "timeout"` edge sets the
connector back to Available and ends instead of failing the run. Not a certification
case. Its golden frames pin the event path; the timeout path is covered by
`ScenarioExecutor.timeoutEdges.test.ts`
(see [Scenario format](../concepts/scenario-format.md)).

## Hook-driven CSMS test cases: charging profiles and a replaced update

**Issue #1324.** More OCPP 2.0.1 Part 6 CSMS test cases of blocks K and L on the existing `set_charging_profile`,
`clear_charging_profile` and `update_firmware` hook names. The charging-profile ones ask only that the CSMS sends the
calls: the profiles and criteria are what our hook asks for, and the station's answer (`Unknown` when nothing matches)
is the station's duty, so nothing is cited. Each uses a stack level of its own (a CSMS keeps the profiles of earlier
templates and may refuse a second one with the same purpose, EVSE and stack level), and the clear criteria use stack
levels from 1, the minimum of `ClearChargingProfileType.stackLevel`. The firmware one judges the CSMS: it must answer
every `FirmwareStatusNotification` of both requests with a CALLRESULT that passes the response schema check. Its
`useBehavior` node sets `default.firmware` `train: true` and `stepMs: 3000`, and a 1 s delay after the first request
lets it report `Downloading`, so the second request arrives while the first downloads and is answered `AcceptedCanceled` (L01.FR.24). TC_K_02 (a TxProfile with no transaction) is not built:
a TxProfile carries the `transactionId` it applies to, and the case has none to give.

| Template id                                  | Hook(s)                                          | Comparable Part 6 case | What happens                                                                     |
| -------------------------------------------- | ------------------------------------------------ | ---------------------- | -------------------------------------------------------------------------------- |
| `cert201-set-charging-profile-station-max`   | `set_charging_profile`                           | TC_K_03_CSMS           | an absolute `ChargingStationMaxProfile` for `evseId` 0, `Accepted`               |
| `cert201-set-charging-profile-replace`       | `set_charging_profile` (twice)                   | TC_K_04_CSMS           | profile 204 with 8 A, then the same id and stack level with 6 A, both `Accepted` |
| `cert201-clear-charging-profile-by-criteria` | `set_charging_profile`, `clear_charging_profile` | TC_K_06_CSMS           | profile 206 cleared by EVSE, purpose and stack level 2, `Accepted`               |
| `cert201-clear-charging-profile-unknown`     | `clear_charging_profile`                         | TC_K_08_CSMS           | stack level 3 with no profile installed, `Unknown`                               |
| `cert201-update-firmware-accepted-canceled`  | `update_firmware` (twice)                        | TC_L_10_CSMS           | request 202 replaces 201 while it downloads; 202 walks to `Installed`            |

## `parallel-heartbeat-session` (parallel / join, schema 1.9)

A `parallel` node runs a three-Heartbeat branch next to a `RemoteStartTransaction` session
(start, meter values); a `join` with `mode: "all"` waits for both branches, then the run
ends. Not a certification case. Its golden frames pin one run (the fake CSMS answers the
heartbeats and sends the remote start); see
[Scenario format](../concepts/scenario-format.md) for `parallel` / `join`.

## Hook-driven CSMS test cases: smart charging and firmware

**Issue #1324.** OCPP 2.0.1 Part 6 CSMS test cases of blocks K and L, driven by existing hook names (the 2.x column of
[Hook names](#hook-names)). The smart-charging ones ask only that the CSMS sends the calls; the profile, the id and the
schedule request are what our own hook asks for, so K01.FR.31, K10.FR.02 and K08.FR.01 are not cited. The firmware one
also judges the CSMS: it must answer each of the four `FirmwareStatusNotification`s the station sends with a CALLRESULT
that passes the response schema check. L01.FR.11 (the CSMS includes the signing certificate) is about the call our hook
dictates and is not cited either; the example has no `signingCertificate`, so the simulated update runs without a
manufacturer root certificate. The 2.x firmware status train is opt-in, so the template starts with a `useBehavior`
node that sets `default.firmware` `train: true` and `stepMs: 1000`.

| Template id                               | Hook(s)                                          | Comparable Part 6 case | What happens                                                                      |
| ----------------------------------------- | ------------------------------------------------ | ---------------------- | --------------------------------------------------------------------------------- |
| `cert201-set-charging-profile-tx-default` | `set_charging_profile`                           | TC_K_01_CSMS           | a `TxDefaultProfile` (id 201, 10 A) for EVSE 1, answered `Accepted`               |
| `cert201-clear-charging-profile-by-id`    | `set_charging_profile`, `clear_charging_profile` | TC_K_05_CSMS           | the profile installed first is cleared by `chargingProfileId` only, `Accepted`    |
| `cert201-get-composite-schedule-evse`     | `get_composite_schedule`                         | TC_K_43_CSMS           | the composite schedule of EVSE 1 for 300 s in A, `Accepted`                       |
| `cert201-update-firmware-installed`       | `update_firmware`                                | TC_L_01_CSMS           | `Downloading`, `Downloaded`, `Installing`, `Installed`, each answered by the CSMS |

## Resilience templates (`resilience-*`)

Six assertion-driven scenarios for operational failures and their recovery
(#444). They add no fault mechanism of their own: a fault is either an event
the scenario reports itself (a `Faulted` status), a normal operator action
(`ChangeAvailability`, an idTag the CSMS blocks, pulling the cable), or an
injection through an existing primitive — [network simulation](../concepts/network-simulation.md)
(`network_sim.disconnect.trigger`, or any socket drop) and the
[power-loss](../concepts/power-loss.md) primitive (`power.loss` / `power.restore`,
#455). A `connectionTrigger` only observes, so the injection is the operator's
(or a test's). Each ends in the run's machine-readable verdict
(`conformanceVerdict` / `verdict` of the [run report](../concepts/scenario-format.md#assertions--verdicts)).
Like the `cert16-*` templates they auto-start on connect; use
`run_scenario_template { "once": true }` to run one deliberately.

| Template id                                 | Fault                                                               | Passes when                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `resilience-communication-loss-recovery`    | Operator cuts the connection while the connector is Available       | After the drop, the reconnect and Available again, a DataTransfer probe (`org.ocpp-cp-sim.resilience` / `link-probe`) went out over the recovered link. No BootNotification is asserted: OCPP-J 1.6 §5.4 and 2.x Part 4 §5.4 say a station SHOULD NOT send one on a plain reconnect unless its boot data changed. Version-agnostic (run on 1.6 and 2.0.1). |
| `resilience-connector-fault-recovery`       | The scenario reports `Faulted` / `GroundFailure`, holds 3 s, clears | Both StatusNotifications were sent; the fault carries `errorCode: GroundFailure` (1.6 payload).                                                                                                                                                                                                                                                            |
| `resilience-ev-disconnect-recovery`         | The cable is pulled mid-charge                                      | `StopTransaction` with reason `EVDisconnected` after `StartTransaction` (1.6 §4.10) and the connector Available again.                                                                                                                                                                                                                                     |
| `resilience-temporary-unavailable-recovery` | CSMS sends `ChangeAvailability` Inoperative, then Operative         | Both calls arrived; the connector reported Unavailable, then Available (1.6 payload for the statuses).                                                                                                                                                                                                                                                     |
| `resilience-authorization-rejected`         | The idTag `RESIL-BLK` is Blocked on the CSMS (operator prepares it) | `Authorize` was answered `Blocked` and no `StartTransaction` followed (1.6 payload).                                                                                                                                                                                                                                                                       |
| `resilience-power-loss-recovery`            | Operator calls `power.loss`, then `power.restore`, during a session | A BootNotification and then a StatusNotification went out after the power came back. Independent of resume / end.                                                                                                                                                                                                                                          |

Their `csmsExpectations` say what the operator injects (`simulatorSteps`: `disconnect` / `connect` for the two link cuts).
The four that read 1.6 payloads have `-201` variants (see [OCPP 2.0.1 / 2.1 variants](#ocpp-201--21-variants)).
Assertions on the 1.6 payload shape (`StatusNotification.status`,
`StopTransaction.reason`, `idTagInfo`) make those templates 1.6 scenarios; the
communication-loss and power-loss ones only look at action names. Checks run
through `packages/core/src/test/goldenWire/resilienceTemplates.bun.test.ts`
(each template against the fake CSMS, with the injection the table names,
passing, and failing on an empty transcript) next to the usual per-template
golden frames.

## Hook-driven CSMS test cases: the call only

**Issue #1324.** Templates for OCPP 2.0.1 Part 6 CSMS test cases that ask only that the CSMS sends a call: the station
answers, and no message follows that the CSMS must answer. A hook of the table in [Hook names](#hook-names) makes the CSMS
send the call (the payload is the template's own `csmsExpectations` example, so one `default` hook command serves them,
as in `e2e/suite/profile.yaml`). The run fails when the call never comes. What the call carries is what our own hook
asked for, so these templates test the simulator's side of the exchange and cite no requirement.

| Template id                                  | Hook                     | Comparable Part 6 case | The station answers                                                   |
| -------------------------------------------- | ------------------------ | ---------------------- | --------------------------------------------------------------------- |
| `cert201-get-variables-single`               | `get_variables`          | TC_B_06_CSMS           | the value of `OCPPCommCtrlr.OfflineThreshold`                         |
| `cert201-get-variables-multiple`             | `get_variables`          | TC_B_07_CSMS           | the values of `OfflineThreshold` and `AuthCtrlr.AuthorizeRemoteStart` |
| `cert201-set-variables-single`               | `set_variables`          | TC_B_09_CSMS           | `Accepted` for `OfflineThreshold` = `123`                             |
| `cert201-set-variables-multiple`             | `set_variables`          | TC_B_10_CSMS           | `Accepted` for both, `AuthorizeRemoteStart` = `false`                 |
| `cert201-clear-authorization-cache-rejected` | `clear_cache`            | TC_C_38_CSMS           | `Rejected` (armed with a `responseOverride`)                          |
| `cert201-get-local-list-version-listed`      | `get_local_list_version` | TC_D_08_CSMS           | `versionNumber` 3 (armed)                                             |
| `cert201-get-local-list-version-empty`       | `get_local_list_version` | TC_D_09_CSMS           | `versionNumber` 0 (armed)                                             |
| `cert201-trigger-not-implemented`            | `trigger_message`        | TC_F_27_CSMS           | `NotImplemented` (armed)                                              |

The ids do not contain an existing id (`--select` matches a substring), so a selection that names an existing template
still runs only that one.

## RPC robustness templates (`rpc-*`)

Eight templates that check how the **CSMS** handles a bad message (#1169), tagged
`rpc` and left out of the default set: `suite run --tag rpc` runs them
(`--ocpp-version OCPP-1.6J` or `OCPP-2.0.1`). They need no CSMS action and no hook. Each sends
the bad message with a [`rawFrame`](../concepts/scenario-format.md#rawframe-and-stationreboot-notes) node and judges the
outcome with a `callerror_code` assertion. A second assertion checks that the station is still usable: the template waits
until the station is connected and Available again (after a reconnect, when the CSMS closed the socket) and sends a Heartbeat that
must be answered with a CALLRESULT.

| Case (`rpc-<case>-16` / `-201`) | Sends                                          | Version | Passes (CALLERROR)                                                    | Warns                                                                                                     | Socket closed / silence | Clause                                                                                                                                              |
| ------------------------------- | ---------------------------------------------- | ------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unknown-action`                | `[2,"rpc-unknown-1","NoSuchAction",{}]`        | 1.6     | `NotImplemented`                                                      | `NotSupported`                                                                                            | fail / fail             | OCPP-J 1.6 §4.2.3 Table 7 (NotImplemented); errata sheet 3.3 (a failure to process is reported with a CallError)                                    |
|                                 |                                                | 2.0.1   | `NotImplemented`                                                      | `NotSupported`                                                                                            | warn / warn             | OCPP 2.0.1 Part 4 §4.1.7 (the server SHALL answer a CALLERROR) against §4.2.3 (it may drop a message that is not valid OCPP); §4.3 Table 8          |
| `malformed-frame`               | `[2,"rpc-malformed-1","Heartbeat",{` (cut off) | 1.6     | `FormationViolation`, `ProtocolError`, `GenericError`                 | none                                                                                                      | warn / warn             | OCPP-J 1.6 §4.2.3 Table 7 and errata 3.3; the specification does not say how a corrupt frame is answered, so closing and silence only warn          |
|                                 |                                                | 2.0.1   | `RpcFrameworkError`, `FormatViolation`, `ProtocolError`               | `GenericError`                                                                                            | warn / warn             | OCPP 2.0.1 Part 4 §4.2.3 (a corrupt message: no invalid JSON in the answer, id `-1` when unreadable; invalid messages may be dropped); §4.3 Table 8 |
| `invalid-payload`               | `[2,"rpc-invalid-1","Authorize",{}]`           | 1.6     | `OccurenceConstraintViolation`, `FormationViolation`, `ProtocolError` | `OccurrenceConstraintViolation`, `TypeConstraintViolation`, `PropertyConstraintViolation`, `GenericError` | fail / fail             | OCPP-J 1.6 §4.2.3 (a missing mandatory field is a reason for a CallError) and Table 7; errata 3.3                                                   |
|                                 |                                                | 2.0.1   | `OccurrenceConstraintViolation`, `FormatViolation`, `ProtocolError`   | `OccurenceConstraintViolation`, `TypeConstraintViolation`, `PropertyConstraintViolation`, `GenericError`  | warn / warn             | OCPP 2.0.1 Part 4 §4.1.7 (SHALL answer a CALLERROR) against §4.2.3 (may drop a non-conforming message); §4.3 Table 8                                |
| `reconnect-after-reboot`        | the station reboots itself (`stationReboot`)   | both    | BootNotification `Accepted`, Heartbeat answered with a CALLRESULT     | none                                                                                                      | not applicable          | OCPP 1.6 Part 2 §4.2 Boot Notification; OCPP 2.0.1 Part 2 B01.FR.02, B01.FR.03                                                                      |

In every case a CALLRESULT fails, and so does any code outside both lists. A CALLERROR whose message id is not the id of the frame passes
only as a warning; `-1` counts as the right id only for a frame whose id cannot be read (the cut-off frame, Part 4 §4.2.3; OCPP-J 1.6 has no such
rule), so for a frame with a readable id `-1` or an empty id is a warning too. A CALLERROR with another id is not taken as the answer (it may belong
to another call of the station): the case ends as silence, with the wait ("within 5000 ms") and the stray code and id in the detail. After an answer the node
listens for a settle window of 300 ms, so a CSMS that answers and closes at once is seen to close; the template then waits for the reconnect before the
Heartbeat, and the close after the answer is shown in the detail without changing the verdict. A close during the Heartbeat itself fails. The code sets are data
(`errorCodes`, `warnCodes`, `onClosed`, `onNoAnswer` in each template's `callerror_code` assertion), so a reviewer changes a row by editing the
JSON. `reconnect-after-reboot` needs a CSMS that accepts the station at once: a `Pending` or `Rejected` BootNotification answer fails `boot-accepted`.
The codes are spelled as each version spells them: 1.6 `FormationViolation` and `OccurenceConstraintViolation` (OCPP-J 1.6 Table 7,
kept by errata 5.1 and 5.2), 2.0.1 `FormatViolation` and `OccurrenceConstraintViolation` (Part 4 Table 8); they match
the SDK's `rpcErrorCodes` (`@open-ocpp-stack/ocpp-ts`). (Part 2 writes `OccurenceConstraintViolation` in B06.FR.16, B08.FR.17 and N06.FR.06; Table 8 has the
double r.) The other version's spelling of the occurrence code fails: it is not a code of the dialect, and the check of the CSMS's answers (#1167) names it so.

The templates provoke a lost connection on purpose (the CSMS may close the socket, the reboot template closes it itself). `suite run`
allows that for a template that declares it with a `connectionTrigger` node (`expectsDisconnect`) and keeps failing every other template on
a lost connection. The CSMS answers are still [validated](../concepts/scenario-format.md#assertions--verdicts) (#1167); a CALLRESULT to a
call with no known response schema is not judged.

<!-- station-csms-checks:start -->

## Station-initiated CSMS checks

**Issue #1213.** Templates that play the charging station of a station-initiated CSMS test case of OCPP 2.0.1 Part 6 (and the
OCPP 1.6 sections a CSMS can be judged on without a hook). Each sends what the case describes through `ocppCall` nodes and is judged
only on the CSMS's answers: a `callresult_received` assertion per judged message (a CALLERROR or no answer fails) together with the
suite's always-on check of the answer against its response schema (an empty response for NotifyEvent, a date-time for `currentTime`).
The test cases ask nothing more of the CSMS than to answer, so no field of an answer is asserted and a CSMS that conforms passes. They
need no hook and no CSMS action, belong to the default set like the other `cert201-*` / `cert16-*` templates, and leave the
station's own state alone (`applyResponse` is off). A transaction that starts by authorization carries the token `TCCHEAP0001` with the role
`valid` (`csmsExpectations.tokens`): a profile replaces it by its own valid token, without one the literal stays, and either way whatever
`idTokenInfo` the CSMS answers passes.

- The messages carry literal timestamps (in the past) and literal transaction ids, since a scenario cannot make up a unique id: a second run
  against the same CSMS reuses them. A template that opens a transaction ends it (a TransactionEvent `Ended`, or StopTransaction), and one that
  reports the connector occupied reports it available again; those clean-up messages are not judged.
- The comparable Part 6 case is named here only; the ids carry no test-case number (as for the other `cert201-*` ids) and `specRefs`
  cite requirements, not test cases. Where the requirements of a use case bind only the station (K12, K13), the template cites none.
- `stationCsmsChecks.bun.test.ts` runs each template against a scripted CSMS: it passes when every message is answered and fails when one
  judged message is answered with a CALLERROR; for a sample of templates it also fails a CALLRESULT that breaks the response schema (a
  NotifyEventResponse that is not empty, a `currentTime` that is not a date-time), through the always-on check alone.

| Template                                                | Comparable Part 6 case (2.0.1) or section (1.6) | Sends (in order)                                                                                                                                                                                                                                                                                                                           | `specRefs`                            |
| ------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------- |
| `cert201-lock-failure-event`                            | TC_G_20                                         | NotifyEvent (lock failure)                                                                                                                                                                                                                                                                                                                 | `G05.FR.03`                           |
| `cert201-alert-event-hardwired-monitor`                 | TC_N_21                                         | NotifyEvent (HardWiredMonitor)                                                                                                                                                                                                                                                                                                             | `N07.FR.03`                           |
| `cert201-alert-event-write-only`                        | TC_N_48                                         | NotifyEvent (empty actualValue)                                                                                                                                                                                                                                                                                                            | `N07.FR.03`                           |
| `cert201-alert-event-cleared`                           | TC_N_49                                         | NotifyEvent (cleared)                                                                                                                                                                                                                                                                                                                      | `N07.FR.03`                           |
| `cert201-external-limit-set`                            | TC_K_48                                         | NotifyChargingLimit (EMS)                                                                                                                                                                                                                                                                                                                  | none                                  |
| `cert201-external-limit-cleared`                        | TC_K_50                                         | ClearedChargingLimit (EMS)                                                                                                                                                                                                                                                                                                                 | none                                  |
| `cert201-external-limit-cleared-transaction`            | TC_K_51                                         | TransactionEvent Started; TransactionEvent Updated (Charging); ClearedChargingLimit (EMS); TransactionEvent Updated (ChargingRateChanged); TransactionEvent Ended (clean-up), not judged                                                                                                                                                   | `J02.FR.19`                           |
| `cert201-custom-data`                                   | TC_P_03                                         | StatusNotification (customData); TransactionEvent (customData); TransactionEvent Ended (clean-up), not judged; StatusNotification Available (clean-up), not judged                                                                                                                                                                         | `J02.FR.19`                           |
| `cert201-transaction-start-ev-detected`                 | TC_E_12                                         | TransactionEvent Started (EVDetected); TransactionEvent Ended (clean-up), not judged                                                                                                                                                                                                                                                       | `J02.FR.19`                           |
| `cert201-transaction-stop-ev-connect-timeout`           | TC_E_39                                         | TransactionEvent Started (Authorized); TransactionEvent Ended (EVConnectTimeout, Timeout)                                                                                                                                                                                                                                                  | `J02.FR.19`                           |
| `cert201-transaction-stop-ev-departed`                  | TC_E_19                                         | TransactionEvent Started (EVDetected); TransactionEvent Updated (EVCommunicationLost); TransactionEvent Ended (EVDeparted, Local)                                                                                                                                                                                                          | `J02.FR.19`                           |
| `cert201-transaction-stop-energy-transfer-ended`        | TC_E_08                                         | TransactionEvent Started (CablePluggedIn); TransactionEvent Updated (Charging); TransactionEvent Updated (StopAuthorized); TransactionEvent Ended (ChargingStateChanged, Local)                                                                                                                                                            | `J02.FR.19`                           |
| `cert201-transaction-stop-suspended-ev`                 | TC_E_22                                         | TransactionEvent Started (CablePluggedIn); TransactionEvent Updated (Charging); TransactionEvent Ended (ChargingStateChanged, StoppedByEV)                                                                                                                                                                                                 | `J02.FR.19`                           |
| `cert201-transaction-stop-local-authorized`             | TC_E_07                                         | TransactionEvent Started (CablePluggedIn); TransactionEvent Updated (Charging); TransactionEvent Ended (StopAuthorized, Local)                                                                                                                                                                                                             | `J02.FR.19`                           |
| `cert201-transaction-start-ev-not-ready`                | TC_E_38                                         | TransactionEvent Started (Authorized); TransactionEvent Updated (CablePluggedIn); TransactionEvent Updated (SuspendedEV); TransactionEvent Ended (clean-up), not judged                                                                                                                                                                    | `J02.FR.19`                           |
| `cert201-transaction-seqno-restart`                     | TC_E_53                                         | TransactionEvent Started (CablePluggedIn); TransactionEvent Updated (Charging); TransactionEvent Ended (EVCommunicationLost, EVDisconnected); TransactionEvent Started (CablePluggedIn); TransactionEvent Updated (Charging); TransactionEvent Ended (EVCommunicationLost, EVDisconnected)                                                 | `J02.FR.19`                           |
| `cert201-transaction-ev-side-disconnect-suspend`        | TC_E_26                                         | TransactionEvent Started (CablePluggedIn); TransactionEvent Updated (Charging); TransactionEvent Updated (EVCommunicationLost); StatusNotification Available; NotifyEvent AvailabilityState Available; TransactionEvent Updated (CablePluggedIn); TransactionEvent Updated (Charging again); TransactionEvent Ended (clean-up), not judged | `J02.FR.19`                           |
| `cert201-clock-aligned-values-transaction`              | TC_J_02                                         | TransactionEvent Started (CablePluggedIn); TransactionEvent Updated (Charging); MeterValues (EVSE 0, Sample.Clock); NotifyEvent (Periodic, FiscalMetering); TransactionEvent Updated (MeterValueClock); TransactionEvent Ended (clean-up), not judged                                                                                      | `J01.FR.18`, `J02.FR.19`, `N08.FR.02` |
| `cert201-clock-aligned-values-ended`                    | TC_J_03                                         | TransactionEvent Started (CablePluggedIn); TransactionEvent Updated (Charging); TransactionEvent Ended (with meter values)                                                                                                                                                                                                                 | `J02.FR.19`                           |
| `cert201-clock-aligned-values-signed`                   | TC_J_04                                         | TransactionEvent Started (CablePluggedIn); TransactionEvent Updated (Charging); TransactionEvent Ended (with meter values)                                                                                                                                                                                                                 | `J02.FR.19`                           |
| `cert201-transaction-begin-meter-value`                 | TC_J_07                                         | TransactionEvent Started (CablePluggedIn); TransactionEvent Ended (clean-up), not judged                                                                                                                                                                                                                                                   | `J02.FR.19`                           |
| `cert201-transaction-begin-evse-unknown`                | TC_J_08                                         | TransactionEvent Started (Authorized, no EVSE); TransactionEvent Updated (CablePluggedIn, Transaction.Begin); TransactionEvent Updated (Charging); TransactionEvent Ended (clean-up), not judged                                                                                                                                           | `J02.FR.19`                           |
| `cert201-sampled-values-updated`                        | TC_J_09                                         | TransactionEvent Started (CablePluggedIn); TransactionEvent Updated (Charging); TransactionEvent Updated (MeterValuePeriodic 1); TransactionEvent Updated (MeterValuePeriodic 2); TransactionEvent Updated (MeterValuePeriodic 3); TransactionEvent Ended (clean-up), not judged                                                           | `J02.FR.19`                           |
| `cert201-sampled-values-ended`                          | TC_J_10                                         | TransactionEvent Started (CablePluggedIn); TransactionEvent Updated (Charging); TransactionEvent Ended (with meter values)                                                                                                                                                                                                                 | `J02.FR.19`                           |
| `cert201-sampled-values-signed`                         | TC_J_11                                         | TransactionEvent Started (CablePluggedIn); TransactionEvent Updated (Charging); TransactionEvent Ended (with meter values)                                                                                                                                                                                                                 | `J02.FR.19`                           |
| `cert16-diagnostics-status-notification`                | 1.6 section 4.4                                 | DiagnosticsStatusNotification (UploadFailed)                                                                                                                                                                                                                                                                                               | `1.6:4.4`                             |
| `cert16-firmware-status-notification`                   | 1.6 section 4.5                                 | FirmwareStatusNotification (DownloadFailed)                                                                                                                                                                                                                                                                                                | `1.6:4.5`                             |
| `cert16-transaction-delivered-late`                     | 1.6 sections 3.7, 4.10                          | StartTransaction (in the past); StopTransaction (in the past)                                                                                                                                                                                                                                                                              | `1.6:3.7`, `1.6:4.10`                 |
| `cert16-time-notation`                                  | 1.6 section 3.15                                | StatusNotification (timestamp +09:00, fractional); MeterValues (timestamp -05:30, fractional); Heartbeat                                                                                                                                                                                                                                   | `1.6:3.15`                            |
| `cert201-transaction-start-power-path-closed`           | TC_E_01                                         | Authorize (valid token); StatusNotification Occupied; NotifyEvent AvailabilityState Occupied; TransactionEvent Started (ChargingStateChanged, SuspendedEVSE); TransactionEvent Updated (Charging); TransactionEvent Ended (clean-up), not judged; StatusNotification Available (clean-up), not judged                                      | `C01.FR.07`, `J02.FR.19`              |
| `cert201-transaction-start-energy-transfer`             | TC_E_02                                         | Authorize (valid token); StatusNotification Occupied; NotifyEvent AvailabilityState Occupied; TransactionEvent Started (ChargingStateChanged, Charging); TransactionEvent Ended (clean-up), not judged; StatusNotification Available (clean-up), not judged                                                                                | `C01.FR.07`, `J02.FR.19`              |
| `cert201-transaction-start-data-signed`                 | TC_E_11                                         | Authorize (valid token); StatusNotification Occupied; NotifyEvent AvailabilityState Occupied; TransactionEvent Started (SignedDataReceived); TransactionEvent Updated (Charging); TransactionEvent Ended (clean-up), not judged; StatusNotification Available (clean-up), not judged                                                       | `C01.FR.07`, `J02.FR.19`              |
| `cert201-transaction-stop-ev-side-deauthorized`         | TC_E_17                                         | TransactionEvent Started (CablePluggedIn); TransactionEvent Updated (Charging); TransactionEvent Updated (SuspendedEV); TransactionEvent Ended (EVCommunicationLost, EVDisconnected)                                                                                                                                                       | `J02.FR.19`                           |
| `cert201-transaction-stop-ev-disconnected-station-side` | TC_E_14                                         | TransactionEvent Started (CablePluggedIn); TransactionEvent Updated (Charging); TransactionEvent Updated (StopAuthorized); StatusNotification Available; NotifyEvent AvailabilityState Available; TransactionEvent Ended (EVCommunicationLost, EVDisconnected)                                                                             | `J02.FR.19`                           |

<!-- station-csms-checks:end -->

## Tariff and cost templates (`tariff-*`)

Two OCPP 2.0.1 / 2.1 templates that check how the **CSMS** reports cost (block I), tagged `tariff` and left out of the
default set: `suite run --tag tariff --ocpp-version OCPP-2.0.1` runs them. They need a CSMS that holds a tariff for the token
(the `valid` role of the profile) and no hook. The station keeps what the CSMS sent on the connector
([Tariff and cost](../concepts/tariff-and-cost.md)), and a `switch` on `{ "$from": "connector.tariffCost…" }` with the single case
`{ "$match": { "exists": true } }` judges it: a missing value fails the run.

| Template id               | Flow of        | Fails when                                                                                                                                   | `specRefs`  |
| ------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `tariff-running-cost-201` | `TC_I_01_CSMS` | after two periodic meter values the connector has no running cost (neither a CostUpdated nor a `totalCost` in an answer to an Updated event) | `I02.FR.01` |
| `tariff-final-cost-201`   | `TC_I_02_CSMS` | the answer to the Ended event has no `totalCost` (`0` for a free transaction passes)                                                         | `I03.FR.02` |

## Station option templates (`station-option-*`)

Three OCPP 2.0.1 templates that use the `stationOption` node to set a [station option](../concepts/control-plane.md#station-options) for the
length of the run, tagged `station-option` and left out of the default set: `suite run --tag station-option --ocpp-version
OCPP-2.0.1` runs them. Each one fails when the option was not in force, so a pass shows the option took effect.

| Template id                                   | Option                      | Fails when                                                                                        |
| --------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------- |
| `station-option-boot-every-reconnect-201`     | `boot.onReconnect: always`  | no BootNotification follows the reconnect                                                         |
| `station-option-switch-mid-run-201`           | `boot.onReconnect: always`  | no BootNotification follows the switch made in the middle of the run                              |
| `station-option-reservation-lost-on-boot-201` | `reservations.lostOn: boot` | the wait for Available after the reboot times out (the reservation was kept), which fails the run |

They carry no `specRefs`: the requirements they exercise (`B01.FR.01`, `B01.FR.13`, `B11.FR.05`) bind the station, not the
CSMS, and the spec coverage table counts CSMS-side requirements only.

The first two need the connection to drop and come back (cut it from the CSMS side or with a manual-disconnect rule); the
third needs the CSMS to send a ReserveNow for EVSE 1.

## Specification coverage

A template may list `specRefs`: ids of specification requirements (`"B01.FR.02"` for OCPP 2.0.1, the functional requirement ids of Part 2;
`"1.6:4.2"` for OCPP 1.6, the section number; `"2.0.1J:4.2.3"` and `"1.6J:4.2.3"` for the OCPP-J sections). **A template cites a
requirement only if its run would fail or warn when the CSMS breaks it**, through one of its own assertions or through the suite's always-on
response validation. A message that merely appears in the flow is not coverage, and neither is a call the template's own hook makes the CSMS
send: that proves the simulator can send it, not that the CSMS decided anything. An answer that must follow from the state the profile sets
up in the CSMS (a blocked token is refused) is a CSMS duty and does count. A requirement every template would satisfy through general
response validation is cited in one place only (the Heartbeat response content, `G02.FR.03`, in `rpc-reconnect-after-reboot-201`). A requirement a template's own assertion judges (the authorization status of a StartTransaction,
`1.6:4.8`; the answer to a StopTransaction, `1.6:4.10`) is cited by every template that judges it. A `cert16-*` or `cert201-*` template that
only tests the _station_ with the CSMS as the driver (what it answers to a call a hook made the CSMS send) has no `specRefs`; the ones that
check a CSMS duty (the authorize templates, the charging sessions, the answers to notifications) carry theirs, and so do the `rpc-*`
templates.

- The lists are `docs/spec-requirements/ocpp-16.json`, `ocpp-201.json`, `ocpp-j-16.json` and `ocpp-j-201.json`: ids, a block, which side the
  requirement binds (`csms`, `station`, `both`) and, for `csms` and `both`, whether it can be judged on the wire; nothing else. For 1.6 and 2.0.1, a first classification (a text heuristic, partly reviewed by hand) was compared with a second one made by reading every row, and each disagreement was decided by the text; the OCPP-J sections were classified once, by reading. The flags are still our own judgement, not the
  specification's. 2.0.1 is Edition 4 with errata 2026-11.
- The OCPP-J lists hold **sections**, not single requirements: one citation covers a section only partly. Errata items of the OCPP-J 1.6
  errata sheet have ids like `1.6J:errata-3.3`. The table shows each list as its own version.
- The table counts a requirement only if it binds the CSMS (`csms`, `both`) and can be judged on the wire; the other requirements are shown
  as left out, in two columns. Citing a requirement that binds only the station, or that cannot be judged on the wire, is an error.
- **What the table does not say:** a covered requirement is checked in one situation (one token, one message, one profile state), not proven in
  general. A CSMS that passes the template can still break the requirement elsewhere.
- OCPP 2.1 has no list: a template that also declares 2.1 cites the 2.0.1 ids.
- These ids are specification requirements only. Test-case ids of the certification programme are a different catalogue (#1114) and do not
  belong in `specRefs`.
- `suite run` prints the `specRefs` of a template next to its failure (terminal, `--json`, JUnit, HTML, Markdown).

`bun run coverage:spec` prints the table and the uncovered ids; `--write` regenerates the table below; `--check` (CI) fails on a stale
table, an unknown id, a duplicate or a bad citation.

<!-- spec-coverage:start -->

**OCPP 1.6** (57 requirement ids)

| Block     | CSMS-side, wire-testable | Covered | Left out: station only | Left out: not wire-testable |
| --------- | -----------------------: | ------: | ---------------------: | --------------------------: |
| 1.6:3     |                        3 |       2 |                     20 |                           0 |
| 1.6:4     |                        9 |       9 |                      2 |                           0 |
| 1.6:5     |                       21 |       0 |                      0 |                           2 |
| **Total** |                   **33** |  **11** |                 **22** |                       **2** |

**OCPP 2.0.1** (1300 requirement ids)

| Block     | CSMS-side, wire-testable | Covered | Left out: station only | Left out: not wire-testable |
| --------- | -----------------------: | ------: | ---------------------: | --------------------------: |
| A         |                       43 |       0 |                     81 |                          41 |
| B         |                       13 |       1 |                    125 |                           1 |
| C         |                       28 |       1 |                     93 |                           3 |
| D         |                        5 |       0 |                     14 |                           0 |
| E         |                        6 |       3 |                    155 |                           0 |
| F         |                       12 |       0 |                     77 |                           5 |
| G         |                        2 |       2 |                     35 |                           1 |
| H         |                        0 |       0 |                     37 |                           0 |
| I         |                        5 |       2 |                     10 |                           4 |
| J         |                        2 |       2 |                     39 |                           0 |
| K         |                       45 |       0 |                    123 |                           7 |
| L         |                        1 |       0 |                     62 |                           3 |
| M         |                        7 |       0 |                     29 |                           1 |
| N         |                       13 |       2 |                    100 |                           3 |
| O         |                        3 |       0 |                     50 |                           1 |
| P         |                        4 |       1 |                      4 |                           7 |
| **Total** |                  **189** |  **14** |               **1034** |                      **77** |

**OCPP 1.6J** (16 sections)

| Block       | CSMS-side, wire-testable | Covered | Left out: station only | Left out: not wire-testable |
| ----------- | -----------------------: | ------: | ---------------------: | --------------------------: |
| 1.6J:3      |                        2 |       0 |                      0 |                           1 |
| 1.6J:4      |                        7 |       1 |                      0 |                           0 |
| 1.6J:5      |                        0 |       0 |                      0 |                           1 |
| 1.6J:6      |                        3 |       0 |                      0 |                           0 |
| 1.6J:errata |                        2 |       1 |                      0 |                           0 |
| **Total**   |                   **14** |   **2** |                  **0** |                       **2** |

**OCPP 2.0.1J** (21 sections)

| Block     | CSMS-side, wire-testable | Covered | Left out: station only | Left out: not wire-testable |
| --------- | -----------------------: | ------: | ---------------------: | --------------------------: |
| 2.0.1J:3  |                        3 |       0 |                      0 |                           1 |
| 2.0.1J:4  |                       12 |       3 |                      0 |                           0 |
| 2.0.1J:6  |                        1 |       0 |                      0 |                           0 |
| 2.0.1J:7  |                        4 |       0 |                      0 |                           0 |
| **Total** |                   **20** |   **3** |                  **0** |                       **1** |

<!-- spec-coverage:end -->

## Hook-driven CSMS test cases: local list and reservations

**Issue #1324.** OCPP 2.0.1 Part 6 CSMS test cases of blocks D and H, driven by existing hook names (the 2.x column of
[Hook names](#hook-names)). The `SendLocalList` ones ask only that the CSMS sends the list, so they test the simulator's
side and fail only when the call never comes. The reservation ones also judge the CSMS: it must answer, with a CALLRESULT
that passes the response schema check, the `StatusNotification` `Reserved` the station sends after accepting and, where
the reservation ends, the `ReservationStatusUpdate`. No CSMS-side requirement of block H is in the requirement list, so
none of them cites one. The reservation token is `CERT-RES02` with role `valid`.

| Template id                                   | Hook                           | Comparable Part 6 case | What happens                                                                                     |
| --------------------------------------------- | ------------------------------ | ---------------------- | ------------------------------------------------------------------------------------------------ |
| `cert201-send-local-list-full-entries`        | `send_local_list_full`         | TC_D_01_CSMS           | a Full list with one entry, answered `Accepted`                                                  |
| `cert201-send-local-list-differential-update` | `send_local_list_differential` | TC_D_02_CSMS           | a Differential list adding an entry, `Accepted`                                                  |
| `cert201-send-local-list-differential-remove` | `send_local_list_differential` | TC_D_03_CSMS           | a Differential list whose entry has no `idTokenInfo` (a removal), `Accepted`                     |
| `cert201-send-local-list-full-empty`          | `send_local_list_full`         | TC_D_04_CSMS           | a Full list without `localAuthorizationList` (the schema allows no empty array), `Accepted`      |
| `cert201-reservation-expired`                 | `reserve_now`                  | TC_H_07_CSMS           | a reservation of EVSE 1 that expires after 4 s: `ReservationStatusUpdate` `Expired`, `Available` |
| `cert201-reservation-removed-faulted`         | `reserve_now`                  | TC_H_20_CSMS           | the reserved connector becomes `Faulted`: `ReservationStatusUpdate` `Removed` (H01.FR.16)        |

The `GetLocalListVersion` that a CSMS may send before the list (TC_D_01) is answered by the station and not required.

TC_H_08, TC_H_14 and TC_H_15 (a reservation without `evseId`, or by connector type) have no template: the station answers
them `Rejected` unless `ReservationCtrlr.NonEvseSpecific` is true (H01.FR.18, H01.FR.19), that variable is `ReadOnly`
and `false` by default, and a template cannot set the station's own configuration yet.

## Template instances

Loading a template does not hand you the template file: it produces an
_instance_ with its own `id` and a `templateId` field naming what it came
from. On the daemon the id is stable, `<templateId>-c<connectorId>` (#338), so
instantiating a template is idempotent per (template, connector); in the
browser it stays unique per load
(`<templateId>-<cpId>-c<connectorId>-<timestamp>-<suffix>`). Details:
[Scenario format → Template instances](../concepts/scenario-format.md#template-instances).
