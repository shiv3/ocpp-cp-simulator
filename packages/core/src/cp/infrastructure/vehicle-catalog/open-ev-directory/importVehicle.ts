import { vehicleProfileSchema } from "@ocpp-cp-simulator/contracts/vehicle";
import {
  VehicleCatalogError,
  type CatalogVariant,
} from "../../../domain/vehicle/VehicleCatalog";
import {
  resolveEvSettings,
  type EditableSpecField,
  type ResolveWarning,
  type VehicleCurrentType,
  type VehicleProfile,
} from "../../../domain/vehicle/VehicleProfile";
import {
  profileFromCatalog,
  type CatalogSelection,
} from "../../../domain/vehicle/importProfile";
import {
  catalogVariantFromResponses,
  type VariantResponses,
} from "./variantResponses";

/**
 * One Open EV Directory vehicle -> one local {@link VehicleProfile}, with a
 * report of what the import could not carry (#458). Pure: the caller reads
 * the answers (saved files or `OpenEvDirectoryClient.getVariantResponses`).
 *
 * The source record and the curve are explicit picks, as in the console
 * import: without both, the result lists the candidates and imports nothing.
 */
export interface OedImportInput {
  responses: VariantResponses;
  /** Names the answers in messages, e.g. a file path or the request path. */
  where: string;
  selection?: Partial<CatalogSelection>;
  id?: string;
  name?: string;
  /** ISO 8601; the profile's creation and import time. */
  now: string;
}

/** A field present in the source that the profile does not carry. */
export interface UnmappedField {
  /** Which answer: the variant or its charging curves. */
  document: "variant" | "curves";
  /** RFC 6901 JSON Pointer into that answer. */
  pointer: string;
}

export interface CurrentTypeOutcome {
  /** The profile can be applied with this current type as imported. */
  usable: boolean;
  /** Values to fill in first (never defaulted). */
  missing: EditableSpecField[];
  warnings: ResolveWarning[];
}

export interface OedImportReport {
  /** Spec values the chosen source record does not give (`null`). */
  missingSpecs: string[];
  unmapped: UnmappedField[];
  ac: CurrentTypeOutcome;
  dc: CurrentTypeOutcome;
  /** Facts to read before trusting the profile, e.g. an unmeasured curve. */
  notes: string[];
}

export interface OedCandidates {
  variantId: string;
  name: string;
  sourceRecords: CatalogVariant["sourceRecords"];
  curves: Array<
    Omit<CatalogVariant["curves"][number], "points"> & { pointCount: number }
  >;
}

export type OedImportResult =
  | { status: "imported"; profile: VehicleProfile; report: OedImportReport }
  | { status: "choose"; candidates: OedCandidates; message: string }
  | { status: "error"; message: string };

/** Keys of a source record the profile carries (its specs and provenance). */
const MAPPED_RECORD_KEYS = new Set([
  "key",
  "sourceId",
  "makeName",
  "modelName",
  "variantName",
  "sourceUrl",
  "specifications",
  "license",
]);
const MAPPED_SPEC_KEYS = new Set([
  "usableBatteryKwh",
  "acMaxKw",
  "acPhases",
  "dcMaxKw",
  "acConnectors",
  "dcConnectors",
]);
const MAPPED_LICENSE_KEYS = new Set([
  "id",
  "name",
  "url",
  "attribution",
  "shareAlike",
]);
const MAPPED_CURVE_KEYS = new Set([
  "id",
  "sourceId",
  "sourceRecord",
  "quality",
  "qualityBasis",
  "observations",
  "points",
  "datasetVersion",
  "license",
  // Checked below: the profile's curve is in percent and kW.
  "units",
]);
/** Navigation and repeated context, not vehicle data. */
const IGNORED_KEYS = new Set(["links", "licenses", "variantId"]);

