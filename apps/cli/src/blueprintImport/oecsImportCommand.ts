import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

import {
  blueprintFromOecs,
  type OecsOcppVersion,
} from "@ocpp-cp-simulator/core/utils/blueprints/oecs/blueprintFromOecs";

export const OECS_IMPORT_USAGE = `Usage: ocpp-cp-sim blueprint import-oecs <file> [--ocpp-version <v>] [--id <id>]
                                         [--name <name>] [--uri <uri>] [--output <file>] [--json]
  Converts one OECS charger model document (2.0.0 or 2.1.0) into a blueprint
  (#331), written to --output or stdout. Warnings and the document parts the
  blueprint does not carry go to stderr (with --json, stdout carries
  {"blueprint", "warnings", "unmapped"} instead).

  --ocpp-version  OCPP-1.6J | OCPP-1.6S | OCPP-2.0.1 | OCPP-2.1; required when
                  the document declares several
  --uri           where the document came from, recorded in the provenance
                  (default: file:<file name>)
  Exit status: 0 converted, 1 refused (with the JSON Pointer of each problem).`;

const OCPP_VERSIONS: readonly OecsOcppVersion[] = [
  "OCPP-1.6J",
  "OCPP-1.6S",
  "OCPP-2.0.1",
  "OCPP-2.1",
];

export interface OecsImportArgs {
  file: string;
  ocppVersion?: OecsOcppVersion;
  id?: string;
  name?: string;
  uri?: string;
  output?: string;
  json: boolean;
}

const VALUE_FLAGS = {
  "--ocpp-version": "ocppVersion",
  "--id": "id",
  "--name": "name",
  "--uri": "uri",
  "--output": "output",
} as const satisfies Record<string, keyof OecsImportArgs>;

/** `argv` after `blueprint`. */
export function parseOecsImportArgs(
  argv: string[],
): { ok: true; args: OecsImportArgs } | { ok: false; message: string } {
  const [sub, ...rest] = argv;
  if (sub !== "import-oecs") {
    return {
      ok: false,
      message: `Unknown blueprint command: ${sub ?? ""}\n${OECS_IMPORT_USAGE}`,
    };
  }
  let file: string | undefined;
  const values: Partial<Record<keyof typeof VALUE_FLAGS, string>> = {};
  let json = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === "--json") {
      json = true;
    } else if (arg in VALUE_FLAGS) {
      const value = rest[i + 1];
      if (value === undefined || value.startsWith("--") || value === "") {
        return {
          ok: false,
          message: `Error: ${arg} requires a value\n${OECS_IMPORT_USAGE}`,
        };
      }
      values[arg as keyof typeof VALUE_FLAGS] = value;
      i++;
    } else if (arg.startsWith("-") || file !== undefined) {
      return {
        ok: false,
        message: `Unknown option: ${arg}\n${OECS_IMPORT_USAGE}`,
      };
    } else {
      file = arg;
    }
  }
  if (file === undefined) {
    return {
      ok: false,
      message: `Error: the OECS document file is required\n${OECS_IMPORT_USAGE}`,
    };
  }
  const version = values["--ocpp-version"];
  if (
    version !== undefined &&
    !OCPP_VERSIONS.includes(version as OecsOcppVersion)
  ) {
    return {
      ok: false,
      message: `Error: --ocpp-version must be one of ${OCPP_VERSIONS.join(", ")}`,
    };
  }
  const args: OecsImportArgs = { file, json };
  if (version !== undefined) args.ocppVersion = version as OecsOcppVersion;
  for (const flag of ["--id", "--name", "--uri", "--output"] as const) {
    const v = values[flag];
    if (v !== undefined) args[VALUE_FLAGS[flag]] = v;
  }
  return { ok: true, args };
}

export interface OecsImportDeps {
  readFile: (path: string) => Uint8Array;
  writeFile: (path: string, content: string) => void;
  today: () => string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const defaultDeps = (): OecsImportDeps => ({
  readFile: (path) => readFileSync(path),
  writeFile: (path, content) => writeFileSync(path, content),
  today: () => new Date().toISOString().slice(0, 10),
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
});

export function runOecsImport(
  args: OecsImportArgs,
  deps: OecsImportDeps = defaultDeps(),
): number {
  let bytes: Uint8Array;
  try {
    bytes = deps.readFile(args.file);
  } catch (error) {
    deps.stderr(
      `Error: cannot read ${args.file}: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }
  let document: unknown;
  try {
    document = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
  } catch {
    deps.stderr(`Error: ${args.file} is not UTF-8 JSON\n`);
    return 1;
  }
  // The hash is of the bytes read, not of the parsed or normalized document:
  // any change of the source, even whitespace, gives a different one.
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const result = blueprintFromOecs(document, {
    sha256,
    // The file name only: a local directory says nothing about the source
    // and should not travel inside a shared blueprint.
    uri: args.uri ?? `file:${basename(args.file)}`,
    retrievedAt: deps.today(),
    ...(args.ocppVersion ? { ocppVersion: args.ocppVersion } : {}),
    ...(args.id !== undefined ? { id: args.id } : {}),
    ...(args.name !== undefined ? { name: args.name } : {}),
  });
  if (!result.ok) {
    if (args.json) {
      deps.stdout(
        `${JSON.stringify({ errors: result.errors, candidates: result.candidates ?? [] })}\n`,
      );
    }
    const lines = [`Error: ${args.file} cannot be converted:`];
    for (const e of result.errors)
      lines.push(`  ${e.pointer || "/"}: ${e.message}`);
    if (result.candidates?.length) {
      lines.push("  Choose with --ocpp-version:");
      for (const c of result.candidates) {
        lines.push(`    ${c.ocppVersion}  (${c.pointer})`);
      }
    }
    deps.stderr(`${lines.join("\n")}\n`);
    return 1;
  }

  const json = `${JSON.stringify(result.blueprint, null, 2)}\n`;
  if (args.output !== undefined) {
    try {
      deps.writeFile(args.output, json);
    } catch (error) {
      deps.stderr(
        `Error: cannot write ${args.output}: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      return 1;
    }
  }
  if (args.json) {
    deps.stdout(
      `${JSON.stringify({ blueprint: result.blueprint, warnings: result.warnings, unmapped: result.unmapped })}\n`,
    );
    return 0;
  }
  if (args.output === undefined) deps.stdout(json);
  const lines = [
    `Converted ${args.file} -> blueprint ${result.blueprint.id} (${result.blueprint.params.ocppVersion}, ${result.blueprint.params.connectors} connector(s))`,
  ];
  for (const w of result.warnings)
    lines.push(`  Warning ${w.pointer || "/"}: ${w.message}`);
  if (result.unmapped.length > 0) {
    lines.push(`  Not carried (${result.unmapped.length}):`);
    for (const p of result.unmapped) lines.push(`    ${p}`);
  }
  deps.stderr(`${lines.join("\n")}\n`);
  return 0;
}
