import { useTranslation } from "react-i18next";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Plus, SearchX } from "lucide-react";
import { ChargingStation } from "@evicons/react";

import { Button } from "@/components/ui/button";
import { OCPPStatus } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import ChargePointConfigModal, {
  defaultChargePointConfig,
} from "../../components/ChargePointConfigModal";
import { useChargePoints } from "../../data/hooks/useChargePoints";
import { useConfig } from "../../data/hooks/useConfig";
import { useServerInfo } from "../../data/hooks/useServerInfo";
import { useProbeConnection } from "../../data/hooks/useProbeConnection";
import { useDataContext } from "../../data/providers/DataProvider";
import EmptyState from "../components/EmptyState";
import Pager from "../components/Pager";
import PageHeader from "../components/PageHeader";
import SidePanel from "../components/SidePanel";
import { useNow } from "../lib/useNow";
import { usePanelParams } from "../lib/usePanelParams";
import { useRunPanelParams } from "../lib/useRunPanelParams";
import BulkActionsMenu from "./dashboard/BulkActionsMenu";
import ConnectorTable from "./dashboard/ConnectorTable";
import CpDetailContent from "./cp/CpDetailContent";
import ScenarioRunContent from "./scenarios/run/ScenarioRunContent";
import CpHierarchyRow from "./dashboard/CpHierarchyRow";
import CpListFilterBar from "./dashboard/CpListFilterBar";
import CpTable from "./dashboard/CpTable";
import { filterChargePoints } from "./dashboard/cpListFilters";
import ViewSwitch from "./dashboard/ViewSwitch";
import { useCpConfigActions } from "./dashboard/useCpConfigActions";
import { useCpListParams } from "./dashboard/useCpListParams";
import { useCpListRows } from "./dashboard/useCpListRows";

/** The scenario view's Graph / Steps parameter; `view` is the list's own. */
const PANEL_VIEW_PARAM = "pview";

/** Charge points shown at a time; the filters and counters see all. */
const ROWS_PER_PAGE = 100;

