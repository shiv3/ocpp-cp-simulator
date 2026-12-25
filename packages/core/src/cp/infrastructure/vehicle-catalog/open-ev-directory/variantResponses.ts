import type { z } from "zod";

import { catalogVariantSchema } from "@ocpp-cp-simulator/contracts/vehicle";
import {
  VehicleCatalogError,
  type CatalogVariant,
} from "../../../domain/vehicle/VehicleCatalog";
import { variantChargingCurvesSchema, variantSchema } from "./dto";

/**
 * The two Open EV Directory answers a vehicle is imported from (#458):
 * `GET /v1/variants/{id}` and `GET /v1/variants/{id}/charging-curves`, as the
 * API sent them. Pure: no I/O, so the same mapping serves the HTTP client and
 * an offline import of saved responses (`ocpp-cp-sim vehicle import`).
 */
export interface VariantResponses {
  variant: unknown;
  /** `null` = no curves answer: the variant is imported without curves. */
  curves: unknown;
}

/**
 * The catalog variant the two answers describe, checked against the shapes
 * the adapter reads (`dto.ts`) and the limits the simulator carries a variant
 * under. Throws `VehicleCatalogError("invalid_response")` otherwise; `where`
 * names the request (or file) in the message.
 */
export function catalogVariantFromResponses(
  responses: VariantResponses,
  where: string,
): CatalogVariant {
  const variant = parseOrThrow(variantSchema, responses.variant, where);
  const curves =
    responses.curves === null
      ? { items: [] }
      : parseOrThrow(
          variantChargingCurvesSchema,
          responses.curves,
          `${where} charging curves`,
        );
  return toCatalogVariant(variant, curves, where);
}

/** The DTO -> domain mapping; also used by `OpenEvDirectoryClient`. */
export function toCatalogVariant(
  variant: z.infer<typeof variantSchema>,
  curves: z.infer<typeof variantChargingCurvesSchema>,
  where: string,
): CatalogVariant {
  const mapped: CatalogVariant = {
    id: variant.id,
    name: variant.name,
    makeName: variant.make.name,
    modelName: variant.model.name,
    datasetVersion: variant.datasetVersion ?? null,
    sourceRecords: variant.sourceRecords.map((r) => ({
      key: r.key,
      sourceId: r.sourceId,
      makeName: r.makeName,
      modelName: r.modelName,
      variantName: r.variantName ?? "",
      year: r.year ?? null,
      yearKind: r.yearKind ?? null,
      markets: r.markets ?? [],
      sourceUrl: r.sourceUrl ?? null,
      specs: {
        usableBatteryKwh: r.specifications.usableBatteryKwh ?? null,
        acMaxKw: r.specifications.acMaxKw ?? null,
        acPhases: r.specifications.acPhases ?? null,
        dcMaxKw: r.specifications.dcMaxKw ?? null,
        acConnectors: r.specifications.acConnectors ?? [],
        dcConnectors: r.specifications.dcConnectors ?? [],
      },
      license: { ...r.license },
    })),
    curves: curves.items.map((c) => ({
      id: c.id,
      sourceId: c.sourceId,
      sourceRecordKey: c.sourceRecord.key,
      quality: c.quality,
      qualityBasis: c.qualityBasis,
      originalQuality: c.originalQuality,
      observations: [...c.observations],
      points: c.points.map((p) => ({
        socPercent: p.socPercent,
        powerKw: p.powerKw,
      })),
      datasetVersion: c.datasetVersion ?? null,
      license: { ...c.license },
    })),
  };
  return withinLimits(catalogVariantSchema, mapped, where);
}

function parseOrThrow<S extends z.ZodType>(
  schema: S,
  body: unknown,
  where: string,
): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const at = issue?.path.join(".") || "answer";
  throw new VehicleCatalogError(
    "invalid_response",
    `Open EV Directory ${where} answered with an unexpected shape (${at}: ${issue?.message ?? "invalid"})`,
  );
}

/**
 * The answer, checked against the limits the simulator carries it under
 * (`packages/contracts/src/vehicle.ts`): the same schema the daemon's RPC validates
 * its result with, so a variant past them is refused the same way in both
 * console modes instead of failing only through the daemon.
 */
export function withinLimits<S extends z.ZodType>(
  schema: S,
  value: z.infer<S>,
  path: string,
): z.infer<S> {
  const checked = schema.safeParse(value);
  if (checked.success) return value;
  const issue = checked.error.issues[0];
  const where = issue?.path.join(".") || "answer";
  throw new VehicleCatalogError(
    "invalid_response",
    `Open EV Directory ${path} answered beyond the simulator's limits (${where}: ${issue?.message ?? "invalid"})`,
  );
}
