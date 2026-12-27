import { useCallback, useEffect, useState } from "react";

import type { WireSimulatorConfig } from "@ocpp-cp-simulator/contracts/index";
import { DefaultBootNotification } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import { getConfigBasicAuthPassword } from "@ocpp-cp-simulator/client/configPort";
import { useDataContext } from "../providers/DataProvider";
import {
  LocalChargePointService,
  type LocalChargePointDefinition,
} from "../local/LocalChargePointService";
import type { ChargePointSnapshot } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";
import type { RemoteRegistrySubscriptionEvent } from "@ocpp-cp-simulator/client/remote/RemoteChargePointService";

/** How often a list that keeps changing is rendered anew. */
const APPLY_EVERY_MS = 200;

interface UseChargePointsOptions {
  isLoading?: boolean;
}

interface UseChargePointsResult {
  chargePoints: ChargePointSnapshot[];
  refresh: () => Promise<void>;
}

interface RegistrySubscribableService {
  subscribeRegistry(
    handler: (event: RemoteRegistrySubscriptionEvent) => void,
  ): () => void;
}

export function canSubscribeRegistry(
  service: unknown,
): service is RegistrySubscribableService {
  return (
    typeof service === "object" &&
    service !== null &&
    "subscribeRegistry" in service &&
    typeof (service as { subscribeRegistry?: unknown }).subscribeRegistry ===
      "function"
  );
}

export function applyRegistryEvent(
  current: ChargePointSnapshot[],
  event: RemoteRegistrySubscriptionEvent,
): ChargePointSnapshot[] {
  if (event.type === "snapshot") return event.cps;
  if (event.change === "reset") return [];
  if (!event.cp) return current;

  if (event.change === "removed") {
    return current.filter((cp) => cp.id !== event.cp?.id);
  }

  const index = current.findIndex((cp) => cp.id === event.cp?.id);
  if (index === -1) return [...current, event.cp];
  const next = [...current];
  next[index] = event.cp;
  return next;
}

/**
 * Returns the active list of ChargePointSnapshot in the current mode.
 * - Local: syncs LocalChargePointService against config and lists snapshots.
 * - Remote: subscribes to registry snapshots/events from the server.
 */
export function useChargePoints(
  config: WireSimulatorConfig | null,
  { isLoading = false }: UseChargePointsOptions = {},
): UseChargePointsResult {
  const { chargePointService, mode } = useDataContext();
  const [chargePoints, setChargePoints] = useState<ChargePointSnapshot[]>([]);

  // Manual refresh exposed to callers. Has no per-effect cancellation —
  // intended for explicit user-driven refetches (e.g. after Add CP).
  const refresh = useCallback(async () => {
    try {
      const list = await chargePointService.listChargePoints();
      setChargePoints(list);
    } catch (err) {
      console.error("Failed to list charge points", err);
      setChargePoints([]);
    }
  }, [chargePointService]);

  useEffect(() => {
    // Per-effect cancellation: each run owns its own flag so a request in
    // flight when the service / mode / config changes can't overwrite the
    // new effect's state.
    let cancelled = false;
    if (isLoading) return;

    const setIfActive = (list: ChargePointSnapshot[]) => {
      if (!cancelled) setChargePoints(list);
    };

    if (mode === "local") {
      const isLocalService =
        chargePointService instanceof LocalChargePointService;

      if (
        !isLocalService ||
        !config ||
        !config.Experimental ||
        config.Experimental.ChargePointIDs.length === 0
      ) {
        if (isLocalService) {
          // An explicitly empty saved list removes the charge points; a
          // missing config is only "not loaded yet" and must keep history.
          void chargePointService.syncLocalChargePoints([], {
            forget: Boolean(config?.Experimental),
          });
        }
        setIfActive([]);
        return () => {
          cancelled = true;
        };
      }

      const definitions: LocalChargePointDefinition[] =
        config.Experimental.ChargePointIDs.map((cp) => ({
          id: cp.ChargePointID,
          connectorNumber: cp.ConnectorNumber,
          bootNotification: config.BootNotification ?? DefaultBootNotification,
          wsUrl: config.wsURL,
          basicAuth: config.basicAuthSettings?.enabled
            ? {
                username: config.basicAuthSettings.username,
                password: getConfigBasicAuthPassword(config),
              }
            : null,
          autoMeterValueSetting: config.autoMeterValueSetting ?? null,
          ocppVersion: config.ocppVersion,
          txUpdatedMeterValues: config.txUpdatedMeterValues,
        }));

      chargePointService
        .syncLocalChargePoints(definitions, { forget: true })
        .then(async () => {
          // Replay the operator's previously-clicked Connect actions so a
          // page reload comes back already connected. No-op for CPs that
          // never had Connect pressed.
          if (
            chargePointService instanceof LocalChargePointService &&
            !cancelled
          ) {
            await chargePointService.restoreConnections();
          }
          // Preserve the config-defined order. listChargePoints() returns
          // Map insertion order, which can desync from chargePointConfigs
          // when an id is renamed.
          const snapshots = await Promise.all(
            definitions.map((d) =>
              chargePointService.getChargePoint(d.id).catch(() => null),
            ),
          );
          setIfActive(
            snapshots.filter((s): s is ChargePointSnapshot => s !== null),
          );
        })
        .catch((err) => {
          if (cancelled) return;
          console.error("Failed to sync local charge points", err);
          setIfActive([]);
        });
      return () => {
        cancelled = true;
      };
    }

    if (!canSubscribeRegistry(chargePointService)) {
      void refresh();
      return () => {
        cancelled = true;
      };
    }

    // The first event shows at once, those that follow closely together: with
    // thousands of charge points a render per event would never end.
    let waiting: RemoteRegistrySubscriptionEvent[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null;
    const apply = () => {
      timer = null;
      if (waiting.length === 0) return;
      const events = waiting;
      waiting = [];
      setChargePoints((current) => events.reduce(applyRegistryEvent, current));
      timer = setTimeout(apply, APPLY_EVERY_MS);
    };
    const unsubscribe = chargePointService.subscribeRegistry((event) => {
      waiting.push(event);
      if (timer === null) apply();
    });
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
      unsubscribe();
    };
  }, [chargePointService, mode, config, isLoading, refresh]);

  return { chargePoints, refresh };
}
