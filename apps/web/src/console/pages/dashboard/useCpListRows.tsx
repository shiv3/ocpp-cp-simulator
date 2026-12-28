import React, { useCallback, useMemo, useState } from "react";

import type { ChargePointSnapshot } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";
import type { CpListRow } from "./cpListFilters";
import { useStationSummaries } from "../../../data/hooks/useStationSummaries";
import CpRowReporter from "./CpRowReporter";
import { summaryRow } from "./summaryRow";

interface ReportedRow {
  /** Stable JSON of the row, to tell a real change from a new identity. */
  key: string;
  row: CpListRow;
}

/**
 * The live row of every charge point, collected in one place so the page can
 * filter and count across all of them.
 *
 * With a daemon the rows come from its station summaries, one subscription for
 * all. In Local mode and with a daemon that is older than those, each charge
 * point is followed on its own:
 *
 * A charge point's live data comes from hooks (`useChargePointView`,
 * `useActiveScenarioRuns`), and hooks cannot run in a loop. So the page
 * renders one `CpRowReporter` per charge point (`reporters`, to be placed
 * anywhere in the tree; they render nothing) and each reports its row upward
 * from an effect into one state map keyed by id. A report whose content did
 * not change is dropped (the hooks hand out new objects on every event, the
 * content rarely changes), which is what keeps this from re-rendering the
 * page in a loop.
 *
 * `rows` follows the order of `chargePoints` and omits a charge point whose
 * reporter has not run yet; `complete` is true once every one has reported
 * (the page waits for it before saying "no match").
 */
export function useCpListRows(
  chargePoints: ChargePointSnapshot[],
  ocppVersionFallback?: string,
): { rows: CpListRow[]; reporters: React.ReactNode; complete: boolean } {
  const summaries = useStationSummaries();
  const [reported, setReported] = useState<Record<string, ReportedRow>>({});

  const report = useCallback((row: CpListRow) => {
    // The live connectors are in `row.connectors`; leave the copy in `cp` out
    // of the key so a change is not compared twice.
    const key = JSON.stringify({ ...row, cp: { ...row.cp, connectors: [] } });
    setReported((prev) =>
      prev[row.cp.id]?.key === key
        ? prev
        : { ...prev, [row.cp.id]: { key, row } },
    );
  }, []);

  const forget = useCallback((id: string) => {
    setReported((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const summaryRows = useMemo(
    () =>
      chargePoints.flatMap((cp) => {
        const summary = summaries?.get(cp.id);
        return summary ? [summaryRow(cp, summary)] : [];
      }),
    [chargePoints, summaries],
  );

  const reportedRows = useMemo(
    () =>
      chargePoints.flatMap((cp) =>
        reported[cp.id] ? [reported[cp.id].row] : [],
      ),
    [chargePoints, reported],
  );

  if (summaries) {
    return {
      rows: summaryRows,
      reporters: null,
      complete: summaryRows.length === chargePoints.length,
    };
  }

  const reporters = chargePoints.map((cp) => (
    <CpRowReporter
      key={cp.id}
      cp={cp}
      ocppVersionFallback={ocppVersionFallback}
      report={report}
      forget={forget}
    />
  ));

  return {
    rows: reportedRows,
    reporters,
    complete: reportedRows.length === chargePoints.length,
  };
}
