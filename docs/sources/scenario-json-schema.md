---
title: "Source: packages/core/schema/scenario.schema.json"
type: source
summary: The published JSON Schema (Draft 2020-12) for scenario files v1.11 — strict on known fields, permissive on unknown keys, advisory at load time; mirrors `ScenarioTypes.ts`.
sources:
  - packages/core/schema/scenario.schema.json
  - packages/core/src/cp/application/scenario/types/nodeData.ts
  - packages/core/src/cp/application/scenario/types/graph.ts
related:
  - ../concepts/scenario-format.md
  - ../entities/scenario-templates.md
  - example-scenarios.md
updated: 2026-11-15
---

# Source: `packages/core/schema/scenario.schema.json`

**What it is.** The machine-readable contract for the
[scenario file format](../concepts/scenario-format.md), shipped in the npm
package (`package.json` → `files` includes `schema`). Its `$comment` states the
design: "STRICT on known fields (types, required-ness, closed-vocabulary
enums) but PERMISSIVE on unknown keys at every object level
(`additionalProperties: true`)", because real editor exports carry xyflow UI
fields the schema deliberately does not reject.

**Key facts.**

- Version `1.14` (`statusChange` `allowInvalidTransition`, #618; edge `kind: "loop"` with a `loop` object `{ times, forSeconds, until }`, `#/$defs/edge`; `until.cases` and `switch.cases` share `#/$defs/switchCase`; parallel and `join` nodes in 1.9; edge `kind: "timeout"` in 1.8; the `$from` root `response`, and `$match` matchers in `switch.cases`: `#/$defs/matcher`,
  applied to a case through an `if`/`then` on objects whose only key is `$match`; issue #214 introduced 1.0; issue #240 added the
  `connectionTrigger` node and the `csmsCallTrigger` `payload` condition in
  1.1; issue #301 the charging-curve and electrical `evSettings` fields in
  1.2; issue #389 the `ocppCall` node in 1.3; the web console's Library the
  optional `libraryId` in 1.4; issue #566 the `callResponse` and `useBehavior` nodes and
  `csmsCallTrigger` `behavior` / `onBusy` in 1.5; issue #654 `useBehavior` `params` and `mode`, then the `notify`, `switch`, `choice` and `setState` nodes, `callResponse` `accepted` / `rejected`, `delay` `until` / `jitterSeconds` and the `$from` roots `charger`, `connector`, `state`, in 1.6; the edge `kind: "timeout"` in 1.8; the `parallel` and `join` nodes in 1.9; the loop edge in 1.10; issue #618 the `statusChange` `allowInvalidTransition` in 1.11; `ocppVersions` and `csmsExpectations` in 1.12; `maxDurationSeconds` in 1.13; `tags`, `specRefs`, `validateCsmsResponses`, the `rawFrame` and `stationReboot` nodes, the `response_time`, `callresult_received` and `callerror_code` assertions and `ocppCall` `withinMs` in 1.14 — the version history is the
  [changelog](../concepts/scenario-format.md#changelog)).
- `evSettings.attribution` (optional array, #458) carries the credit owed for
  data copied from an imported vehicle profile — source, attribution text,
  license name and URL, ShareAlike — into the scenario and its export. It is
  informational and additive, so the version is unchanged
  ([Vehicle profiles](../concepts/vehicle-profiles.md#licensing-and-attribution)).
- `libraryId` (optional string) marks a connector's copy of a web console
  [Library](../entities/web-console.md#scenario-library) scenario with that
  scenario's `id`; `templateId` likewise names the built-in template an
  instance came from.
- Mirrors `packages/core/src/cp/application/scenario/ScenarioTypes.ts` (node and graph types in `types/nodeData.ts` and `types/graph.ts`; assertions, runtime types and the action/status catalogs in `types/assertions.ts`, `types/runtime.ts` and `types/catalogs.ts`); the closed
  vocabularies (node `type`, `OCPPStatus`, …) are enumerated here.
- Validation is **advisory**: the simulator warns on mismatch but never
  refuses to load — except that the `required` top-level fields (`id`,
  `name`, `targetType`, `nodes`, `edges`) are a hard gate at the control-plane
  boundary ([Control plane](../concepts/control-plane.md#cp-command-methods)).
- The per-action `responseOverride` status matrix is intentionally **not**
  encoded (called out in a `$comment`).
- `packages/core/src/scenario/__tests__/scenarioSchema.conformance.test.ts` validates every
  bundled template and every `docs/examples/scenarios/*.json` against it.

**How to use it.** `validateScenarioSchema()` from
`packages/core/src/scenario/scenarioSchemaValidator.ts`, or any Draft 2020-12 validator.
