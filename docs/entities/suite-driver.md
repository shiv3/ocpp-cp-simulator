---
title: Suite runner and the StationDriver seam
type: entity
summary: `ocpp-cp-sim suite run` (#1164) runs the bundled templates against one CSMS; the runner lives in `packages/suite` and reaches a simulator only through the `StationDriver` port, so it can move to open-ocpp-tck with a new driver.
sources:
  - packages/suite/src/
  - apps/cli/src/suite/
  - scripts/check-package-boundaries.ts
  - "issue #1164"
  - "issue #346"
related:
  - cli.md
  - scenario-templates.md
  - docker-image.md
  - ../concepts/scenario-format.md
updated: 2026-12-21
---

# Suite runner and the StationDriver seam

`ocpp-cp-sim suite run` runs a set of the simulator's own scenario templates
against one CSMS and exits with a code a CI job can act on. It is a self-test
of the bundled templates for CSMS developers: it makes no claim of OCA
conformance and carries no OCA test-case semantics. Flags, outcomes and exit
codes are in [CLI: suite run](cli.md#suite-run).
`ocpp-cp-sim suite list` prints the same templates, with their tags, needs and
specRefs, without a CSMS ([CLI: suite list](cli.md#suite-list)).

## Two layers

| Layer                                         | Holds                                                                                                                                       |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/suite` (the movable layer)          | template selection, the setup gate (registration policy), the four outcomes, exit codes, terminal and `--json` output, the per-template cap |
| `apps/cli/src/suite` (the in-process adapter) | argument parsing, the in-process `StationDriver`, the log routing, the dispatch from `main.ts`                                              |

`packages/suite` imports no other workspace package; `scripts/check-package-boundaries.ts`
enforces it (`suite: []` in `ALLOWED_DEPENDENCIES`) and `apps/cli` may import
it. What stays in the simulator is everything about running a template:
template fields, `response_time`, CALLRESULT validation, waiting for a CSMS
call, the raw frame node, the templates themselves.

## The seam

`packages/suite/src/driver.ts` defines one small port:

| Member                                 | Meaning                                                                                          |
| -------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `StationDriver.listTemplates()`        | `TemplateInfo[]`: id, versions, optional tags and specRefs, number of assertions                 |
| `StationDriver.open()`                 | a new `Station`, connected; rejects when the CSMS is unreachable or refuses the upgrade          |
| `Station.nextBootAnswer(ms)`           | the next BootNotification answer (`status`, `intervalSeconds`), or `null` when none came in time |
| `Station.resendBoot()`                 | sends BootNotification again, after a Pending answer                                             |
| `Station.runTemplate(id, {timeoutMs})` | runs one template and returns its `RunResult`: verdicts, assertions, transcript, errors          |
| `Station.close()`                      | stops anything still running and drops the connection                                            |

The port carries only strings, numbers and plain objects, and no type of the
simulator core, so an adapter can be written over the documented JSON-Lines /
daemon contract (`run_scenario_template`, `scenario_report`, the
`boot_notification` event) without a line of `packages/suite` changing. The
`RunResult` and `FrameRecord` types are structural copies of the fields the
reports need; the in-process driver assigns the core's report to them.

The runner opens one station per template, runs the setup gate on it, runs the
template under a cap, and always closes the station, whatever happened (the
close has a time limit of its own).

## The planned move

The owner decision of 2026-12-21 is to build the whole series (#1164-#1172) in
this repository first and then move the runner layer to open-ocpp-tck (#346).
The move is: copy `packages/suite` (it has no dependencies), write a driver
over the TCK's JSON-Lines connection to the simulator image, and replace
`apps/cli/src/suite` with that driver. The TCK contract itself (JSON-Lines
commands, wire log lines, `cert16-*` ids, the image entrypoint for `--json`)
is not touched by `suite run`: the subcommand is dispatched before the
charge-point flags are parsed, like `cp probe`, and adds no JSON-Lines command.

## Profile, hooks and response validation (#1166, #1167)

`packages/suite` holds the profile (`profile.ts`: parsing, the documented hook
names, the SKIP rule, the secrets a profile brings) and the shell hook runner
(`hookRunner.ts`: `sh -c`, own process group, no stdin, bounded stderr tail,
group kill on timeout, abort, `killAll` and shell exit). It has one dependency,
`yaml` (ISC licence, no dependencies of its own, about 840 KB of distributed
files; it was already in the lockfile through the lint tooling).

The port stays serialisable. What was added to it is data:

| Where                | Field                                        | Meaning                                                                                           |
| -------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `TemplateInfo`       | `needs: {hooks, profileKeys}`                | what the template asks of a profile (`scenarioNeeds`); the runner SKIPs on it                     |
| `RunTemplateOptions` | `validateResponses?: "warning" \| "failing"` | how a CSMS answer that breaks the protocol counts (`--lenient` is `warning`)                      |
| `RunResult`          | `responseValidation?`                        | mode, checked count and the violations (action, id, issues, `frameRef`, `-1` for the boot answer) |

A hook runner is a function, which a serialisable port cannot carry. The
in-process driver receives it, with the profile, as a second argument of
`createInProcessDriver(options, {profile, hookRunner, connectorId})`, outside
the `StationDriver` interface, and the CLI process hands it to the run through
`SingleCpRuntimeTarget.runTemplateWith`, which is not in the command table. An
adapter over a remote simulator would turn the same thing into messages: the
simulator side sends a hook request `{name, cpId, connectorId, evseId, idToken,
transactionId, templateId, call: {action, payload, error}, waitedMs}` (`call` is
resolved in the driver: placeholders filled, tokens replaced, never a literal
`<placeholder>`; the node id selects the template's example) and waits for `{exitCode | timedOut, stderrTail}`, the suite
side runs `createShellHookRunner` locally and answers; an abort is a second
message. Nothing in `packages/suite` would change, and the commands would stay
on the machine that started the run.

The BootNotification answer is judged by the driver (`responseJudge.ts`), not
by the runner, because only the driver sees the frames: it keeps every frame of
the connection, judges those before the run with `validateCsmsResponses` and
merges the BootNotification violations into the run's `responseValidation` and
verdict with the same rule.

## Extension points

These are left open on purpose and are not implemented here:

- `runSuite({ prerequisite })`: a function from a template to a skip reason,
  called before a station is opened. `suite run --profile` uses it
  (`profilePrerequisite`) to SKIP a template whose profile key or trigger hook
  is missing.
- `RunTemplateOptions` and the `RunResult`: new optional fields are added
  there and are ignored by drivers that do not know them.
- Reports (#1165) are pure functions of a `SuiteResult`, which keeps each
  template's `RunResult` (assertions with `frameRefs`, transcript):
  `toJunit`, `toHtml`, `formatJson`, `formatTerminal` and the `Redactor`
  (`createRedactor(secrets)`) they all take. Each applies the redactor to the
  free-text values of the result first (`redactResult`) and builds and escapes
  the document after, so redaction never changes an outcome, a count or the
  markup. The secrets are collected by the
  adapter (`apps/cli/src/suite/secrets.ts`) and, with a profile,
  `profileSecrets`.
  `fixtures/junit.xsd` is the JUnit schema of the Jenkins xunit plugin
  (`junit-10.xsd`, MIT licence, notice kept in the file, not modified), which
  the output is validated against with `xmllint --schema` (CI installs xmllint
  and runs the test in its own step, so it cannot skip there). In that schema
  `skipped` is an attribute of `<testsuite>` and not of `<testsuites>`.
