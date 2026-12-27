import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type { ChargePointEvent } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";
import { useChargePoints } from "../../data/hooks/useChargePoints";
import { useConfig } from "../../data/hooks/useConfig";
import { useDataContext } from "../../data/providers/DataProvider";
import {
  GlobalLogsContext,
  type GlobalLogEntry,
  type UseGlobalLogsResult,
} from "./globalLogsContext";

/**
 * Returns an array with the same *contents* as `ids` (deduped, sorted) but a
 * stable reference across renders where the content hasn't changed.
 * `useChargePoints` hands back a brand-new array on every registry/local
 * sync even when the set of ids didn't change, and the subscribe effect
 * below must not tear down/re-establish every per-CP subscription on each
 * of those no-op renders.
 */
function useStableSortedIds(ids: string[]): string[] {
  const sorted = useMemo(() => Array.from(new Set(ids)).sort(), [ids]);
  const ref = useRef<string[]>([]);
  const unchanged =
    ref.current.length === sorted.length &&
    ref.current.every((id, i) => id === sorted[i]);
  if (!unchanged) {
    ref.current = sorted;
  }
  return ref.current;
}

const DEFAULT_MAX = 2000;
/** Above this many charge points of a daemon only the ones a view asks for are
 *  followed: a log is a stream of every message, and the buffer would hold a
 *  few seconds of all of them. */
const FOLLOW_ALL_UP_TO = 100;

export interface GlobalLogsProviderProps {
  children: React.ReactNode;
  /** Ring buffer capacity — oldest entries are dropped once exceeded.
   *  Defaults to 2000. */
  max?: number;
}

/**
 * Owns the single, app-wide log ring buffer (Task 9) and every per-CP
 * subscription that feeds it. Mounted once in `AppShell`, above `<Outlet/>`,
 * so it stays alive across every console route change — `DashboardPage` and
 * `LogsPage` (and anything else) read the *same* accumulated entries via
 * `useGlobalLogs()` instead of each starting a fresh, component-local
 * buffer that resets on navigation.
 *
 * There is no cross-CP log stream on `ChargePointService` — each CP's
 * Logger is independent and only reachable via
 * `chargePointService.subscribe(cpId, handler)` — so this walks the ids
 * `useChargePoints` returns and subscribes to each individually, tagging
 * every entry with the cpId it came from.
 *
 * `paused` is read through a ref inside the per-CP event handlers rather
 * than being an effect dependency: toggling Pause/Resume must not tear down
 * and re-establish every subscription (which would risk missing an event
 * delivered mid-toggle) — it only flips whether an incoming event is kept.
 */
export const GlobalLogsProvider: React.FC<GlobalLogsProviderProps> = ({
  children,
  max = DEFAULT_MAX,
}) => {
  const { chargePointService, mode } = useDataContext();
  const { config, isLoading } = useConfig();
  const { chargePoints } = useChargePoints(config, { isLoading });

  const [entries, setEntries] = useState<GlobalLogEntry[]>([]);
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(paused);
  const seqRef = useRef(0);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  const rawIds = useMemo(() => chargePoints.map((cp) => cp.id), [chargePoints]);
  const [asked, setAsked] = useState<ReadonlyArray<readonly string[]>>([]);
  const follow = useCallback((ids: readonly string[]) => {
    const request = [...ids];
    setAsked((prev) => [...prev, request]);
    return () => setAsked((prev) => prev.filter((r) => r !== request));
  }, []);
  const followsOnRequest =
    mode === "remote" && rawIds.length > FOLLOW_ALL_UP_TO;
  const followed = useMemo(() => {
    if (!followsOnRequest) return rawIds;
    const wanted = new Set(asked.flat());
    return rawIds.filter((id) => wanted.has(id));
  }, [followsOnRequest, rawIds, asked]);
  const cpIds = useStableSortedIds(followed);

  useEffect(() => {
    const unsubscribes = cpIds.map((cpId) =>
      chargePointService.subscribe(cpId, (event: ChargePointEvent) => {
        if (event.type !== "log") return;
        if (pausedRef.current) return;
        const seq = seqRef.current++;
        setEntries((prev) => {
          const next = [{ cpId, entry: event.entry, seq }, ...prev];
          return next.length > max ? next.slice(0, max) : next;
        });
      }),
    );
    return () => {
      unsubscribes.forEach((unsubscribe) => unsubscribe());
    };
  }, [cpIds, chargePointService, max]);

  const clear = useCallback((cpIds?: readonly string[]) => {
    setEntries((prev) =>
      cpIds && cpIds.length > 0
        ? prev.filter((e) => !cpIds.includes(e.cpId))
        : [],
    );
  }, []);

  const value = useMemo<UseGlobalLogsResult>(
    () => ({
      entries,
      paused,
      setPaused,
      clear,
      followsOnRequest,
      follow,
    }),
    [entries, paused, setPaused, clear, followsOnRequest, follow],
  );

  return (
    <GlobalLogsContext.Provider value={value}>
      {children}
    </GlobalLogsContext.Provider>
  );
};
