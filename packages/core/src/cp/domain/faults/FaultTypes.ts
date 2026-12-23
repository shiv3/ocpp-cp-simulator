import type { ChargePointErrorCode } from "../types/OcppTypes";

/**
 * `fault`: the connector is Faulted (a running transaction is stopped, no
 * new one starts) until its last `fault` clears. `warning`: the error is
 * reported with the connector's own status, nothing is blocked.
 */
export type FaultSeverity = "warning" | "fault";

/** What to raise. `mrec` or `errorCode` names the fault (`mrec` wins). */
export interface FaultRaiseRequest {
  /** The connector the fault belongs to; 0 or absent: the station. */
  readonly connectorId?: number;
  /** An MREC number (see `mrec.ts`); sets errorCode, vendorErrorCode, techCode. */
  readonly mrec?: number;
  /** An OCPP 1.6 ChargePointErrorCode other than NoError. */
  readonly errorCode?: ChargePointErrorCode;
  /** 1.6 `vendorErrorCode` / 2.x `techCode` when not an MREC. */
  readonly vendorErrorCode?: string;
  readonly info?: string;
  /** Default `fault`. */
  readonly severity?: FaultSeverity;
  /** `fault` only: stop the running transaction (default true). */
  readonly interruptCharging?: boolean;
  /** A name for the fault; generated when absent. */
  readonly faultId?: string;
}

export interface ActiveFault {
  readonly faultId: string;
  /** 0: the station. */
  readonly connectorId: number;
  readonly severity: FaultSeverity;
  readonly errorCode: ChargePointErrorCode;
  readonly vendorErrorCode?: string;
  readonly mrec?: number;
  readonly info?: string;
  readonly interruptCharging: boolean;
  readonly raisedAt: string;
}

export interface FaultRaiseResult {
  readonly fault: ActiveFault;
  /** The same fault was already active: nothing was sent. */
  readonly alreadyActive: boolean;
  /** Whether a running transaction was stopped because of it. */
  readonly transactionStopped: boolean;
}

/** Which active faults to clear: one by id, or all matching the rest. */
export interface FaultClearRequest {
  readonly faultId?: string;
  readonly connectorId?: number;
  readonly mrec?: number;
  readonly all?: boolean;
}

export type FaultErrorCode =
  | "unknown_connector"
  | "unknown_mrec"
  | "no_fault_code"
  | "no_selector"
  | "fault_not_found"
  | "duplicate_fault_id"
  | "unsupported_transport";

export class FaultError extends Error {
  constructor(
    readonly code: FaultErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "FaultError";
  }
}

/**
 * What the 2.x wire gets for a fault event (NotifyEvent, N07): the
 * component the fault belongs to and the tech code. Built by the fault
 * controller, turned into eventData by the 2.x handler.
 */
export interface HardwiredEvent {
  readonly eventId: number;
  readonly timestamp: Date;
  /** 0: ChargingStation component; else the Connector component. */
  readonly connectorId: number;
  readonly cleared: boolean;
  readonly techCode?: string;
  readonly techInfo?: string;
}
