import {
  buildTemplateCatalog,
  serializeTemplateCatalog,
} from "@ocpp-cp-simulator/core/utils/templateCatalog";
import { appVersion } from "../appVersion";

export const CATALOG_USAGE = `Usage: ocpp-cp-sim suite catalog [--provenance]

Prints the catalog of the bundled scenario templates as one JSON document:
ids, aliases, OCPP versions, tags, specification references, the hooks a run
needs and the assertion ids. It is generated from the templates this build
ships, so it needs no source checkout and no network. The shape is
packages/core/schema/template-catalog.schema.json.

  --provenance   add a "build" member with the simulator version, to tie the
                 catalog to the image or package that printed it

Without --provenance the output is identical to the checked-in
packages/core/schema/template-catalog.json. Exit status: 0, or 2 for a bad
argument.
`;

/** `suite catalog`: the argument list is what follows `catalog`. */
export function runCatalogCommand(
  argv: readonly string[],
  out: (text: string) => void,
  err: (text: string) => void,
): number {
  if (argv.includes("--help") || argv.includes("-h")) {
    out(CATALOG_USAGE);
    return 0;
  }
  const unknown = argv.filter((a) => a !== "--provenance");
  if (unknown.length > 0) {
    err(`Unknown argument: ${JSON.stringify(unknown[0])}\n${CATALOG_USAGE}`);
    return 2;
  }
  const catalog = buildTemplateCatalog();
  out(
    serializeTemplateCatalog(
      argv.includes("--provenance")
        ? { ...catalog, build: { simulatorVersion: appVersion() } }
        : catalog,
    ),
  );
  return 0;
}
