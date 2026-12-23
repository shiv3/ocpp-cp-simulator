/**
 * The generated catalog of the built-in scenario templates (#1114).
 *
 *   bun scripts/template-catalog.ts            print the catalog
 *   bun scripts/template-catalog.ts --write    regenerate packages/core/schema/template-catalog.json
 *   bun scripts/template-catalog.ts --check    exit 1 when the checked-in file is stale (CI)
 *
 * The same catalog is printed by `ocpp-cp-sim suite catalog`. The shape is
 * `packages/core/schema/template-catalog.schema.json`.
 */
import { readFileSync, writeFileSync } from "node:fs";
import {
  buildTemplateCatalog,
  serializeTemplateCatalog,
} from "../packages/core/src/utils/templateCatalog";

export const CATALOG_FILE = new URL(
  "../packages/core/schema/template-catalog.json",
  import.meta.url,
);

export function main(argv: readonly string[]): number {
  const text = serializeTemplateCatalog(buildTemplateCatalog());
  if (argv.includes("--write")) {
    writeFileSync(CATALOG_FILE, text);
    return 0;
  }
  if (argv.includes("--check")) {
    let current = "";
    try {
      current = readFileSync(CATALOG_FILE, "utf8");
    } catch {
      // A missing file is as stale as a changed one.
    }
    if (current !== text) {
      console.error(
        "packages/core/schema/template-catalog.json is stale; run bun run catalog:templates --write",
      );
      return 1;
    }
    return 0;
  }
  process.stdout.write(text);
  return 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
