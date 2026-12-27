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
 * One configuration key a station starts with (OCPP 1.6 configuration keys;
 * on 2.x the store key behind a Device Model variable). Names a built-in key
 * to change its starting value or rules, or declares a vendor-specific one.
 */
export const configurationKeySeedSchema = z
  .object({
    key: z
      .string()
      .min(1)
      .max(50)
      .regex(/^[\x21-\x7e]+$/, "printable ASCII without spaces")
      .describe("Key name, CiString50 (case-sensitive, as on the wire)"),
    value: z
      .union([
        z.number().int(),
        z.string().max(500),
        z.boolean(),
        z.array(z.string().max(500)).max(256),
      ])
      .optional()
      .describe(
        "Starting value, in the key's own type (integer, string, boolean, or a list of strings for a CSL key). Optional for a built-in key (it keeps its default), required for a vendor-specific one",
      ),
    readonly: z
      .boolean()
      .optional()
      .describe(
        "true: ChangeConfiguration answers Rejected and SetVariables answers Rejected with reasonCode ReadOnly. false makes a vendor-specific key writable; a built-in read-only key cannot be made writable",
      ),
    type: z
      .enum(["integer", "string", "boolean", "array"])
      .optional()
      .describe(
        "Value type. Inferred from `value` when absent; for a built-in key it must be the key's own type",
      ),
    min: z
      .number()
      .int()
      .optional()
      .describe("Smallest accepted value of an integer key (inclusive)"),
    max: z
      .number()
      .int()
      .optional()
      .describe("Largest accepted value of an integer key (inclusive)"),
    allowed: z
      .array(z.string().max(500))
      .max(256)
      .optional()
      .describe(
        "The only values a string key accepts, or the only items a list key may hold (for example the measurands a station reports)",
      ),
    maxItems: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("Most items a list key accepts"),
  })
  .strict();

/**
 * The starting configuration of the station (OCPP 1.6 section 9; on 2.x the
 * store keys behind the Device Model variables). Applied to the station's
 * real configuration store, so GetConfiguration, ChangeConfiguration,
 * GetVariables and SetVariables enforce it and the station acts on it.
 */
export const configurationSeedSchema = z
  .object({
    keys: z
      .array(configurationKeySeedSchema)
      .max(512)
      .optional()
      .describe("Keys to seed, in the order GetConfiguration lists new ones"),
    unsupported: z
      .array(z.string().min(1).max(50))
      .max(512)
      .optional()
      .describe(
        "Keys the station does not have: GetConfiguration lists them under unknownKey and ChangeConfiguration answers NotSupported",
      ),
  })
  .strict();

/**
 * One scripted fault of the station (`chargerCapabilities.faults`): what it
 * waits for, what it does to the frame or the connection, and how often.
 */
