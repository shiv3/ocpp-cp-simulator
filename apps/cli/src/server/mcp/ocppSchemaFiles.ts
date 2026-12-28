// The OCA JSON Schemas the ocpp-ts SDK ships under `schemas/` (ocpp-ts#500),
// and their notice, byte for byte: a schema re-serialized from its parsed
// value would be a modified one. The texts are a generated copy of the
// installed SDK's files (scripts/generate-mcp-schema-files.ts says why text
// imports cannot be used), and mcpSchemaResources.test.ts holds the copy to
// those files, so an SDK bump without `bun run gen:mcp-schemas` fails there.
export { SCHEMA_FILES, SCHEMA_NOTICE } from "./schemaFiles.generated";
