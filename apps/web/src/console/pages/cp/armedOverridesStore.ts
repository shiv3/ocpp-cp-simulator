import { useCallback, useSyncExternalStore } from "react";

import type { ChargePointService } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";
import {
  armedFrom,
  overrideUsedBy,
  spendOne,
  withArmed,
  type ArmedOverride,
} from "./responseOverrides";
import type { ResponseOverrideRequest } from "@ocpp-cp-simulator/core/cp/domain/charge-point/responseOverrideRequest";

/**
 * What this console armed per charge point (NEED-02). The control plane has
 * no "list overrides" method, so the console keeps its own list: kept outside
 * React so it survives a tab switch, and fed by the charge point's events
 * while it is not empty. A log line of an override's answer spends one use; a
 * disconnect empties it (the engine drops every override when the connection
 * closes).
 */
interface Entry {
  list: ArmedOverride[];
  unsubscribe: (() => void) | null;
}

const EMPTY: readonly ArmedOverride[] = [];
const stores = new WeakMap<ChargePointService, Map<string, Entry>>();
const listeners = new Set<() => void>();

function entryFor(service: ChargePointService, cpId: string): Entry {
  let byCp = stores.get(service);
  if (!byCp) {
    byCp = new Map();
    stores.set(service, byCp);
  }
  let entry = byCp.get(cpId);
  if (!entry) {
    entry = { list: [], unsubscribe: null };
    byCp.set(cpId, entry);
  }
  return entry;
}

function update(
  service: ChargePointService,
  cpId: string,
  next: ArmedOverride[],
): void {
  const entry = entryFor(service, cpId);
  entry.list = next;
  if (next.length === 0 && entry.unsubscribe) {
    entry.unsubscribe();
    entry.unsubscribe = null;
  } else if (next.length > 0 && !entry.unsubscribe) {
    entry.unsubscribe = service.subscribe(cpId, (event) => {
      if (event.type === "disconnected") {
        update(service, cpId, []);
      } else if (event.type === "log") {
        const action = overrideUsedBy(event.entry.message);
        if (action !== null) {
          update(service, cpId, spendOne(entryFor(service, cpId).list, action));
        }
      }
    });
  }
  listeners.forEach((listener) => listener());
}

export const armedOverrides = {
  get(service: ChargePointService, cpId: string): readonly ArmedOverride[] {
    return stores.get(service)?.get(cpId)?.list ?? EMPTY;
  },
  armed(
    service: ChargePointService,
    cpId: string,
    request: ResponseOverrideRequest,
  ): void {
    update(
      service,
      cpId,
      withArmed(entryFor(service, cpId).list, armedFrom(request, Date.now())),
    );
  },
  removed(service: ChargePointService, cpId: string, action: string): void {
    update(
      service,
      cpId,
      entryFor(service, cpId).list.filter((entry) => entry.action !== action),
    );
  },
  cleared(service: ChargePointService, cpId: string): void {
    update(service, cpId, []);
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

/** The overrides this console armed on `cpId`, re-rendering on change. */
export function useArmedOverrides(
  service: ChargePointService,
  cpId: string,
): readonly ArmedOverride[] {
  const read = useCallback(
    () => armedOverrides.get(service, cpId),
    [service, cpId],
  );
  return useSyncExternalStore(armedOverrides.subscribe, read, read);
}
