import type { ChargePoint } from "../cp/domain/charge-point/ChargePoint";
import { DefaultBootNotification } from "../cp/domain/types/OcppTypes";
import { createChargePoint } from "../cp/infrastructure/charge-point/createChargePoint";

export interface NewChargePointOptions {
  /** OCPP version string handed to `createChargePoint`. Default `"OCPP-1.6J"`. */
  version?: string;
  /** Central-system URL. Default: an unused local port, so no real transport
   *  connection is ever attempted. */
  url?: string;
}

/**
 * One-connector test charge point with an `error` listener attached (an
 * unhandled `error` event would otherwise throw out of the emitter).
 */
export function newChargePoint(
  id: string,
  opts: NewChargePointOptions = {},
): ChargePoint {
  const cp = createChargePoint(
    id,
    DefaultBootNotification,
    1,
    opts.url ?? "ws://127.0.0.1:9/",
    null,
    null,
    null,
    {},
    [],
    opts.version ?? "OCPP-1.6J",
    {},
  );
  cp.events.on("error", () => undefined);
  return cp;
}
