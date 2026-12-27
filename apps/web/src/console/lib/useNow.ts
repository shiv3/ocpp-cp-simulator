import { useEffect, useState } from "react";

import { useDataContext } from "@/data/providers/DataProvider";
import { stationClockOf } from "@/data/stationClock";

/**
 * The stations' time in epoch ms, refreshed every `intervalMs` while `active`:
 * what a time a station wrote (a transaction's start, a Heartbeat, a scenario
 * step) is compared with. It is the browser's clock unless the daemon runs on
 * a simulated one, where the wall clock says nothing about a station's time.
 */
export function useNow(intervalMs = 5_000, active = true): number {
  const { chargePointService } = useDataContext();
  const clock = stationClockOf(chargePointService);
  const [now, setNow] = useState(() => clock.now());
  useEffect(() => {
    if (!active) return undefined;
    const tick = () => setNow(clock.now());
    tick();
    const unwatch = clock.watch(tick);
    const timer = setInterval(tick, intervalMs);
    return () => {
      unwatch();
      clearInterval(timer);
    };
  }, [clock, intervalMs, active]);
  return now;
}
