// The JSON Schemas of the machine-readable outputs (#346), compiled for the
// contract tests. The schemas live in packages/contracts/schema/.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import Ajv, { type ValidateFunction } from "ajv";

const schemaDir = fileURLToPath(
  new URL("../../../../../packages/contracts/schema/", import.meta.url),
);

export function loadSchema(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(`${schemaDir}${file}`, "utf8")) as Record<
    string,
    unknown
  >;
}

/** Strict compile; `format` is documentation only, so ajv-formats is not needed. */
export function compileSchema(file: string): ValidateFunction {
  const ajv = new Ajv({ strict: true, validateFormats: false });
  ajv.addKeyword("x-contractVersion");
  return ajv.compile(loadSchema(file));
}

export function errorsOf(validate: ValidateFunction): string {
  return JSON.stringify(validate.errors);
}
