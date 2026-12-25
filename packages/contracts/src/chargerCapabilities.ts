import { z } from "zod";

const pct = z.number().min(0).max(50).finite();

// The SampledValue values an override may set, as every JSON version defines
// them; mirrors `overridesProblem` in core's `MeterRealism.ts` (#846).
const overrideLocation = z.enum(["Body", "Cable", "EV", "Inlet", "Outlet"]);
const overrideContext = z.enum([
  "Interruption.Begin",
  "Interruption.End",
  "Other",
  "Sample.Clock",
  "Sample.Periodic",
  "Transaction.Begin",
  "Transaction.End",
  "Trigger",
]);
const overridePhase = z.enum([
  "L1",
  "L2",
  "L3",
  "N",
  "L1-N",
  "L2-N",
  "L3-N",
  "L1-L2",
  "L2-L3",
  "L3-L1",
]);

const sampledValueOverrideSchema = z
  .object({
    measurand: z.string().regex(/^[A-Za-z][A-Za-z.]*$/),
    phase: z.string().optional(),
    set: z
      .object({
        unit: z.string().min(1).max(20).optional(),
        multiplier: z.number().int().optional(),
        decimals: z.number().int().min(0).max(10).optional(),
        location: overrideLocation.optional(),
        context: overrideContext.optional(),
        phase: overridePhase.optional(),
        value: z
          .string()
          .regex(/^-?\d+(\.\d+)?$/)
          .optional(),
        omit: z.boolean().optional(),
      })
      .strict(),
  })
  .strict();

/** Opt-in meter realism of one connector (#614-#616); see
 *  `MeterRealism` in `@ocpp-cp-simulator/core`. */
export const meterRealismSchema = z
  .object({
    seed: z.number().int().optional(),
    fluctuation: z
      .object({
        voltagePct: pct.optional(),
        currentPct: pct.optional(),
        powerPct: pct.optional(),
      })
      .strict()
      .optional(),
    rampUp: z
      .object({
        shape: z.enum(["linear", "sigmoid"]),
        durationSeconds: z.number().positive().finite(),
      })
      .strict()
      .optional(),
    phases: z
      .object({
        voltageImbalancePct: pct.optional(),
        loadImbalancePct: pct.optional(),
        lineToLine: z.boolean().optional(),
      })
      .strict()
      .optional(),
    export: z
      .object({ powerW: z.number().positive().finite() })
      .strict()
      .optional(),
    sampledValues: z.array(sampledValueOverrideSchema).max(100).optional(),
    energyFromPower: z.boolean().optional(),
  })
  .strict();

/** The station's main meter on connector 0 / EVSE 0 (#617). */
export const mainMeterSchema = z
  .object({
    baseLoadW: z.number().min(0).finite().optional(),
    voltageV: z.number().positive().finite().optional(),
    phases: z.union([z.literal(1), z.literal(3)]).optional(),
    seed: z.number().int().optional(),
    voltagePct: pct.optional(),
    sampledValues: z.array(sampledValueOverrideSchema).max(100).optional(),
  })
  .strict();

/** How the station divides one power budget between its connectors (#608). */
export const powerSharingSchema = z
  .object({
    totalPowerW: z
      .number()
      .positive()
      .finite()
      .optional()
      .describe("The station's total power in watts"),
    strategy: z
      .enum(["equal", "active"])
      .optional()
      .describe(
        "equal: split between all connectors; active: between the connectors with a running transaction (default equal)",
      ),
    currentLimit: z
      .object({
        key: z.string().min(1).max(50),
        valueA: z.number().positive().finite(),
        voltageV: z.number().positive().finite().optional(),
        phases: z.union([z.literal(1), z.literal(3)]).optional(),
      })
      .strict()
      .optional()
      .describe(
        "A non-standard configuration key carrying the station current limit in amperes; ChangeConfiguration on it changes the budget",
      ),
  })
  .strict()
  .refine((v) => v.totalPowerW !== undefined || v.currentLimit !== undefined, {
    message: "powerSharing needs totalPowerW or currentLimit",
  });

/** The discharge side of one connector (V2X, OCPP 2.1 block Q, #1159). */
export const bidirectionalSchema = z
  .object({
    maxDischargePowerW: z
      .number()
      .positive()
      .finite()
      .describe("Most the hardware takes out of a vehicle, watts"),
    derControls: z
      .array(z.string().min(1).max(50))
      .max(22)
      .optional()
      .describe(
        "DER control types the EVSE supports (OCPP 2.1 DERControlEnumType); absent: none",
      ),
  })
  .strict();

/**
 * OCPP 2.x block I: the station has a display for tariff and cost
 * (TariffCostCtrlr, Part 2 §2.10). The values are the initial ones of the
 * ReadWrite variables; a SetVariables changes them later.
 */
export const tariffCostCapabilitySchema = z
  .object({
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional()
      .describe("ISO 4217 currency code (Currency); default EUR"),
    tariffFallbackMessage: z
      .string()
      .max(255)
      .optional()
      .describe("Shown when no driver-specific tariff is known (I04)"),
    totalCostFallbackMessage: z
      .string()
      .max(255)
      .optional()
      .describe("Shown when a transaction ends offline (I05)"),
  })
  .strict();

