import { useEffect, useState } from "react";

import type { StationSummary } from "@ocpp-cp-simulator/contracts/index";
import type { StationSummaryHandler } from "@ocpp-cp-simulator/client/remote/StationSummarySubscription";
import { useDataContext } from "../providers/DataProvider";

interface SummarySource {
  subscribeSummaries(handler: StationSummaryHandler): () => void;
}

function hasSummaries(service: object): service is SummarySource {
  return (
    "subscribeSummaries" in service &&
    typeof service.subscribeSummaries === "function"
  );
}

/**
 * What a list shows of every station, by id, in one subscription however many
 * stations there are. `null` when there is no such thing: in Local mode, and
 * with a daemon that is older than it. The caller then follows each station.
 */
export function useStationSummaries(): ReadonlyMap<
  string,
  StationSummary
> | null {
  const { chargePointService, mode } = useDataContext();
  const source =
    mode === "remote" && hasSummaries(chargePointService)
      ? chargePointService
      : null;
  const [refusedBy, setRefusedBy] = useState<SummarySource | null>(null);
  const [summaries, setSummaries] = useState<
    ReadonlyMap<string, StationSummary>
  >(() => new Map());

  useEffect(() => {
    if (!source) return;
    const unsubscribe = source.subscribeSummaries({
      changed: (stations) =>
        setSummaries((current) => {
          const next = new Map(current);
          for (const station of stations) next.set(station.cpId, station);
          return next;
        }),
      unsupported: () => setRefusedBy(source),
    });
    return () => {
      unsubscribe();
      setSummaries(new Map());
    };
  }, [source]);

  return source === null || refusedBy === source ? null : summaries;
}
