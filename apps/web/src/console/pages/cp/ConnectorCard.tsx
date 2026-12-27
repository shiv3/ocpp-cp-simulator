import { useTranslation } from "react-i18next";
import React, { useId, useState } from "react";
import { ChevronDown, ChevronUp, Settings } from "lucide-react";
import { ChargingPlug } from "@evicons/react";

import { Button } from "@/components/ui/button";
import { defaultAutoMeterValueConfig } from "@ocpp-cp-simulator/core/cp/domain/connector/MeterValueCurve";
import { useConnectorView } from "@/data/hooks/useConnectorView";
import { useGlobalTagIds } from "@/data/hooks/useGlobalTagIds";
import { useDataContext } from "@/data/providers/DataProvider";
import { cn } from "@/lib/utils";

import StatusPill from "../../components/StatusPill";
import Switch from "../../components/Switch";
import ChargingProfilesList from "./ChargingProfilesList";
import ConnectorConfigDialog, { type ConfigTab } from "./ConnectorConfigDialog";
import ConnectorControls from "./ConnectorControls";
import {
  describeError,
  plugIn,
  setSocWithSync,
  unplug,
} from "./connectorActions";
import { batteryTone, chargeTarget, evDisplayName } from "./connectorCardModel";
import EvBattery from "./EvBattery";
import Figure from "./Figure";
import PowerSparkline from "./PowerSparkline";
import { curvePointsToPower, describePowerCurve, formatKw } from "./powerCurve";
import SessionFlow from "./SessionFlow";
import { formatSessionDuration } from "@/lib/connectorFormat";
import { useNow } from "../../lib/useNow";
import { useConnectorPower } from "./useConnectorPower";

export interface ConnectorCardProps {
  cpId: string;
  connectorId: number;
  /** On the full page, where every connector shows: whether this card is the
   *  selected connector (`?connector=`), marked with an accent ring. */
  selected?: boolean;
  /** Clicking the header (not its controls) selects the connector. */
  onSelect?: () => void;
}

const BAR_CLASS = {
  charging: "bg-cx-accent",
  idle: "bg-cx-fg2",
  full: "bg-cx-emerald",
  faulted: "bg-cx-rose",
} as const;

/**
 * A connector as a charging session: the header (status, availability,
 * Config, Controls), the session stepper, the EV as a battery with the
 * session figures, the power line with the auto meter row, the simulator
 * controls (folded), and the charging profiles.
 */
