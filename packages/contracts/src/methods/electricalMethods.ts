import { z } from "zod";
import { STR_64K } from "../limits";

/**
 * External electrical limits (#931, docs/concepts/control-plane.md
 * "External electrical limits"): a site energy or load management system
 * caps a connector's power or current without being the CSMS. A limit is one
 * independent term of the connector's operating point; it never writes a
 * charging profile or the EV settings. Every limit has a lease on the
 * station's simulation clock and falls away when it runs out.
 *
 * Cross-field rules (at least one of `maxPowerW` / `maxCurrentA`, `ttlMs` or
 * `validUntil` but not both, the lease bound, the number of sources) are
 * checked by the store and answered as `invalid_params` with a message.
 */

/** A day: the longest lease. */
const LEASE_MAX_MS = 24 * 60 * 60 * 1000;

const target = {
  cpId: STR_64K,
  connectorId: z.number().int().min(1).max(1_000),
  source: z
    .string()
    .regex(/^[a-z0-9._-]{1,64}$/)
    .describe(
      "Owner of the limit, [a-z0-9._-]{1,64}; a source edits only its own limit",
    ),
};

const lease = {
  ttlMs: z
    .number()
    .int()
    .min(1)
    .max(LEASE_MAX_MS)
    .optional()
    .describe("Lease length from now in ms; default 60000"),
  validUntil: z
    .number()
    .int()
    .optional()
    .describe("Lease end in simulation-clock epoch ms; not with ttlMs"),
};

export const electricalLimitSchema = z
  .object({
    connectorId: z.number().int(),
    source: STR_64K,
    maxPowerW: z.number().optional(),
    maxCurrentA: z.number().optional(),
    side: z.enum(["grid", "vehicle"]),
    setAt: z.number(),
    /** `null` for a fallback cap (`onExpiry`), which holds until cleared. */
    validUntil: z.number().nullable(),
    onExpiry: z
      .object({
        maxPowerW: z.number().optional(),
        maxCurrentA: z.number().optional(),
      })
      .strict()
      .optional(),
    fallback: z.literal(true).optional(),
    limitSource: z.enum(["EMS", "SO", "Other"]).optional(),
    gridCritical: z.boolean().optional(),
  })
  .strict();

/** What binds the connector now, from its operating point. `null`: no cap. */
const effectiveSchema = z
  .object({
    connectorId: z.number().int(),
    externalCapW: z.number().nullable(),
    boundW: z.number().nullable(),
    limitedBy: z.enum([
      "schedule",
      "charger",
      "vehicle",
      "external",
      "suspended",
      "none",
    ]),
  })
  .strict();

/**
 * `connectors[].electricalLimit` of the daemon status (#931): present only
 * while the connector has an active external limit, so a station without one
 * reports exactly what it did before.
 */
export const electricalLimitSnapshotSchema = effectiveSchema
  .omit({ connectorId: true })
  .extend({ limits: z.array(electricalLimitSchema).max(8) })
  .strict();

/**
 * One connector's electrical state (#931, D6 of the design note), version 1.
 * Every number comes from the connector's operating point (or, for energy,
 * the register MeterValues read): no second calculation. W, A, V, Wh, %; a
 * quantity with no known bound is `null`, never Infinity.
 */
export const electricalConnectorSnapshotSchema = z
  .object({
    connectorId: z.number().int(),
    ocppStatus: STR_64K,
    state: z.enum([
      "disconnected",
      "connected",
      "ready",
      "charging",
      "suspended",
    ]),
    requestedW: z.number().nullable(),
    offeredW: z.number(),
    deliveredW: z.number(),
    gridInputW: z.number(),
    currentA: z.number(),
    offeredCurrentA: z.number(),
    voltageV: z.number(),
    phases: z.number().int(),
    soc: z.number().nullable(),
    energyImportWh: z.number(),
    bounds: z
      .object({
        scheduleW: z.number().nullable(),
        chargerW: z.number().nullable(),
        externalW: z.number().nullable(),
        vehicleW: z.number().nullable(),
      })
      .strict(),
    limitedBy: effectiveSchema.shape.limitedBy,
    limits: z.array(electricalLimitSchema).max(8),
  })
  .strict();

const limitResult = z
  .object({ limit: electricalLimitSchema, effective: effectiveSchema })
  .strict();

export const ELECTRICAL_METHODS = {
  "electrical.limit.set": {
    params: z.object({
      ...target,
      maxPowerW: z
        .number()
        .min(0)
        .max(10_000_000)
        .optional()
        .describe("Power cap in W on `side`"),
      maxCurrentA: z
        .number()
        .min(0)
        .max(100_000)
        .optional()
        .describe(
          "Current cap in A, converted with the connector's voltage, phases and power factor (DC: the output current)",
        ),
      side: z
        .enum(["grid", "vehicle"])
        .optional()
        .describe(
          "grid (default): the AC input, DC conversion losses included; vehicle: the connector output",
        ),
      ...lease,
      onExpiry: z
        .object({
          maxPowerW: z.number().min(0).max(10_000_000).optional(),
          maxCurrentA: z.number().min(0).max(100_000).optional(),
        })
        .optional()
        .describe(
          "Fallback cap once the lease runs out, held until cleared; absent: the limit falls away",
        ),
      limitSource: z
        .enum(["EMS", "SO", "Other"])
        .optional()
        .describe(
          "OCPP 2.x chargingLimitSource of the limit (default EMS; never CSO); reported while SmartChargingCtrlr.ExternalControlSignalsEnabled is true",
        ),
      gridCritical: z
        .boolean()
        .optional()
        .describe("OCPP 2.x isGridCritical of the reported limit"),
    }),
    result: limitResult,
  },
  "electrical.limit.renew": {
    params: z.object({ ...target, ...lease }),
    result: limitResult,
  },
  "electrical.limit.clear": {
    params: z.object({
      cpId: STR_64K,
      connectorId: target.connectorId,
      source: target.source
        .optional()
        .describe("Absent: clear every source's limit on the connector"),
    }),
    result: z
      .object({ cleared: z.number().int(), effective: effectiveSchema })
      .strict(),
  },
  "electrical.limit.get": {
    params: z.object({
      cpId: STR_64K,
      connectorId: target.connectorId.optional(),
    }),
    result: z
      .object({
        limits: z.array(electricalLimitSchema).max(8_000),
        connectors: z.array(effectiveSchema).max(1_000),
      })
      .strict(),
  },
  "electrical.snapshot": {
    params: z.object({
      cpId: STR_64K,
      connectorId: target.connectorId.optional(),
    }),
    result: z
      .object({
        version: z.literal(1),
        cpId: STR_64K,
        /** Simulation-clock epoch ms of the read. */
        at: z.number(),
        connectors: z.array(electricalConnectorSnapshotSchema).max(1_000),
      })
      .strict(),
  },
} satisfies Record<string, { params: z.ZodTypeAny; result: z.ZodTypeAny }>;

export type ElectricalLimitWire = z.infer<typeof electricalLimitSchema>;
export type ElectricalEffectiveWire = z.infer<typeof effectiveSchema>;
export type ElectricalLimitSnapshotWire = z.infer<
  typeof electricalLimitSnapshotSchema
>;
export type ElectricalConnectorSnapshotWire = z.infer<
  typeof electricalConnectorSnapshotSchema
>;
