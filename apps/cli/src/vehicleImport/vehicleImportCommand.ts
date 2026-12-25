import { readFileSync, writeFileSync } from "node:fs";

import {
  OpenEvDirectoryClient,
  type FetchLike,
} from "@ocpp-cp-simulator/core/cp/infrastructure/vehicle-catalog/open-ev-directory/OpenEvDirectoryClient";
import {
  importOpenEvDirectoryVehicle,
  type OedImportResult,
} from "@ocpp-cp-simulator/core/cp/infrastructure/vehicle-catalog/open-ev-directory/importVehicle";
import type { VariantResponses } from "@ocpp-cp-simulator/core/cp/infrastructure/vehicle-catalog/open-ev-directory/variantResponses";
import { resolveVehicleCatalogConfig } from "../vehicleCatalogConfig";

export const VEHICLE_IMPORT_USAGE = `Usage: ocpp-cp-sim vehicle import (--variant-file <file> [--curves-file <file>] | --variant <id>)
                                [--source-record <key>] [--curve <id> | --no-curve]
                                [--id <id>] [--name <name>] [--output <file>] [--json]
  Imports one Open EV Directory vehicle into a vehicle profile (#458): the JSON
  that vehicle_profiles.save takes, written to --output or stdout. A report of
  missing values and of source fields the profile does not carry goes to
  stderr (with --json, stdout carries {"profile", "report"} instead).

  --variant-file  a saved GET /v1/variants/{id} answer (offline)
  --curves-file   its saved GET /v1/variants/{id}/charging-curves answer
  --variant       fetch the variant from the catalog: OED_BASE_URL (default
                  the public instance), key from OED_API_KEY or
                  OED_API_KEY_FILE (optional; never a flag)
  --source-record, --curve / --no-curve
                  the explicit picks; without them the candidates are listed
                  and nothing is imported (exit 2)
  Exit status: 0 imported, 1 error, 2 a pick is missing.`;

export interface VehicleImportArgs {
  variantFile?: string;
  curvesFile?: string;
  variantId?: string;
  sourceRecordKey?: string;
  /** `null` = --no-curve. */
  curveId?: string | null;
  id?: string;
  name?: string;
  output?: string;
  json: boolean;
}

export type ParsedVehicleImportArgs =
  { ok: true; args: VehicleImportArgs } | { ok: false; message: string };

const VALUE_FLAGS = {
  "--variant-file": "variantFile",
  "--curves-file": "curvesFile",
  "--variant": "variantId",
  "--source-record": "sourceRecordKey",
  "--curve": "curveId",
  "--id": "id",
  "--name": "name",
  "--output": "output",
} as const satisfies Record<string, keyof VehicleImportArgs>;

/** `argv` after `vehicle`. */
export function parseVehicleImportArgs(
  argv: string[],
): ParsedVehicleImportArgs {
  const [sub, ...rest] = argv;
  if (sub !== "import") {
    return {
      ok: false,
      message: `Unknown vehicle command: ${sub ?? ""}\n${VEHICLE_IMPORT_USAGE}`,
    };
  }
  const args: VehicleImportArgs = { json: false };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === "--json") {
      args.json = true;
    } else if (arg === "--no-curve") {
      if (args.curveId !== undefined) return fail("--curve and --no-curve");
      args.curveId = null;
    } else if (arg in VALUE_FLAGS) {
      const key = VALUE_FLAGS[arg as keyof typeof VALUE_FLAGS];
      const value = rest[i + 1];
      if (value === undefined || value.startsWith("--") || value === "") {
        return {
          ok: false,
          message: `Error: ${arg} requires a value\n${VEHICLE_IMPORT_USAGE}`,
        };
      }
      if (args[key] !== undefined) {
        return key === "curveId"
          ? fail("--curve and --no-curve")
          : { ok: false, message: `Error: ${arg} given twice` };
      }
      args[key] = value;
      i++;
    } else {
      return {
        ok: false,
        message: `Unknown option: ${arg}\n${VEHICLE_IMPORT_USAGE}`,
      };
    }
  }
  if ((args.variantFile === undefined) === (args.variantId === undefined)) {
    return {
      ok: false,
      message: `Error: give exactly one of --variant-file or --variant\n${VEHICLE_IMPORT_USAGE}`,
    };
  }
  if (args.curvesFile !== undefined && args.variantId !== undefined) {
    return {
      ok: false,
      message: "Error: --curves-file goes with --variant-file",
    };
  }
  return { ok: true, args };
}

function fail(what: string): ParsedVehicleImportArgs {
  return { ok: false, message: `Error: ${what} exclude each other` };
}

