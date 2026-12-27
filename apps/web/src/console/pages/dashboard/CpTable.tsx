import { useTranslation } from "react-i18next";
import React from "react";

import { cn } from "@/lib/utils";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import ActiveScenarioBadge from "../../components/ActiveScenarioBadge";
import LabelChips from "../../components/LabelChips";
import StatusPill from "../../components/StatusPill";
import { formatRelativeTime } from "../../lib/formatRelativeTime";
import { usePanelParams } from "../../lib/usePanelParams";
import type { CpListRow } from "./cpListFilters";
import {
  cpStatus,
  firstWaitingExpectation,
  hasActiveRun,
  inUseCount,
  lastHeartbeat,
} from "./cpRowFormat";

/** The Charge points view: one table row per charge point. */
const CpTable: React.FC<{
  rows: CpListRow[];
  /** The stations' time (`useNow`), for the last Heartbeat's age. */
  now: number;
}> = ({ rows, now }) => {
  const { t } = useTranslation();
  const { open, close, isOpen } = usePanelParams();

  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>{t("dashboard.col.chargePoint")}</TableHead>
          <TableHead>OCPP</TableHead>
          <TableHead>{t("dashboard.col.status")}</TableHead>
          <TableHead className="text-right">
            {t("dashboard.col.inUse")}
          </TableHead>
          <TableHead>{t("dashboard.col.scenario")}</TableHead>
          <TableHead>{t("dashboard.col.heartbeat")}</TableHead>
          <TableHead>{t("dashboard.col.labels")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => {
          const { cp } = row;
          const selected = isOpen(cp.id);
          const toggleOpen = () => (selected ? close() : open(cp.id));
          const { busy, total } = inUseCount(row);
          return (
            <TableRow
              key={cp.id}
              data-cp-id={cp.id}
              data-selected={selected ? "true" : undefined}
              onClick={(event) => {
                // A button inside the row handles its own click.
                if ((event.target as Element).closest("button, a")) return;
                toggleOpen();
              }}
              className={cn("cursor-pointer", selected && "bg-cx-sel")}
            >
              <TableCell>
                {/* A button, so the panel opens from the keyboard too. */}
                <button
                  type="button"
                  onClick={toggleOpen}
                  className="font-mono text-sm font-semibold text-cx-fg hover:underline"
                >
                  {cp.id}
                </button>
              </TableCell>
              <TableCell className="font-mono text-[11.5px] text-cx-faint">
                {row.ocppVersion ?? "—"}
              </TableCell>
              <TableCell>
                <StatusPill status={cpStatus(row)} />
              </TableCell>
              <TableCell className="text-right font-mono text-xs">
                {busy} / {total}
              </TableCell>
              <TableCell>
                {hasActiveRun(row) ? (
                  <ActiveScenarioBadge
                    isActive
                    waitingExpectation={firstWaitingExpectation(row)}
                  />
                ) : (
                  <span className="text-cx-faint">—</span>
                )}
              </TableCell>
              <TableCell className="text-xs text-cx-muted">
                {formatRelativeTime(lastHeartbeat(row), now)}
              </TableCell>
              <TableCell>
                <LabelChips labels={cp.config?.labels} />
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
};

export default CpTable;
