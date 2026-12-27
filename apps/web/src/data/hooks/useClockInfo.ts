import { useEffect, useState } from "react";

import type { ClockInfo } from "@ocpp-cp-simulator/contracts/index";
import { useDataContext } from "../providers/DataProvider";

/** How often a moving clock is read again; a stepped clock changes only on an advance. */
const POLL_MS = 2000;

/**
 * The daemon's shared simulated clock (`clock.get`), or null on the platform
 * clock, in local mode and while loading. Read again every {@link POLL_MS}
 * only while the clock is not the platform's: the console shows what the
 * daemon says now and never needs the stations' clock to tick (the polling
 * timer is the browser's own).
 */
export function useClockInfo(): ClockInfo | null {
  const { chargePointService } = useDataContext();
  const [info, setInfo] = useState<ClockInfo | null>(null);

  useEffect(() => {
    const read = chargePointService.getClock?.bind(chargePointService);
    if (!read) return undefined;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = (): void => {
      read().then(
        (value) => {
          if (cancelled) return;
          if (!value || value.kind === "real") {
            setInfo(null);
            return;
          }
          setInfo(value);
          timer = setTimeout(tick, POLL_MS);
        },
        () => {
          if (!cancelled) timer = setTimeout(tick, POLL_MS * 5);
        },
      );
    };
    tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [chargePointService]);

  return info;
}
