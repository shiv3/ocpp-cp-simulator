---
title: "Source: the OCA OCPP JSON schemas shipped by ocpp-ts"
type: source
summary: The official Open Charge Alliance message schemas for OCPP 1.6, 2.0.1 and 2.1, which the simulator vendored under `packages/ocpp/vendor/ocpp-schemas/` until lot 9d (#1750) and now reads from the ocpp-ts SDK, which ships them verbatim under `schemas/`.
sources:
  - node_modules/@open-ocpp-stack/ocpp-ts/schemas/NOTICE.md
  - node_modules/@open-ocpp-stack/ocpp-ts/schemas/manifest.json
  - apps/cli/src/server/mcp/ocppSchemaFiles.ts
  - scripts/generate-mcp-schema-files.ts
  - apps/cli/src/server/mcp/schemaResources.ts
  - packages/core/src/cp/shared/ocppSchemaSets.ts
  - packages/core/src/cp/infrastructure/transport/codec/__tests__/vendoredOcaSchemas.test.ts
  - "issue #1750"
  - "open-ocpp-stack/ocpp-ts#500"
related:
  - ../concepts/ocpp-versions-and-transports.md
  - ../entities/mcp-endpoint.md
  - ../analyses/ocpp-protocol-stack.md
updated: 2026-12-28
---

# Source: the OCA JSON schemas shipped by ocpp-ts

**What it is.** The official OCA OCPP message JSON Schemas for `v16`, `v201`
and `v21`, as the `@open-ocpp-stack/ocpp-ts` package ships them under
`schemas/` (exported by name since 0.0.1-alpha.9, open-ocpp-stack/ocpp-ts#500):
387 files, copied byte for byte from the pinned OCA archives, line endings and
the absence of a final newline included. `schemas/manifest.json` records the
SHA-256, size, archive and archive member of each file; `schemas/NOTICE.md`
states their provenance per version.

| Directory | Source (per the SDK's notice)                                 | Files |
| --------- | ------------------------------------------------------------- | ----- |
| `v16`     | OCPP 1.6 Edition 2, OCA download of 2025-04 (`schemas/json/`) | 56    |
|           | Security Whitepaper edition 4 (`JSON_schemas.zip`)            | 22    |
| `v201`    | OCPP 2.0.1 Edition 4, part 3 JSON schemas of 2020-03-31       | 128   |
| `v21`     | OCPP 2.1 Edition 2, part 3 JSON schemas of 2025-01-23         | 181   |

Until lot 9d (#1750) the simulator kept its own copy under
`packages/ocpp/vendor/ocpp-schemas/`, from juherr/awesome-ev-charging at
`24fed58f`; the SDK's files are the same bytes (measured on ocpp-ts#500: 387
files byte-identical), so retiring the copy changed no schema.

**Licensing / handling rules (from the SDK's `NOTICE.md`).**

- OCPP and its schemas are © Open Charge Alliance and are redistributed
  unmodified with that notice. The 1.6 Security Whitepaper and the 2.1 files
  carry CC BY-ND 4.0 (<https://creativecommons.org/licenses/by-nd/4.0/>); the
  1.6 core and 2.0.1 files carry no per-file license statement. So the
  simulator claims no single license for all sets: it serves the notice as is.
- Nothing in this repository patches, reformats or copies them: the
  simulator reads them from `node_modules`. A schema change arrives with an
  `@open-ocpp-stack/ocpp-ts` version, in the PR that moves the pin; the
  validators, the payload types and the served files move together.
- The web console's and the CLI's `THIRD-PARTY-LICENSES.txt` end with the
  SDK's `NOTICE.md` verbatim (`scripts/licenseNotices.ts`), and
  `scripts/verify-cli-tarball.sh` checks both files for the attribution and the
  CC BY-ND 4.0 link (#1052).
- The payload types, the validators and the schema sets are the SDK's
  ([the SDK model types](../analyses/ocpp-protocol-stack.md#the-sdk-model-types),
  [the SDK validators](../analyses/ocpp-protocol-stack.md#the-sdk-validators));
  `packages/core/src/cp/shared/__tests__/ocppSchemaSets.test.ts` holds the
  parsed sets to these files.
- The MCP endpoint redistributes the files unmodified as resources, from a
  generated copy of their bytes (`bun run gen:mcp-schemas`, checked byte for
  byte against the installed SDK)
  ([MCP endpoint → OCPP schema resources](../entities/mcp-endpoint.md#ocpp-schema-resources)).

**Why it matters for the wiki.** This is the ground truth for message field
names and enums across the three JSON versions the simulator speaks
([OCPP versions & transports](../concepts/ocpp-versions-and-transports.md)).
Wiki pages should cite message names as they appear here.

## Before #1064: the mobilityhouse copy

Until #1064 the files came from `mobilityhouse/ocpp@d6b003d9`, which is not
verbatim: it strips `id` / `$id`, reindents every 1.6 core and 2.0.1 file, and
patches three schemas (its `Celsius` patch on `StopTransaction` is the one
OCA made itself in 2025-04). Switching to the OCA originals changed validation
in three places, pinned by
[`vendoredOcaSchemas.test.ts`](../../packages/core/src/cp/infrastructure/transport/codec/__tests__/vendoredOcaSchemas.test.ts):

| Schema                                | mobilityhouse                                 | OCA (now)     | Spec                                                                                 |
| ------------------------------------- | --------------------------------------------- | ------------- | ------------------------------------------------------------------------------------ |
| 1.6 `MeterValues`                     | unit `Hertz`                                  | no `Hertz`    | 1.6 edition 2 §7.31: 1.6 has no UnitOfMeasure for frequency; `Frequency` is in Hertz |
| 1.6 `MeterValues`                     | `minItems: 1` on `meterValue`, `sampledValue` | no `minItems` | `1..*` on both; the 1.6-J sender drops an empty sample itself instead (#1064)        |
| 2.0.1 `Get15118EVCertificateResponse` | `exiResponse` up to 7500                      | up to 5600    | 2.0.1 Edition 4 part 2: `exiResponse string[0..5600]`                                |
