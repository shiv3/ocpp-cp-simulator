import { useSyncExternalStore } from "react";

import type { ClockInfo } from "@ocpp-cp-simulator/contracts/index";
import { useDataContext } from "../providers/DataProvider";
import { stationClockOf } from "../stationClock";

/**
 * The daemon's shared simulated clock (`clock.get`), or null on the platform
 * clock, in local mode and while loading. See {@link stationClockOf}: the
 * console shows what the daemon says and never needs the stations' clock to
 * tick (the polling timer is the browser's own).
 */
export function useClockInfo(): ClockInfo | null {
  const { chargePointService } = useDataContext();
  const clock = stationClockOf(chargePointService);
  return useSyncExternalStore(clock.watch, clock.current);
}
