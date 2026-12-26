import { RpcFailure } from "@ocpp-cp-simulator/contracts/index";
import type { ClockInfo, Params } from "@ocpp-cp-simulator/contracts/index";
import { processClockInfo, retargetProcessClock } from "../../timeScale";

// `clock.get` / `clock.set`: the shared simulated clock of a daemon run with
// --time-scale and/or --time-origin (docs/concepts/simulated-time.md).

export function getClock(): ClockInfo {
  return processClockInfo();
}

export function setClock(params: Params<"clock.set">): ClockInfo {
  const now =
    params.now === undefined
      ? undefined
      : typeof params.now === "number"
        ? params.now
        : Date.parse(params.now);
  try {
    retargetProcessClock({
      ...(params.scale === undefined ? {} : { scale: params.scale }),
      ...(now === undefined ? {} : { now }),
    });
  } catch (err) {
    if (err instanceof RangeError) {
      throw new RpcFailure("invalid_params", err.message);
    }
    throw err;
  }
  return processClockInfo();
}