export const wireFaultSchema = z
  .object({
    when: z
      .object({
        on: z
          .string()
          .regex(/^((reply|sent):[A-Za-z][A-Za-z0-9]{0,63}|dropped)$/)
          .describe(
            "reply:<Action> (the station answers that CSMS CALL), sent:<Action> (the station sends that CALL) or dropped (the connection closed)",
          ),
        nth: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("The n-th match fires (1-based, default 1)"),
        match: z
          .record(z.string(), z.unknown())
          .optional()
          .describe(
            "Partial match on the payload of the frame (objects as a subset); reply and sent triggers only",
          ),
      })
      .strict(),
    do: z
      .enum([
        "malformedJson",
        "truncateFrame",
        "silence",
        "rewrite",
        "lose",
        "delay",
        "duplicate",
        "sendBefore",
        "sendAfter",
        "suppress",
        "hold",
        "reorder",
        "reboot",
        "dropConnection",
        "noReconnect",
      ])
      .describe(
        "malformedJson / truncateFrame: the matching frame goes out invalid or cut in half; rewrite: set and/or remove payload fields (the station still believes it sent the original); lose: the frame is lost on the wire, the station waits and follows its own retry policy; delay: the frame leaves forMs later; duplicate: copies extra copies follow it; sendBefore / sendAfter: the frame given goes out just before or after it; suppress: a sent CALL is never sent and the station gets `answer` as the CALLRESULT; hold: the frame is kept until a release (or forMs); reorder: the frame goes out behind the next frame; silence: after it no frame leaves for forMs; reboot: LocalReset; dropConnection: the connection closes (reconnect after forMs when given); noReconnect: the connection closes and stays closed until a connect",
      ),
    set: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        'rewrite: payload fields to set by path (idTagInfo.status, meterValue[0].sampledValue[1].value); the value is any JSON, or a station value: { $from: "station.connector.1.transactionId|idTag|meterWh|status" } or { $from: "station.now", offsetSeconds, format: iso|noFraction, utcOffset: "+09:00" }',
      ),
    remove: z
      .array(z.string())
      .optional()
      .describe("rewrite: payload paths to remove"),
    frame: z
      .union([z.string().min(1).max(65535), z.array(z.unknown())])
      .optional()
      .describe(
        "sendBefore / sendAfter: a complete frame as text or as a JSON array",
      ),
    id: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/)
      .optional()
      .describe("Names the rule; a release lets its held frames go out"),
    answer: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        "suppress (required): the CALLRESULT payload the station gets in place of the CSMS's",
      ),
    copies: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe("duplicate: extra copies (default 1)"),
    every: z
      .boolean()
      .optional()
      .describe("Fire on every match from nth on, not once"),
    afterMs: z
      .number()
      .int()
      .min(0)
      .max(86_400_000)
      .optional()
      .describe("reboot, dropConnection, noReconnect: delay of the effect"),
    forMs: z
      .number()
      .int()
      .min(0)
      .max(86_400_000)
      .optional()
      .describe(
        "silence and delay (required): how long no frame leaves, or how long the frame is held; hold (optional): release after this long; dropConnection: how long the reconnect is held back",
      ),
  })
  .strict();

/**
 * What the station does with the charging profiles a CSMS sends where the
 * standard leaves it free (`chargerCapabilities.smartCharging`).
 */
export const smartChargingPolicySchema = z
  .object({
    acceptStackLevels: z
      .object({
        min: z.number().int().min(0).optional(),
        max: z.number().int().min(0).optional(),
      })
      .strict()
      .refine(
        (l) => l.min === undefined || l.max === undefined || l.min <= l.max,
        {
          message: "min is above max",
        },
      )
      .optional()
      .describe(
        "Stack levels the station takes (inclusive); a profile outside is Rejected (2.x reasonCode InvalidStackLevel)",
      ),
    acceptPurposes: z
      .array(
        z.enum([
          "ChargePointMaxProfile",
          "ChargingStationMaxProfile",
          "TxDefaultProfile",
          "TxProfile",
        ]),
      )
      .min(1)
      .optional()
      .describe(
        "Purposes the station takes; another is Rejected (2.x reasonCode UnsupportedPurpose)",
      ),
    acceptKinds: z
      .array(z.enum(["Absolute", "Recurring", "Relative"]))
      .min(1)
      .optional()
      .describe(
        "Kinds the station takes; another is Rejected (2.x reasonCode UnsupportedKind)",
      ),
    acceptRateUnits: z
      .array(z.enum(["A", "W"]))
      .min(1)
      .optional()
      .describe(
        "Rate units the station takes; another is Rejected (2.x reasonCode UnsupportedRateUnit)",
      ),
    applyLimit: z
      .enum(["applied", "acceptedNotApplied"])
      .optional()
      .describe(
        "acceptedNotApplied: a profile is stored and answered Accepted, but its limit never reaches the vehicle. Default applied",
      ),
    profilesLostOn: z
      .array(
        z.enum([
          "boot",
          "connectionLoss",
          "transactionEnd",
          "transactionEnd:all",
        ]),
      )
      .min(1)
      .optional()
      .describe(
        "When the station silently forgets its profiles: boot (all of them, when it reboots or power returns), connectionLoss (the station-wide ones, as soon as the connection is lost: the station then draws its full rating until it is back; the OCPP default keeps them in force, 1.6 3.13.6, K06.FR.01), transactionEnd (the TxProfile of the ended transaction, which a station does anyway) or transactionEnd:all (every profile of that connector)",
      ),
  })
  .strict();