const ConnectorCard: React.FC<ConnectorCardProps> = ({
  cpId,
  connectorId,
  selected,
  onSelect,
}) => {
  const { t } = useTranslation();
  const { chargePointService } = useDataContext();
  const { tagIds } = useGlobalTagIds();
  const view = useConnectorView(cpId, connectorId);
  const power = useConnectorPower(cpId, connectorId);
  const controlsId = useId();
  const [controlsOpen, setControlsOpen] = useState(false);
  const [configTab, setConfigTab] = useState<ConfigTab | null>(null);
  const [pending, setPending] = useState(false);
  const [stepError, setStepError] = useState<string | null>(null);
  const [autoError, setAutoError] = useState<string | null>(null);

  const hasTx = view.transactionId != null;
  // The session clock ticks only while a transaction runs.
  const ticked = useNow(1000, hasTx);
  // A reading can be newer than the last tick (a stepped clock jumps).
  const now = Math.max(ticked, power.samples.at(-1)?.t ?? 0);

  const ev = view.evSettings;
  const capacity = ev.batteryCapacityKwh;
  const maxKw = ev.maxChargingPowerKw;
  const powerKw = hasTx ? power.powerKw : 0;
  const addedKwh =
    hasTx && power.startWh != null
      ? Math.max(0, view.meterValue - power.startWh) / 1000
      : 0;
  const target = chargeTarget(ev, view.soc, hasTx ? addedKwh : null);
  const tone = batteryTone(view.status, target.reached);
  const startedAt =
    view.transactionStartTime?.getTime() ?? power.samples[0]?.t ?? null;
  const autoConfig = view.autoMeterValueConfig;
  const autoOn = autoConfig?.enabled ?? false;
  const autoPoints = curvePointsToPower(
    (autoConfig ?? defaultAutoMeterValueConfig).curvePoints,
  );

  const autoSummary = `${t("cp.connector.autoEvery", {
    seconds: (autoConfig ?? defaultAutoMeterValueConfig).intervalSeconds,
  })} · ${describePowerCurve(autoPoints, autoConfig?.stopAtTargetSoc ?? false)}`;

  const step = async (label: string, action: () => Promise<void>) => {
    setPending(true);
    setStepError(null);
    try {
      await action();
    } catch (err) {
      console.error(`${label} failed on ${cpId}/${connectorId}`, err);
      setStepError(
        t("cp.common.actionFailed", {
          action: label,
          message: describeError(err),
        }),
      );
    } finally {
      setPending(false);
    }
  };

  // Toggling with no live configuration starts from the one saved for the
  // connector, else the default, as the dialog does.
  const toggleAuto = async (enabled: boolean) => {
    setAutoError(null);
    try {
      const base =
        autoConfig ??
        (await chargePointService.getAutoMeterConfig(cpId, connectorId)) ??
        defaultAutoMeterValueConfig;
      await chargePointService.setAutoMeterValueConfig(cpId, connectorId, {
        ...base,
        enabled,
      });
    } catch (err) {
      console.error(
        `Failed to switch auto meter values on ${cpId}/${connectorId}`,
        err,
      );
      setAutoError(
        t("cp.connector.autoFailed", { message: describeError(err) }),
      );
    }
  };

  const onCardClick = (event: React.MouseEvent<HTMLElement>) => {
    if (!onSelect) return;
    // The card's own controls act; a click anywhere else in the frame
    // selects the card (the full page shows every connector at once).
    if (
      (event.target as Element).closest(
        "button, a, input, select, textarea, label, summary, [role='switch'], [role='separator']",
      )
    ) {
      return;
    }
    onSelect();
  };

  return (
    <section
      data-connector-id={connectorId}
      data-selected={selected === undefined ? undefined : String(selected)}
      aria-label={t("cp.connector.title", { id: connectorId })}
      onClick={onCardClick}
      className={cn(
        "@container rounded-[10px] border border-cx-border bg-cx-card px-[18px] py-4 shadow-[0_1px_2px_rgba(20,20,30,0.05)] dark:shadow-none",
        selected && "border-cx-accent ring-1 ring-cx-accent",
      )}
    >
      <div
        data-card-header
        title={
          onSelect && !selected ? t("cp.connector.selectTitle") : undefined
        }
        className={cn(
          "flex flex-wrap items-center gap-x-3 gap-y-2",
          onSelect && "cursor-pointer",
        )}
      >
        <ChargingPlug
          strokeWidth={2}
          className="h-4 w-4 shrink-0 text-cx-muted"
        />
        <b className="text-[15px] font-semibold text-cx-fg">
          {t("cp.connector.title", { id: connectorId })}
        </b>
        <StatusPill status={view.status} />
        <span
          className="text-[12.5px] text-cx-muted"
          title={t("cp.connector.availabilityTitle")}
          data-testid="availability"
        >
          {view.availability}
        </span>
        <span className="ml-auto flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setConfigTab("ev")}
          >
            <Settings className="h-3.5 w-3.5" />
            {t("cp.connector.config")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={controlsOpen}
            aria-controls={controlsId}
            onClick={() => setControlsOpen((open) => !open)}
            className={cn(controlsOpen && "bg-cx-sub text-cx-fg")}
          >
            {t("cp.connector.controls")}
            {controlsOpen ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </Button>
        </span>
      </div>

      <SessionFlow
        status={view.status}
        transactionId={view.transactionId}
        transactionTagId={view.transactionTagId}
        tagIds={tagIds}
        pending={pending}
        onPlugIn={() =>
          void step(t("cp.connector.plugIn"), () =>
            plugIn(chargePointService, cpId, connectorId),
          )
        }
        onStart={(tagId) =>
          void step(t("cp.connector.startCharging"), async () => {
            await chargePointService.startTransaction(cpId, connectorId, tagId);
          })
        }
        onStop={() =>
          void step(t("cp.connector.stopCharging"), () =>
            chargePointService.stopTransaction(cpId, connectorId),
          )
        }
        onUnplug={() =>
          void step(t("cp.connector.unplug"), () =>
            unplug(chargePointService, cpId, connectorId),
          )
        }
      />
      {stepError && (
        <p role="alert" className="mt-1.5 text-xs text-cx-rose">
          {stepError}
        </p>
      )}

      <div className="mt-3.5 grid grid-cols-1 items-start gap-y-4 @min-[340px]:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] @min-[340px]:gap-x-4 @min-[560px]:grid-cols-[minmax(240px,1.1fr)_minmax(220px,1fr)] @min-[560px]:gap-x-6">
        <EvBattery
          soc={view.soc}
          target={target}
          capacityKwh={capacity}
          powerKw={powerKw}
          evName={evDisplayName(ev)}
          tone={tone}
          onSocCommit={(soc) =>
            void step(t("cp.connector.setSoc"), () =>
              setSocWithSync(chargePointService, cpId, connectorId, soc, ev),
            )
          }
        />
        <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-3">
          <Figure
            label={t("cp.connector.energyAdded")}
            value={`${addedKwh.toFixed(2)} kWh`}
            note={t("cp.connector.ofCapacity", { capacity })}
            bar={{
              pct: capacity > 0 ? (addedKwh / capacity) * 100 : 0,
              className: BAR_CLASS[tone],
            }}
          />
          <Figure
            label={t("cp.connector.power")}
            value={`${powerKw.toFixed(1)} kW`}
            note={t("cp.connector.maxKw", { kw: formatKw(maxKw) })}
            bar={{
              pct: maxKw > 0 ? (powerKw / maxKw) * 100 : 0,
              className: BAR_CLASS[tone],
            }}
          />
          <Figure
            label={t("cp.connector.session")}
            value={
              hasTx && startedAt != null
                ? formatSessionDuration(now - startedAt)
                : "—"
            }
            note={
              hasTx ? (
                <span className="font-mono">Tx #{view.transactionId}</span>
              ) : undefined
            }
          />
          <Figure
            label={t("cp.connector.meter")}
            value={`${(view.meterValue / 1000).toFixed(2)} kWh`}
            note={t("cp.connector.register")}
          />
        </dl>
        <PowerSparkline
          samples={hasTx ? power.samples : []}
          startedAt={startedAt}
          now={now}
          maxKw={maxKw}
          powerKw={powerKw}
          ghost={autoOn && !power.energyFromPower ? autoPoints : []}
        />
        <div className="col-span-full flex flex-wrap items-center gap-x-3 gap-y-2 text-[12.5px] text-cx-muted">
          <Switch
            label={t("cp.connector.autoMeterValues")}
            checked={autoOn}
            onChange={(enabled) => void toggleAuto(enabled)}
          >
            {t("cp.connector.autoMeterValues")}
          </Switch>
          <span data-testid="auto-meter-note">
            {power.energyFromPower
              ? t("cp.connector.meterFromPower")
              : autoOn
                ? autoSummary
                : t("cp.connector.autoOff", { curve: autoSummary })}
          </span>
          <button
            type="button"
            onClick={() => setConfigTab("auto")}
            className="ml-auto text-[12.5px] text-cx-accent hover:underline"
          >
            {t("cp.connector.editCurve")}
          </button>
          {autoError && (
            <p role="alert" className="basis-full text-xs text-cx-rose">
              {autoError}
            </p>
          )}
        </div>
      </div>

      <ConnectorControls
        id={controlsId}
        hidden={!controlsOpen}
        cpId={cpId}
        connectorId={connectorId}
        status={view.status}
        availability={view.availability}
        meterValue={view.meterValue}
        soc={view.soc}
        evSettings={ev}
      />

      <div
        data-testid="card-footer"
        className="mt-3.5 flex flex-col gap-2 border-t border-cx-border pt-3"
      >
        {hasTx && view.transactionTagId && (
          <span className="font-mono text-xs text-cx-muted">
            {t("cp.connector.tag", { id: view.transactionTagId })}
          </span>
        )}
        <ChargingProfilesList
          profiles={view.chargingProfiles}
          current={view.chargingProfile}
        />
      </div>

      <ConnectorConfigDialog
        cpId={cpId}
        connectorId={connectorId}
        open={configTab !== null}
        onOpenChange={(open) => {
          if (!open) setConfigTab(null);
        }}
        initialTab={configTab ?? "ev"}
        status={view.status}
        evSettings={ev}
        liveAutoMeter={autoConfig}
      />
    </section>
  );
};

export default ConnectorCard;
