---
title: Contract stability
type: concept
summary: Which machine-readable outputs and ids the simulator promises to keep stable for external consumers (open-ocpp-tck, CI pipelines), the JSON Schemas that describe them, the compatibility rules for changing them, and the tests that fail on an unannounced change.
sources:
  - packages/contracts/schema/json-lines.schema.json
  - packages/contracts/schema/suite-report.schema.json
  - packages/suite/fixtures/junit.xsd
  - apps/cli/src/__tests__/tck-contract/
  - packages/contracts/src/__tests__/tckContract.methods.test.ts
  - packages/core/src/utils/tckContract.templateIds.test.ts
  - "issue #346"
related:
  - ../entities/cli.md
  - ../entities/scenario-templates.md
  - ../entities/suite-driver.md
  - trace-format.md
  - log-format.md
  - control-plane.md
updated: 2026-12-24
---

# Contract stability

External tools run this simulator and read what it prints:
[open-ocpp-tck](https://github.com/juherr/open-ocpp-tck) drives the CLI over
JSON Lines and addresses scenario templates by id, and CI pipelines read
`suite run --json` and the JUnit report. This page lists what they may rely on,
how it may change, and which test fails when it does
([#346](https://github.com/shiv3/ocpp-cp-simulator/issues/346)). The TCK-facing
detail (commands, parameters, wire log lines) is in
[CLI → TCK contract](../entities/cli.md#tck-contract).

## The contract surface

| Surface                               | Description                                                                                                               | Machine-readable form                                                                                                      | Pinned by                                                                                                                                           |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| JSON Lines frames (`--json`)          | request `{id, command, params?}`, response `{id, ok, data?}` / `{id, ok: false, error}`, event `{event, data, timestamp}` | [`json-lines.schema.json`](../../packages/contracts/schema/json-lines.schema.json)                                         | `tck.schemas.bun.test.ts` validates every line of a live session; `tck.jsonLines.golden.bun.test.ts` pins the transcript                            |
| JSON Lines command parameters         | the keys of each command and which are optional                                                                           | `METHODS` in [`packages/contracts/src/methods.ts`](../../packages/contracts/src/methods.ts)                                | `tckContract.methods.test.ts`                                                                                                                       |
| Wire log lines                        | `[<ISO>] [INFO] [WebSocket] Sent: <frame>` / `Received:`                                                                  | [Log format](log-format.md)                                                                                                | `tck.wireLogLines.golden.bun.test.ts`                                                                                                               |
| `suite run --json`                    | the report object, and the exit status 0 / 1 / 2                                                                          | [`suite-report.schema.json`](../../packages/contracts/schema/suite-report.schema.json)                                     | `suiteReportSchema.bun.test.ts` (shape), `suiteCommand.bun.test.ts` (exit status)                                                                   |
| `suite run --junit`                   | JUnit XML                                                                                                                 | [`junit.xsd`](../../packages/suite/fixtures/junit.xsd)                                                                     | `junitXsd.bun.test.ts`                                                                                                                              |
| Trace records (`--trace-output`)      | one record per OCPP exchange                                                                                              | the [Open OCPP Trace](trace-format.md) schema, versioned by `schemaVersion`; owned by that specification, not by this page | the SDK's own tests                                                                                                                                 |
| Template ids, assertion ids, versions | every built-in template id, the assertion ids of each template, and the OCPP versions it declares                         | the template catalog (listing, lookup: `list_scenario_templates`, `load_scenario_template`)                                | `tck.templatePins.golden.bun.test.ts` with `templates.pin.json` (all ids), `tckContract.templateIds.test.ts` (the `cert16-*` ids the TCK addresses) |

Not part of the contract: the human-readable table of `suite run`, the text of
`reason` / `detail` / `description` members, log lines other than the wire
lines above, the node graph inside a template (ids of nodes, positions, edges),
and a template's `csmsExpectations` and `assertions`. Those are operational
hints and self-test checks: a simulator self-test PASS is not evidence that a
CSMS conforms to the OCA tests, which is the TCK's verdict to give.

## Compatibility rules

Every contract output follows the rules of the [trace format](trace-format.md#versioning)
and of the [scenario schema](scenario-format.md):

1. **Additive changes are minor.** A new optional member, a new optional
   command parameter, a new event name, a new template, a new assertion id or a
   new OCPP version on a template needs no alias period. The JSON Schemas leave
   `additionalProperties` open for this reason.
2. **Consumers ignore what they do not know**: unknown members, unknown event
   names, unknown enum values of members documented as open (`event`, `type`).
3. **Removal, rename, retyping or a change of meaning is a breaking change.**
   It needs an **alias period of at least one minor release** in which the old
   name keeps working next to the new one:
   - a command or parameter: both names are accepted;
   - a template id: the old id stays registered as an entry that carries the
     same scenario;
   - an assertion id: the old assertion stays next to the new one;
   - a member of a JSON output: both members are printed.
     Release notes announce the start of the period and the removal.
4. **Enum members that a consumer may switch on are closed** in the schemas
   (`outcome`, `verdict`, assertion `status` and `severity`). Adding a value is
   a deliberate change: update the schema in the same PR and say so in the
   release notes.
5. **A format or schema major version is explicit.** `x-contractVersion` in the
   JSON Schemas starts at `1`; a breaking change raises it and is announced one
   minor release ahead.
6. **A published version is immutable.** A change to what a conformant output
   looks like is a new version, never an edit of the old one.

## How the tests protect it

- **Schemas against real output.** `tck.schemas.bun.test.ts` runs the CLI in
  `--json` mode and validates every response and event line;
  `suiteReportSchema.bun.test.ts` validates `suite run --json` reports of every
  outcome. A removed or renamed required member, or a value outside a closed
  enum, fails them.
- **Id pins that only grow.** `templates.pin.json` lists every template id with
  its assertion ids and OCPP versions. The test fails when one of them
  disappears, and when a template or assertion exists that is not pinned yet;
  `UPDATE_CONTRACT_PINS=1 bun test apps/cli/src/__tests__/tck-contract/tck.templatePins`
  appends the new ones and never removes or rewrites an entry.
- **Do not edit a pin or a schema to make a test pass.** A deliberate break
  follows rule 3 and tells the TCK repository.

Whether the JSON templates stay owned by this repository is an open question
(the Gherkin scenarios may become the source and the templates generated); the
ids stay stable either way.