/**
 * When the station sends the BootNotification that follows a socket open
 * (`chargerCapabilities.boot`).
 */
export const bootPolicySchema = z
  .object({
    mode: z
      .enum(["normal", "untilTrigger"])
      .optional()
      .describe(
        "normal (default): the BootNotification follows the socket open. untilTrigger: none is sent on its own; the station waits for a CSMS TriggerMessage(BootNotification)",
      ),
    delayMs: z
      .number()
      .int()
      .min(0)
      .max(3_600_000)
      .optional()
      .describe(
        "Wait this long (station clock) after the socket open before the BootNotification; not with untilTrigger",
      ),
  })
  .strict()
  .refine((b) => !(b.mode === "untilTrigger" && (b.delayMs ?? 0) > 0), {
    message: "delayMs does not go with mode untilTrigger",
  });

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
      )
      .default([])
      .describe(
        "Per-connector hardware limits. Absent: none (the same as an empty list), so a block that only seeds configuration needs no connectors",
      ),
    mainMeter: mainMeterSchema.optional(),
    powerSharing: powerSharingSchema.optional(),
    configuration: configurationSeedSchema
      .optional()
      .describe(
        "The configuration the station starts with: values, read-only keys, ranges, allowed values, vendor-specific keys and keys it does not support. Precedence: built-in defaults, then this block, then values the CSMS changed and the state database kept, then the station options that name a key (webSocketPingInterval, securityProfile, authorizationKey, cpoName). Absent: the built-in configuration",
      ),
    faults: z
      .array(wireFaultSchema)
      .max(100)
      .optional()
      .describe(
        "Faults the station applies at its transport edge, tried in order: malformed or truncated frames, silence, a reboot or a dropped connection after a given answer or message, no reconnect. OCPP-J only. Absent: none",
      ),
    smartCharging: smartChargingPolicySchema
      .optional()
      .describe(
        "What the station accepts, applies and forgets of the charging profiles a CSMS sends (stack levels, purposes, kinds, rate units, whether a limit reaches the vehicle, when profiles are lost). Absent: the standard behaviour",
      ),
    boot: bootPolicySchema
      .optional()
      .describe(
        "When the BootNotification of a socket open is sent: at once (default), after delayMs, or only when the CSMS triggers it. Resets, firmware updates and TriggerMessage send it as before. Absent: at once",
      ),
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
  readonly configuration?: {
    readonly keys?: ReadonlyArray<
      Readonly<
        Omit<z.infer<typeof configurationKeySeedSchema>, "allowed" | "value">
      > & {
        readonly value?: string | number | boolean | readonly string[];
        readonly allowed?: readonly string[];
      }
    >;
    readonly unsupported?: readonly string[];
  };
  readonly faults?: ReadonlyArray<z.infer<typeof wireFaultSchema>>;
  readonly smartCharging?: {
    readonly acceptStackLevels?: {
      readonly min?: number;
      readonly max?: number;
    };
    readonly acceptPurposes?: readonly string[];
    readonly acceptKinds?: readonly string[];
    readonly acceptRateUnits?: readonly string[];
    readonly applyLimit?: "applied" | "acceptedNotApplied";
    readonly profilesLostOn?: ReadonlyArray<
      "boot" | "connectionLoss" | "transactionEnd" | "transactionEnd:all"
    >;
  };
  readonly boot?: z.infer<typeof bootPolicySchema>;
  readonly tariffCost?: z.infer<typeof tariffCostCapabilitySchema>;
  readonly displayMessages?: z.infer<typeof displayMessagesCapabilitySchema>;
  readonly externalLimits?: z.infer<typeof externalLimitsCapabilitySchema>;
  readonly csmsUrlChange?: z.infer<typeof csmsUrlChangeCapabilitySchema>;
  readonly networkFailover?: z.infer<typeof networkFailoverCapabilitySchema>;
}