/** Everything the command touches, so a test runs it without I/O. */
export interface VehicleImportDeps {
  readFile: (path: string) => string;
  writeFile: (path: string, content: string) => void;
  env: Record<string, string | undefined>;
  fetch?: FetchLike;
  now: () => string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const defaultDeps = (): VehicleImportDeps => ({
  readFile: (path) => readFileSync(path, "utf8"),
  writeFile: (path, content) => writeFileSync(path, content),
  env: process.env,
  now: () => new Date().toISOString(),
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
});

export async function runVehicleImport(
  args: VehicleImportArgs,
  deps: VehicleImportDeps = defaultDeps(),
): Promise<number> {
  const read = await readResponses(args, deps);
  if (!read.ok) {
    deps.stderr(`Error: ${read.message}\n`);
    return 1;
  }
  const result = importOpenEvDirectoryVehicle({
    responses: read.responses,
    where: read.where,
    selection: {
      ...(args.sourceRecordKey !== undefined
        ? { sourceRecordKey: args.sourceRecordKey }
        : {}),
      ...(args.curveId !== undefined ? { curveId: args.curveId } : {}),
    },
    ...(args.id !== undefined ? { id: args.id } : {}),
    ...(args.name !== undefined ? { name: args.name } : {}),
    now: deps.now(),
  });
  return emit(result, args, deps);
}

async function readResponses(
  args: VehicleImportArgs,
  deps: VehicleImportDeps,
): Promise<
  | { ok: true; responses: VariantResponses; where: string }
  | { ok: false; message: string }
> {
  if (args.variantFile !== undefined) {
    const variant = readJson(args.variantFile, deps);
    if (!variant.ok) return variant;
    let curves: unknown = null;
    if (args.curvesFile !== undefined) {
      const read = readJson(args.curvesFile, deps);
      if (!read.ok) return read;
      curves = read.value;
    }
    return {
      ok: true,
      responses: { variant: variant.value, curves },
      where: args.variantFile,
    };
  }
  const config = resolveVehicleCatalogConfig({
    flagBaseUrl: null,
    flagApiKeyFile: null,
    env: deps.env,
    readFile: deps.readFile,
  });
  if (!config.ok) return { ok: false, message: config.message };
  if (!config.config) {
    return {
      ok: false,
      message: "Vehicle import is turned off (OED_BASE_URL=none)",
    };
  }
  try {
    const client = new OpenEvDirectoryClient({
      baseUrl: config.config.baseUrl,
      ...(config.config.apiKey ? { apiKey: config.config.apiKey } : {}),
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
    });
    const responses = await client.getVariantResponses(args.variantId!);
    return { ok: true, responses, where: `/v1/variants/${args.variantId}` };
  } catch (error) {
    // The client's messages never carry the key.
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

function readJson(
  path: string,
  deps: VehicleImportDeps,
): { ok: true; value: unknown } | { ok: false; message: string } {
  let text: string;
  try {
    text = deps.readFile(path);
  } catch (error) {
    return {
      ok: false,
      message: `cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, message: `${path} is not JSON` };
  }
}

function emit(
  result: OedImportResult,
  args: VehicleImportArgs,
  deps: VehicleImportDeps,
): number {
  if (result.status === "error") {
    deps.stderr(`Error: ${result.message}\n`);
    return 1;
  }
  if (result.status === "choose") {
    if (args.json) {
      deps.stdout(`${JSON.stringify({ candidates: result.candidates })}\n`);
    }
    const c = result.candidates;
    const lines = [`${result.message}.`, `Variant ${c.variantId}: ${c.name}`];
    lines.push("Source records (--source-record):");
    for (const r of c.sourceRecords) {
      const s = r.specs;
      lines.push(
        `  ${r.key}  [${r.sourceId}, ${r.license.id}] battery ${s.usableBatteryKwh ?? "?"} kWh, AC ${s.acMaxKw ?? "?"} kW x${s.acPhases ?? "?"}, DC ${s.dcMaxKw ?? "?"} kW`,
      );
    }
    lines.push("Curves (--curve, or --no-curve):");
    if (c.curves.length === 0) lines.push("  (none)");
    for (const curve of c.curves) {
      lines.push(
        `  ${curve.id}  [${curve.sourceId}, record ${curve.sourceRecordKey}] ${curve.quality}, ${curve.pointCount} points`,
      );
    }
    deps.stderr(`${lines.join("\n")}\n`);
    return 2;
  }

  const { profile, report } = result;
  const profileJson = `${JSON.stringify(profile, null, 2)}\n`;
  if (args.output !== undefined) {
    try {
      deps.writeFile(args.output, profileJson);
    } catch (error) {
      deps.stderr(
        `Error: cannot write ${args.output}: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      return 1;
    }
  }
  if (args.json) {
    deps.stdout(`${JSON.stringify({ profile, report })}\n`);
    return 0;
  }
  if (args.output === undefined) deps.stdout(profileJson);

  const lines = [`Imported ${profile.id} (${profile.name})`];
  for (const [label, o] of [
    ["AC", report.ac],
    ["DC", report.dc],
  ] as const) {
    lines.push(
      o.usable
        ? `  ${label}: usable${o.warnings.length ? ` (${o.warnings.map((w) => w.code).join(", ")})` : ""}`
        : `  ${label}: fill in ${o.missing.join(", ")} first`,
    );
  }
  if (report.missingSpecs.length > 0) {
    lines.push(`  Not in the source: ${report.missingSpecs.join(", ")}`);
  }
  for (const note of report.notes) lines.push(`  Note: ${note}`);
  if (report.unmapped.length > 0) {
    lines.push(`  Source fields not carried (${report.unmapped.length}):`);
    for (const u of report.unmapped)
      lines.push(`    ${u.document}:${u.pointer}`);
  }
  deps.stderr(`${lines.join("\n")}\n`);
  return 0;
}