/**
 * OCPP 2.x block O: the station has a display (DisplayMessageCtrlr, Part 2
 * §2.12). Nothing to configure yet; the object leaves room for options.
 */
export const displayMessagesCapabilitySchema = z.object({}).strict();

/**
 * OCPP 2.x: the station reports its external electrical limits to the CSMS
 * (SmartChargingCtrlr, K11-K13). Nothing to configure yet.
 */
export const externalLimitsCapabilitySchema = z.object({}).strict();

/**
 * A daemon-hosted OCPP 1.6J station can be moved to another central system
 * through the vendor keys `SimCsmsUrl` and `SimOcppVersion` (#569). Nothing to
 * configure yet.
 */
export const csmsUrlChangeCapabilitySchema = z.object({}).strict();

/**
 * OCPP 2.x: the station fails over between its stored network connection
 * profiles (OCPPCommCtrlr.NetworkConfigurationPriority, B09 and B10).
 * Nothing to configure yet.
 */
export const networkFailoverCapabilitySchema = z.object({}).strict();

/**
 * What the charger hardware delivers (#327): the charger side of "vehicle
 * demand ∩ charger capability ∩ CSMS allocation". Per connector, in watts;
 * the station aggregate is `powerSharing` (#608), absent by default.
 */
export const chargerCapabilitiesSchema = z
  .object({
    connectors: z
      .array(
        z
          .object({
            connectorId: z
              .number()
              .int()
              .min(1)
              .describe("1-based connector id, as on the wire"),
            maxDeliveryPowerW: z
              .number()
              .positive()
              .finite()
              .describe("Most the hardware delivers on this connector, watts"),
            dcEfficiency: z
              .number()
              .gt(0)
              .max(1)
              .optional()
              .describe(
                "DC conversion efficiency; the grid-side meter reads the input",
              ),
            meter: meterRealismSchema.optional(),
            bidirectional: bidirectionalSchema.optional(),
          })
          .strict(),
      )
      .max(1_000)
      .refine(
        (list) => new Set(list.map((c) => c.connectorId)).size === list.length,
        { message: "a connectorId appears twice" },
      ),
    mainMeter: mainMeterSchema.optional(),
    powerSharing: powerSharingSchema.optional(),
    tariffCost: tariffCostCapabilitySchema
      .optional()
      .describe(
        "OCPP 2.x: the station shows tariff and cost (TariffCostCtrlr); absent: the variables are not published",
      ),
    networkFailover: networkFailoverCapabilitySchema
      .optional()
      .describe(
        "OCPP 2.x: the station connects through its stored network profiles in the order of OCPPCommCtrlr.NetworkConfigurationPriority (B09, B10); absent: those variables are not published and the station connects to its own URL",
      ),
    csmsUrlChange: csmsUrlChangeCapabilitySchema
      .optional()
      .describe(
        "Daemon-hosted OCPP 1.6J: the station has the vendor keys SimCsmsUrlChange, SimCsmsUrl, SimOcppVersion and their *Pending keys that move it to another central system; absent: it has none of them (GetConfiguration lists them under unknownKey)",
      ),
    externalLimits: externalLimitsCapabilitySchema
      .optional()
      .describe(
        "OCPP 2.x: the station can report external electrical limits (SmartChargingCtrlr.ExternalControlSignalsEnabled, NotifyChargingLimitWithSchedules, LimitChangeSignificance); absent: those variables are not published and nothing is reported",
      ),
    displayMessages: displayMessagesCapabilitySchema
      .optional()
      .describe(
        "OCPP 2.x: the station has a display and stores display messages (DisplayMessageCtrlr, O01-O06); absent: SetDisplayMessage is Rejected and GetDisplayMessages and ClearDisplayMessage answer Unknown",
      ),
  })
  .strict();

export type WireChargerCapabilities = z.infer<typeof chargerCapabilitiesSchema>;

/** The same shape read-only, for code that only carries it. */
export interface ReadonlyChargerCapabilities {
  readonly connectors: ReadonlyArray<{
    readonly connectorId: number;
    readonly maxDeliveryPowerW: number;
    readonly dcEfficiency?: number;
    readonly meter?: z.infer<typeof meterRealismSchema>;
    readonly bidirectional?: Readonly<z.infer<typeof bidirectionalSchema>>;
  }>;
  readonly mainMeter?: z.infer<typeof mainMeterSchema>;
  readonly powerSharing?: z.infer<typeof powerSharingSchema>;
  readonly tariffCost?: z.infer<typeof tariffCostCapabilitySchema>;
  readonly displayMessages?: z.infer<typeof displayMessagesCapabilitySchema>;
  readonly externalLimits?: z.infer<typeof externalLimitsCapabilitySchema>;
  readonly csmsUrlChange?: z.infer<typeof csmsUrlChangeCapabilitySchema>;
  readonly networkFailover?: z.infer<typeof networkFailoverCapabilitySchema>;
}
