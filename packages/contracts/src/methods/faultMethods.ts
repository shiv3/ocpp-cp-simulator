import { z } from "zod";
import { STR_256, STR_64K } from "../limits";

/** The OCPP 1.6 ChargePointErrorCode values a fault can name (not NoError). */
const FAULT_ERROR_CODES = [
  "ConnectorLockFailure",
  "EVCommunicationError",
  "GroundFailure",
  "HighTemperature",
  "InternalError",
  "LocalListConflict",
  "OtherError",
  "OverCurrentFailure",
  "OverVoltage",
  "PowerMeterFailure",
  "PowerSwitchFailure",
  "ReaderFailure",
  "ResetFailure",
  "UnderVoltage",
  "WeakSignal",
] as const;

const activeFaultSchema = z.object({
  faultId: STR_256,
  connectorId: z.number().int().min(0),
  severity: z.enum(["warning", "fault"]),
  errorCode: z.string().max(64),
  vendorErrorCode: z.string().max(64).optional(),
  mrec: z.number().int().optional(),
  info: z.string().max(64).optional(),
  interruptCharging: z.boolean(),
  raisedAt: z.string().max(64),
});

const faultFailureSchema = z.object({
  ok: z.literal(false),
  error: z.string().max(64),
});

/** `{ ok: true, ...value }` or `{ ok: false, error }`. */
const faultAnswer = <T extends z.ZodRawShape>(value: T) =>
  z.union([z.object({ ok: z.literal(true), ...value }), faultFailureSchema]);

/**
 * #1154: stateful hardware faults. Answers `{ ok: true, ... }` or
 * `{ ok: false, error }` with `cp_not_found`, `unknown_connector`,
 * `unknown_mrec`, `no_fault_code`, `no_selector`, `fault_not_found`,
 * `duplicate_fault_id`, `unsupported_transport` (an OCPP-S charge point) or
 * `powered_off`.
 */
export const FAULT_METHODS = {
  "fault.raise": {
    params: z.object({
      cpId: STR_64K,
      connectorId: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Connector the fault belongs to; 0 or absent: the station"),
      mrec: z
        .number()
        .int()
        .min(1)
        .max(999)
        .optional()
        .describe(
          "An MREC number from the built-in table; sets the error code and the CXnnn tech code",
        ),
      errorCode: z
        .enum(FAULT_ERROR_CODES)
        .optional()
        .describe("OCPP 1.6 errorCode when no mrec is given"),
      vendorErrorCode: z
        .string()
        .max(50)
        .optional()
        .describe("1.6 vendorErrorCode / 2.x techCode when no mrec is given"),
      info: z.string().max(50).optional(),
      severity: z
        .enum(["warning", "fault"])
        .optional()
        .describe(
          "fault (default): the connector is Faulted and the running transaction stops; warning: the error is reported, nothing is blocked",
        ),
      interruptCharging: z
        .boolean()
        .optional()
        .describe("fault only: stop the running transaction (default true)"),
      faultId: STR_256.optional().describe("A name for the fault"),
    }),
    result: faultAnswer({
      fault: activeFaultSchema,
      alreadyActive: z.boolean(),
      transactionStopped: z.boolean(),
    }),
  },
  "fault.clear": {
    params: z.object({
      cpId: STR_64K,
      faultId: STR_256.optional(),
      connectorId: z.number().int().min(0).optional(),
      mrec: z.number().int().min(1).max(999).optional(),
      all: z.boolean().optional(),
    }),
    result: faultAnswer({ cleared: z.array(activeFaultSchema).max(1000) }),
  },
  "fault.list": {
    params: z.object({ cpId: STR_64K }),
    result: faultAnswer({ faults: z.array(activeFaultSchema).max(1000) }),
  },
} satisfies Record<string, { params: z.ZodTypeAny; result: z.ZodTypeAny }>;
