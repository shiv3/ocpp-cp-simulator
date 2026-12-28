// The OCA JSON Schemas the ocpp-ts SDK ships under `schemas/` (ocpp-ts#500),
// imported as text so `bun build` inlines every file byte for byte: a schema
// re-serialized from its parsed value would be a modified one. vite.config.ts
// maps these imports to `?raw` so vitest reads the same text.
//
// One import per file of the SDK's `schemas/manifest.json`, in the three
// `schemaFiles<version>.ts` modules; mcpSchemaResources.test.ts holds them to
// the manifest in both directions, so when an SDK release adds or removes a
// schema that test names the line to change. There is no generator on
// purpose (#1063).
import NOTICE from "@open-ocpp-stack/ocpp-ts/schemas/NOTICE.md" with { type: "text" };
import { SCHEMA_FILES_V16 } from "./schemaFilesV16";
import { SCHEMA_FILES_V201 } from "./schemaFilesV201";
import { SCHEMA_FILES_V21 } from "./schemaFilesV21";

/** `schemas/NOTICE.md` of the SDK, verbatim. */
export const SCHEMA_NOTICE: string = NOTICE;

/** Every schema file by its path under `schemas/`, e.g. `v16/Authorize.json`. */
export const SCHEMA_FILES: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(
    (
      [
        ["v16", SCHEMA_FILES_V16],
        ["v201", SCHEMA_FILES_V201],
        ["v21", SCHEMA_FILES_V21],
      ] as const
    ).flatMap(([version, files]) =>
      Object.entries(files).map(([file, text]) => [`${version}/${file}`, text]),
    ),
  ),
);