export function importOpenEvDirectoryVehicle(
  input: OedImportInput,
): OedImportResult {
  let variant: CatalogVariant;
  try {
    variant = catalogVariantFromResponses(input.responses, input.where);
  } catch (error) {
    return { status: "error", message: messageOf(error) };
  }

  const sourceRecordKey = input.selection?.sourceRecordKey;
  const curveId = input.selection?.curveId;
  if (sourceRecordKey === undefined || curveId === undefined) {
    return {
      status: "choose",
      candidates: candidatesOf(variant),
      message:
        "Pick one source record and one curve (or no curve): the import never chooses for you",
    };
  }

  const unitsProblem = curveUnitsProblem(input.responses.curves, curveId);
  if (unitsProblem) return { status: "error", message: unitsProblem };

  const imported = profileFromCatalog(
    variant,
    { sourceRecordKey, curveId },
    {
      id: input.id ?? defaultProfileId(variant.id, sourceRecordKey),
      name: input.name,
      now: input.now,
    },
  );
  if (!imported.ok) {
    return {
      status: "error",
      message:
        imported.reason === "source_record_not_found"
          ? `Variant ${variant.id} has no source record ${JSON.stringify(sourceRecordKey)}`
          : `Variant ${variant.id} has no curve ${JSON.stringify(curveId)}`,
    };
  }
  const profile = imported.profile;
  const checked = vehicleProfileSchema.safeParse(profile);
  if (!checked.success) {
    const issue = checked.error.issues[0];
    return {
      status: "error",
      message: `The imported profile is beyond the simulator's limits (${issue?.path.join(".") || "profile"}: ${issue?.message ?? "invalid"})`,
    };
  }

  return {
    status: "imported",
    profile,
    report: reportOf(input.responses, variant, profile),
  };
}

/** A profile id that names the variant and the record; `--id` replaces it. */
export function defaultProfileId(
  variantId: string,
  sourceRecordKey: string,
): string {
  const record = sourceRecordKey.replace(/[^A-Za-z0-9_-]+/g, "-");
  return `oed-${variantId}-${record}`.slice(0, 256);
}

function reportOf(
  responses: VariantResponses,
  variant: CatalogVariant,
  profile: VehicleProfile,
): OedImportReport {
  const origin = profile.origin!;
  const record = variant.sourceRecords.find(
    (r) => r.key === origin.sourceRecordKey,
  )!;
  const missingSpecs = (
    ["usableBatteryKwh", "acMaxKw", "acPhases", "dcMaxKw"] as const
  ).filter((k) => record.specs[k] === null);

  const unmapped: UnmappedField[] = [];
  const rawRecords = arrayAt(responses.variant, "sourceRecords");
  const recordIndex = rawRecords.findIndex(
    (r) => isObject(r) && r.key === origin.sourceRecordKey,
  );
  if (recordIndex >= 0) {
    const raw = rawRecords[recordIndex] as Record<string, unknown>;
    const base = `/sourceRecords/${recordIndex}`;
    for (const [key, value] of Object.entries(raw)) {
      if (!present(value) || IGNORED_KEYS.has(key)) continue;
      if (key === "specifications" && isObject(value)) {
        for (const [spec, v] of Object.entries(value)) {
          if (present(v) && !MAPPED_SPEC_KEYS.has(spec)) {
            unmapped.push({
              document: "variant",
              pointer: `${base}/specifications/${escape(spec)}`,
            });
          }
        }
      } else if (key === "license" && isObject(value)) {
        pushUnmappedKeys(
          unmapped,
          "variant",
          `${base}/license`,
          value,
          MAPPED_LICENSE_KEYS,
        );
      } else if (!MAPPED_RECORD_KEYS.has(key)) {
        unmapped.push({
          document: "variant",
          pointer: `${base}/${escape(key)}`,
        });
      }
    }
  }
  if (origin.curveId !== null) {
    const rawCurves = arrayAt(responses.curves, "items");
    const curveIndex = rawCurves.findIndex(
      (c) => isObject(c) && c.id === origin.curveId,
    );
    if (curveIndex >= 0) {
      const raw = rawCurves[curveIndex] as Record<string, unknown>;
      const base = `/items/${curveIndex}`;
      for (const [key, value] of Object.entries(raw)) {
        if (!present(value) || IGNORED_KEYS.has(key)) continue;
        if (key === "license" && isObject(value)) {
          pushUnmappedKeys(
            unmapped,
            "curves",
            `${base}/license`,
            value,
            MAPPED_LICENSE_KEYS,
          );
        } else if (key === "sourceRecord" && isObject(value)) {
          pushUnmappedKeys(
            unmapped,
            "curves",
            `${base}/sourceRecord`,
            value,
            new Set(["key"]),
          );
        } else if (!MAPPED_CURVE_KEYS.has(key)) {
          unmapped.push({
            document: "curves",
            pointer: `${base}/${escape(key)}`,
          });
        }
      }
    }
  }

  const notes: string[] = [];
  if (origin.curveId === null) {
    notes.push("No curve imported: DC charges flat at the maximum power");
  } else if (origin.curveQuality !== "MEASURED") {
    notes.push(
      `Curve ${origin.curveId} is ${origin.curveQuality}, not measured: ${origin.qualityBasis ?? ""}`.trim(),
    );
  }
  if (origin.licenses.some((l) => l.shareAlike)) {
    notes.push(
      "Part of the data is under a ShareAlike licence: keep evSettings.attribution when sharing scenarios built from it",
    );
  }

  return {
    missingSpecs,
    unmapped,
    ac: outcome(profile, "AC"),
    dc: outcome(profile, "DC"),
    notes,
  };
}

