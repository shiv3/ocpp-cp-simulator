/**
 * Types of the trace invariant checker (#1227, docs/entities/trace-check.md).
 *
 * The checker reads trace v1.1 records (docs/concepts/trace-format.md). It
 * declares the few fields it reads itself instead of importing the SDK's
 * `TraceRecord`, so it runs where the optional `@open-ocpp-trace/*` packages
 * are not installed, and it accepts any object that has these fields.
 */

/** The fields of a trace v1.1 record the checker reads. Others are ignored. */
export interface InvariantRecord {
  readonly timestamp?: string;
  readonly ocppVersion?: string;
  readonly chargePointId?: string;
  readonly connectorId?: number;
  readonly direction: "cp-to-csms" | "csms-to-cp" | string;
  readonly messageType: "CALL" | "CALLRESULT" | "CALLERROR" | string;
  readonly messageId?: string;
  readonly action?: string;
  readonly payload?: unknown;
}

/** Every invariant the checker knows, with the id a violation carries. */
export const INVARIANT_IDS = [
  "energy.monotonic",
  "energy.integral",
  "soc.consistent",
  "limit.power",
  "electrical.phases",
  "meter.timestamps",
  "transaction.order",
  "status.transition",
] as const;
export type InvariantId = (typeof INVARIANT_IDS)[number];

/** A record a violation points at: its position in the input and the record. */
export interface RecordRef {
  /** 0-based position of the record in the checked input. */
  readonly index: number;
  readonly record: InvariantRecord;
}

export interface Violation {
  readonly invariant: InvariantId;
  /** One sentence with the numbers involved. */
  readonly message: string;
  /** The specification clause or the stated rule behind the invariant. */
  readonly rule: string;
  readonly chargePointId?: string;
  readonly connectorId?: number;
  readonly transactionId?: string;
  /** The numbers behind the message (expected, actual, tolerance, ...). */
  readonly values?: Readonly<Record<string, number | string>>;
  readonly records: readonly RecordRef[];
}

export interface InvariantSummary {
  /** How many times the invariant was evaluated (pairs, samples, transitions). */
  checked: number;
  violations: number;
  /** Evaluations skipped for missing input (no timestamp, unknown limit, ...). */
  notEvaluated: number;
}

export interface CheckResult {
  readonly ok: boolean;
  readonly records: number;
  readonly violations: readonly Violation[];
  readonly summary: Readonly<Record<InvariantId, InvariantSummary>>;
}

/** What the trace cannot tell and the tolerances. Every field is optional. */
export interface CheckOptions {
  /** Used when a record has no `ocppVersion`; else inferred from the frames. */
  readonly ocppVersion?: string;
  /** Invariants to run; all when absent. */
  readonly only?: readonly InvariantId[];
  /** Usable battery capacity of the vehicle, for SoC vs energy. */
  readonly batteryCapacityWh?: number;
  /**
   * Lowest share of the metered energy that may reach the battery (losses
   * between the meter and the cells). Default 0.8.
   */
  readonly chargeEfficiencyMin?: number;
  /** Connector / EVSE ceiling in W (the charger's rating). */
  readonly maxPowerW?: number;
  /** Connector / EVSE ceiling in A per phase. */
  readonly maxCurrentA?: number;
  /** Nominal phase voltage used to turn A into W when no Voltage is sampled. Default 230. */
  readonly nominalVoltageV?: number;
  /** Relative tolerance of energy vs integrated power. Default 0.05 (5 %). */
  readonly energyTolerance?: number;
  /** Relative tolerance of power / current against a limit. Default 0.01. */
  readonly limitTolerance?: number;
  /** Relative tolerance of P vs V x I. Default 0.02. */
  readonly electricalTolerance?: number;
  /** Lowest power factor accepted for P vs V x I. Default 0.9. */
  readonly powerFactorMin?: number;
  /**
   * Seconds a station may take to apply a lower limit: a sample within this
   * time after the change is checked against the limit before it. Default 1.
   */
  readonly limitGraceS?: number;
  /**
   * Periodic sample interval in seconds when the trace does not set one
   * (1.6 MeterValueSampleInterval, 2.0.1 SampledDataCtrlr.TxUpdatedInterval).
   */
  readonly sampleIntervalS?: number;
  /** Allowed deviation of a periodic gap from the interval, seconds. Default max(1, 10 % of it). */
  readonly sampleIntervalToleranceS?: number;
}
