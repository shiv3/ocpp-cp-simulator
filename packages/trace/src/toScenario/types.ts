/**
 * Types of the trace to scenario conversion (#1618,
 * docs/entities/trace-to-scenario.md): a recorded station session turned into
 * the visible steps of a scenario that drives the real station engine.
 */
import type { InvariantRecord } from "../invariants/types";

export interface ToScenarioOptions {
  /** The station to convert; optional when the trace holds one. */
  readonly cpId?: string;
  /** The connector (1.6) or EVSE (2.x) to convert; default: the first one with a transaction. */
  readonly connectorId?: number;
  /** Longest `delay` written, in seconds. */
  readonly maxGapSeconds?: number;
  /** Records the reader left out (no messageType); listed in the report. */
  readonly skippedRecords?: number;
}

/** One visible step, in recorded order, with the recorded time of its record. */
export type Step =
  | { readonly kind: "plugin"; readonly atMs?: number }
  | { readonly kind: "plugout"; readonly atMs?: number }
  | {
      readonly kind: "present";
      readonly atMs?: number;
      readonly tagId: string;
    }
  /** Puts the energy register at `wh` without a message. */
  | { readonly kind: "register"; readonly atMs?: number; readonly wh: number }
  | {
      readonly kind: "start";
      readonly atMs?: number;
      readonly tagId: string;
    }
  /** Puts the register at `wh` and sends one MeterValues. */
  | { readonly kind: "meter"; readonly atMs?: number; readonly wh: number }
  | { readonly kind: "stop"; readonly atMs?: number; readonly reason?: string };

export interface ConfigKey {
  readonly key: string;
  readonly value: string;
  readonly readonly: boolean;
}

export interface BootIdentity {
  readonly vendor?: string;
  readonly model?: string;
  readonly firmwareVersion?: string;
  readonly serialNumber?: string;
}

export interface Extraction {
  readonly chargePointId: string;
  readonly ocppVersion: string;
  readonly connectorId: number;
  readonly steps: readonly Step[];
  readonly identity: BootIdentity;
  /** Configuration keys the station reported (1.6 GetConfiguration). */
  readonly config: readonly ConfigKey[];
  /** What the scenario cannot say, one sentence each. */
  readonly notExpressed: readonly string[];
}

export type ExtractResult =
  | { readonly ok: true; readonly extraction: Extraction }
  | { readonly ok: false; readonly message: string };

export type { InvariantRecord };