function outcome(
  profile: VehicleProfile,
  currentType: VehicleCurrentType,
): CurrentTypeOutcome {
  const resolved = resolveEvSettings(profile, currentType);
  if (resolved.ok) {
    return { usable: true, missing: [], warnings: resolved.warnings };
  }
  return {
    usable: false,
    missing: resolved.reason === "missing_fields" ? resolved.missing : [],
    warnings: [],
  };
}

/**
 * The profile stores the curve in percent and kW, the units the API declares
 * today (`units: { soc: "percent", power: "kW" }`). A curve declaring other
 * units is refused rather than imported a factor of 1000 off.
 */
function curveUnitsProblem(
  rawCurves: unknown,
  curveId: string | null,
): string | null {
  if (curveId === null) return null;
  const curve = arrayAt(rawCurves, "items").find(
    (c) => isObject(c) && c.id === curveId,
  );
  if (!isObject(curve) || !isObject(curve.units)) return null;
  const { soc, power } = curve.units;
  if (
    (soc === undefined || soc === "percent") &&
    (power === undefined || power === "kW")
  ) {
    return null;
  }
  return `Curve ${curveId} declares units ${JSON.stringify(curve.units)}; only soc "percent" and power "kW" are supported`;
}

function candidatesOf(variant: CatalogVariant): OedCandidates {
  return {
    variantId: variant.id,
    name: `${variant.makeName} ${variant.name}`,
    sourceRecords: variant.sourceRecords,
    curves: variant.curves.map(({ points, ...rest }) => ({
      ...rest,
      pointCount: points.length,
    })),
  };
}

function pushUnmappedKeys(
  out: UnmappedField[],
  document: UnmappedField["document"],
  base: string,
  value: Record<string, unknown>,
  mapped: ReadonlySet<string>,
): void {
  for (const [key, v] of Object.entries(value)) {
    if (present(v) && !mapped.has(key)) {
      out.push({ document, pointer: `${base}/${escape(key)}` });
    }
  }
}

function arrayAt(body: unknown, key: string): unknown[] {
  if (!isObject(body)) return [];
  const value = body[key];
  return Array.isArray(value) ? value : [];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `null`, `[]` and `{}` carry nothing, so nothing is lost by not mapping them. */
function present(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (isObject(value)) return Object.keys(value).length > 0;
  return true;
}

function escape(token: string): string {
  return token.replaceAll("~", "~0").replaceAll("/", "~1");
}

function messageOf(error: unknown): string {
  if (error instanceof VehicleCatalogError) return error.message;
  return error instanceof Error ? error.message : String(error);
}
