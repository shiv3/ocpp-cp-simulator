import { PowerStateError } from "../charge-point/ChargePointTypes";
import type { ChargePoint } from "../charge-point/ChargePoint";
import {
  FaultError,
  type ActiveFault,
  type FaultClearRequest,
  type FaultRaiseRequest,
  type FaultRaiseResult,
} from "./FaultTypes";

/** The answer of a fault command: a value, or a typed error code. */
export type FaultCommandResult<T> =
  ({ ok: true } & T) | { ok: false; error: string };

function run<T>(op: () => T): FaultCommandResult<T> {
  try {
    return { ok: true, ...op() };
  } catch (err) {
    if (err instanceof FaultError) return { ok: false, error: err.code };
    if (err instanceof PowerStateError) return { ok: false, error: err.code };
    throw err;
  }
}

/** `fault.raise` on one charge point (#1154). */
export function raiseFaultCommand(
  chargePoint: Pick<ChargePoint, "faults">,
  request: FaultRaiseRequest,
): FaultCommandResult<FaultRaiseResult> {
  return run(() => chargePoint.faults.raise(request));
}

/** `fault.clear` on one charge point. */
export function clearFaultCommand(
  chargePoint: Pick<ChargePoint, "faults">,
  request: FaultClearRequest,
): FaultCommandResult<{ cleared: ActiveFault[] }> {
  return run(() => ({ cleared: chargePoint.faults.clear(request) }));
}

/** `fault.list` on one charge point. */
export function listFaultsCommand(
  chargePoint: Pick<ChargePoint, "faults">,
): FaultCommandResult<{ faults: ActiveFault[] }> {
  return run(() => ({ faults: chargePoint.faults.list() }));
}