const DashboardPage: React.FC = () => {
  const { t } = useTranslation();
  const { mode } = useDataContext();
  const serverInfo = useServerInfo();
  const { config, isLoading } = useConfig();
  const { chargePoints } = useChargePoints(config, { isLoading });
  const { addCp } = useCpConfigActions();
  const probeConnection = useProbeConnection();
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [bulkReport, setBulkReport] = useState<string | null>(null);
  // Ticks, so the relative Heartbeat times stay current between heartbeats.
  const now = useNow();

  const list = useCpListParams();
  const { view, filters, setPage, setView, setFilters } = list;
  // Local-mode snapshots don't carry `config` (the browser owns config, not
  // the service) — fall back to the shared local config's ocppVersion so the
  // version still shows in local mode.
  const { rows, reporters, complete } = useCpListRows(
    chargePoints,
    mode === "local" ? config?.ocppVersion : undefined,
  );
  const shownRows = useMemo(
    () => filterChargePoints(rows, filters),
    [rows, filters],
  );
  const pages = Math.max(1, Math.ceil(shownRows.length / ROWS_PER_PAGE));
  const page = Math.min(list.page, pages);
  const pageRows = useMemo(
    () => shownRows.slice((page - 1) * ROWS_PER_PAGE, page * ROWS_PER_PAGE),
    [shownRows, page],
  );
  const shownConnectorCount = shownRows.reduce(
    (sum, row) => sum + row.connectors.length,
    0,
  );
  // Collapsed connector grids of the Hierarchy view; a view detail, not URL.
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const toggleCollapsed = (id: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const panel = usePanelParams();
  const { cpId: panelCpId, open: openPanel, close: closePanel } = panel;
  // A connector's scenario opened from the panel's scenario card replaces the
  // panel's body (no second panel): `?cp=X&connector=N&run=<id>[&edit=1]`.
  // Back to the charge point drops `run` / `edit` and keeps `cp`/`connector`.
  const runPanel = useRunPanelParams(PANEL_VIEW_PARAM);
  const showRun =
    panelCpId !== null &&
    panel.connectorId !== null &&
    runPanel.scenarioId !== null;
  const listRef = useRef<HTMLDivElement>(null);
  // `?cp=` on arrival (a reload, or Back from the full page): bring that
  // charge point into view once, when the list has it. Later clicks are on
  // visible rows.
  const initialCpId = useRef(panelCpId);
  const scrolledToInitial = useRef(false);
  useEffect(() => {
    if (!initialCpId.current || scrolledToInitial.current) return;
    const at = shownRows.findIndex((row) => row.cp.id === initialCpId.current);
    const itsPage = Math.floor(at / ROWS_PER_PAGE) + 1;
    if (complete && at >= 0 && itsPage !== page) {
      setPage(itsPage);
      return;
    }
    const target = Array.from(
      listRef.current?.querySelectorAll<HTMLElement>("[data-cp-id]") ?? [],
    ).find((el) => el.dataset.cpId === initialCpId.current);
    if (!target) return;
    scrolledToInitial.current = true;
    // jsdom has no scrollIntoView.
    target.scrollIntoView?.({ block: "nearest" });
  }, [shownRows, complete, page, setPage]);

  // A click on the page itself (not a row, not a control) closes the panel.
  // Portalled content (the Add dialog) bubbles through React but is not in
  // the DOM subtree, so it is excluded by the `contains` check.
  const handleBackgroundClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (panelCpId === null) return;
    const target = event.target as Element;
    if (!event.currentTarget.contains(target)) return;
    if (
      target.closest(
        "[data-cp-id], [role='listbox'], button, a, input, select, label",
      )
    )
      return;
    closePanel();
  };

  const connectedCount = chargePoints.filter(
    (cp) => cp.status !== OCPPStatus.Unavailable,
  ).length;

  const addButton = (
    <Button type="button" onClick={() => setIsAddOpen(true)}>
      <Plus />
      {t("dashboard.page.addChargePoint")}
    </Button>
  );

  return (
    <>
      <div className="min-h-full p-6" onClick={handleBackgroundClick}>
        <PageHeader
          title={t("dashboard.page.title")}
          count={t("dashboard.page.count", {
            total: chargePoints.length,
            connected: connectedCount,
          })}
          actions={
            <>
              <ViewSwitch view={view} onChange={setView} />
              {/* Bulk actions only make sense with several charge points. */}
              {chargePoints.length >= 2 && (
                <BulkActionsMenu
                  cpIds={chargePoints.map((cp) => cp.id)}
                  onReport={setBulkReport}
                />
              )}
              {addButton}
            </>
          }
        />

        {bulkReport && (
          <p
            role="status"
            data-testid="bulk-result"
            className="-mt-2 mb-4 text-xs text-cx-fg2"
          >
            {bulkReport}
          </p>
        )}

        {chargePoints.length === 0 ? (
          <EmptyState
            icon={ChargingStation}
            title={t("dashboard.page.empty.title")}
            hint={t("dashboard.page.empty.hint")}
            action={addButton}
          />
        ) : (
          <>
            <CpListFilterBar
              filters={filters}
              onChange={setFilters}
              rows={rows}
              shown={{
                cps: shownRows.length,
                connectors: shownConnectorCount,
              }}
            />
            {/* Waits for every charge point to report before it says "no
                match": a list that is still loading is not an empty result. */}
            {complete && shownRows.length === 0 ? (
              <EmptyState
                icon={SearchX}
                title={t("dashboard.page.noMatch.title")}
                hint={t("dashboard.page.noMatch.hint")}
              />
            ) : (
              <div
                ref={listRef}
                className="overflow-hidden rounded-[10px] border border-cx-border bg-cx-card shadow-[0_1px_2px_rgba(20,20,30,0.05)] dark:shadow-none"
              >
                {view === "hierarchy" &&
                  pageRows.map((row) => (
                    <CpHierarchyRow
                      key={row.cp.id}
                      row={row}
                      now={now}
                      collapsed={collapsed.has(row.cp.id)}
                      onToggleCollapse={() => toggleCollapsed(row.cp.id)}
                    />
                  ))}
                {view === "cp" && <CpTable rows={pageRows} now={now} />}
                {view === "connectors" && <ConnectorTable rows={pageRows} />}
              </div>
            )}
            <Pager
              page={page}
              pages={pages}
              onChange={(next) => {
                setPage(next);
                // The buttons are under the list: the next page is read from
                // its top.
                listRef.current?.scrollIntoView?.({ block: "start" });
              }}
            />
          </>
        )}
        {/* Report each charge point's live row up to this page; render nothing. */}
        {reporters}

        <ChargePointConfigModal
          isOpen={isAddOpen}
          onClose={() => setIsAddOpen(false)}
          onSave={(cpConfig) => void addCp(cpConfig)}
          mode={mode}
          initialConfig={defaultChargePointConfig}
          isNewChargePoint
          soapPublicBase={serverInfo?.soap ?? null}
          onProbe={probeConnection}
        />
      </div>

      <SidePanel
        open={panelCpId !== null}
        // Esc in a scenario view goes back to the charge point (in its editor:
        // the editor's Cancel); another Esc closes the panel.
        onClose={showRun ? runPanel.handleEscape : closePanel}
        label={
          showRun
            ? t("dashboard.detail.scenarioRunLabel")
            : t("dashboard.page.panelLabel")
        }
        // The charge point content owns scrolling: its bottom panel stays
        // docked. The scenario view scrolls as a whole.
        padded={showRun}
        wide={showRun}
      >
        {showRun && panelCpId !== null && panel.connectorId !== null && (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mb-3"
              onClick={runPanel.close}
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {t("scenarioRun.run.backToCp", { cpId: panelCpId })}
            </Button>
            <ScenarioRunContent
              key={`${panelCpId}\n${panel.connectorId}\n${runPanel.scenarioId}`}
              cpId={panelCpId}
              connectorId={panel.connectorId}
              scenarioId={runPanel.scenarioId ?? ""}
              variant="panel"
              onClose={closePanel}
              editing={runPanel.editing}
              onEditingChange={runPanel.setEditing}
              cancelEditRef={runPanel.cancelEditRef}
              viewParam={PANEL_VIEW_PARAM}
            />
          </>
        )}
        {!showRun && panelCpId !== null && (
          // Keyed so a swap starts from a clean state (tab, dialogs, snapshot),
          // and remounted when the list first names the charge point: on a
          // reload in Local mode the panel mounts before the charge point is
          // created, and the content's one-time snapshot read would find
          // nothing.
          <CpDetailContent
            key={`${panelCpId}\n${chargePoints.some((cp) => cp.id === panelCpId) ? "listed" : "pending"}`}
            cpId={panelCpId}
            variant="panel"
            selectedConnectorId={panel.connectorId}
            onSelectConnector={(id) => openPanel(panelCpId, id)}
            onOpenScenario={runPanel.open}
          />
        )}
      </SidePanel>
    </>
  );
};

export default DashboardPage;
