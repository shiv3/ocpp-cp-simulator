import { useTranslation } from "react-i18next";
import React, { useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  isPresetName,
  presetForConnector,
  readVehicleChoice,
  type VehicleChoiceNotesState,
} from "@/components/vehicle/vehicleChoice";
import {
  OwnModelOption,
  VehicleChoiceNotes,
  VehicleProfileOptions,
} from "@/components/vehicle/VehicleChoiceControls";
import {
  EV_PRESETS,
  type EVSettings,
  type EVSettingsPatch,
  withoutNulls,
} from "@ocpp-cp-simulator/core/cp/domain/connector/EVSettings";
import {
  defaultAutoMeterValueConfig,
  type AutoMeterValueConfig,
} from "@ocpp-cp-simulator/core/cp/domain/connector/MeterValueCurve";
import type { OCPPStatus } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import {
  isVehicleBehaviorPresetId,
  type VehicleBehaviorConfig,
  type VehicleBehaviorPresetId,
} from "@ocpp-cp-simulator/core/cp/domain/connector/vehicleBehaviorPresets";
import { useSocMeterSync } from "@/data/hooks/useSocMeterSync";
import { useVehicleProfiles } from "@/data/hooks/useVehicleProfiles";
import { useDataContext } from "@/data/providers/DataProvider";
import { cn } from "@/lib/utils";

import {
  FILTER_INPUT_CLASS,
  FILTER_SELECT_CLASS,
} from "../../components/filterStyles";
import StatusPill from "../../components/StatusPill";
import Switch from "../../components/Switch";
import { type MessageKey } from "../../../i18n";
import { describeError } from "./connectorActions";
import CurveEditor from "./CurveEditor";
import {
  curvePointsToPower,
  powerCurvePresets,
  powerToCurvePoints,
  type PowerPoint,
} from "./powerCurve";

export type ConfigTab = "ev" | "auto";

export interface ConnectorConfigDialogProps {
  cpId: string;
  connectorId: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The section the dialog opens on (Config → EV, Edit curve… → Auto meter). */
  initialTab: ConfigTab;
  status: OCPPStatus;
  evSettings: EVSettings;
  /** The connector's live auto meter configuration, when it reports one. */
  liveAutoMeter: AutoMeterValueConfig | null;
}

type BodyProps = Omit<ConnectorConfigDialogProps, "open">;

const TABS: ReadonlyArray<{ id: ConfigTab; labelKey: MessageKey }> = [
  { id: "ev", labelKey: "cpPanels.config.tabEv" },
  { id: "auto", labelKey: "cpPanels.config.tabAuto" },
];

const CUSTOM = "Custom";

type AutoLoad =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; base: AutoMeterValueConfig };

const parse = (text: string): number | null => {
  const value = Number(text);
  return text.trim() !== "" && Number.isFinite(value) ? value : null;
};

/** A labelled field in the form grid: small uppercase label over the input,
 *  the unit beside it. */
const Field: React.FC<{
  label: string;
  unit?: string;
  wide?: boolean;
  children: React.ReactNode;
}> = ({ label, unit, wide, children }) => (
  <label
    className={cn(
      "flex flex-col gap-1 text-[11px] uppercase tracking-[0.06em] text-cx-faint",
      wide && "col-span-full",
    )}
  >
    {label}
    <span className="flex items-center gap-1.5 normal-case tracking-normal">
      {children}
      {unit && <span className="text-xs text-cx-muted">{unit}</span>}
    </span>
  </label>
);

const NUMBER_CLASS = cn(FILTER_INPUT_CLASS, "min-w-0 flex-1 font-mono");

/** Mounted only while the dialog is open: every opening starts from the
 *  connector's current settings and reads the sync preference afresh. */
const ConfigBody: React.FC<BodyProps> = ({
  cpId,
  connectorId,
  onOpenChange,
  initialTab,
  evSettings,
  liveAutoMeter,
}) => {
  const { t } = useTranslation();
  const { chargePointService } = useDataContext();
  const tabsId = useId();
  const tabRefs = useRef(new Map<ConfigTab, HTMLButtonElement>());
  const [tab, setTab] = useState<ConfigTab>(initialTab);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // EV, as typed; parsed and checked on Save.
  const [modelName, setModelName] = useState(evSettings.modelName);
  const [battery, setBattery] = useState(String(evSettings.batteryCapacityKwh));
  const [maxKw, setMaxKw] = useState(String(evSettings.maxChargingPowerKw));
  const [initialSoc, setInitialSoc] = useState(String(evSettings.initialSoc));
  const [targetSoc, setTargetSoc] = useState(String(evSettings.targetSoc));
  const [evDirty, setEvDirty] = useState(false);
  const editEv = (set: (v: string) => void) => (value: string) => {
    set(value);
    setEvDirty(true);
  };

  // #458: the vehicle picked in the Vehicle select — a saved profile or a
  // preset — as a merge patch over the connector's settings: it replaces the
  // previous vehicle's curve, current type, phases and attribution (a preset
  // removes them), whatever the connector held. Battery and power stay
  // editable. `value` is the select option of a profile pick.
  const vehicleProfiles = useVehicleProfiles();
  const [vehiclePick, setVehiclePick] = useState<{
    value: string | null;
    patch: EVSettingsPatch;
  } | null>(null);
  const [vehicleNotes, setVehicleNotes] =
    useState<VehicleChoiceNotesState | null>(null);

  // #835: the charging behavior, as a preset id ("" = none). `null` until the
  // select is touched, so a behavior set elsewhere (a policy, a preset with
  // overrides) is kept as it is.
  const [behaviorPick, setBehaviorPick] = useState<
    VehicleBehaviorPresetId | "" | null
  >(null);
  const behaviorShown =
    behaviorPick ?? behaviorValue(evSettings.vehicleBehavior);

  const typedEv: EVSettings = {
    ...evSettings,
    modelName,
    batteryCapacityKwh: parse(battery) ?? evSettings.batteryCapacityKwh,
    maxChargingPowerKw: parse(maxKw) ?? evSettings.maxChargingPowerKw,
    initialSoc: parse(initialSoc) ?? evSettings.initialSoc,
    targetSoc: parse(targetSoc) ?? evSettings.targetSoc,
  };
  // What Save sends, and what the connector will hold.
  const evPatch: EVSettingsPatch = {
    ...(vehiclePick
      ? {
          ...typedEv,
          ...vehiclePick.patch,
          modelName: typedEv.modelName,
          batteryCapacityKwh: typedEv.batteryCapacityKwh,
          maxChargingPowerKw: typedEv.maxChargingPowerKw,
        }
      : typedEv),
    ...(behaviorPick !== null && {
      vehicleBehavior: behaviorPick === "" ? null : { preset: behaviorPick },
    }),
  };
  const draftEv = withoutNulls(evPatch) as EVSettings;
  const capKw = draftEv.maxChargingPowerKw > 0 ? draftEv.maxChargingPowerKw : 1;

  // The sync preference, read as the former Meter & SoC dialog did; a toggle
  // is staged until Save like the rest of the dialog.
  const sync = useSocMeterSync({
    chargePointService,
    cpId,
    connectorId,
    evSettings: draftEv,
  });
  const canSync = draftEv.batteryCapacityKwh > 0;
  const syncLive = sync.isKnown && sync.autoSyncSocMeter && canSync;
  const [syncDraft, setSyncDraft] = useState<boolean | null>(null);
  const syncShown = syncDraft ?? syncLive;

  // Auto meter: the live configuration, else the saved one, else the default.
  const [load, setLoad] = useState<AutoLoad>(() =>
    liveAutoMeter
      ? { state: "ready", base: liveAutoMeter }
      : { state: "loading" },
  );
  useEffect(() => {
    if (liveAutoMeter) return undefined;
    let cancelled = false;
    chargePointService
      .getAutoMeterConfig(cpId, connectorId)
      .then((saved) => {
        if (!cancelled) {
          setLoad({
            state: "ready",
            base: saved ?? defaultAutoMeterValueConfig,
          });
        }
      })
      .catch((err) => {
        // Not "nothing saved": starting on the default could overwrite a
        // configuration that only failed to load.
        console.error(
          `Failed to read the auto meter values saved for ${cpId}/${connectorId}`,
          err,
        );
        if (!cancelled) {
          setLoad({
            state: "error",
            message: t("cpPanels.config.autoReadFailed", {
              error: describeError(err),
            }),
          });
        }
      });
    return () => {
      cancelled = true;
    };
    // The live config is read once, when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chargePointService, cpId, connectorId]);

  const base = load.state === "ready" ? load.base : null;
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [intervalText, setIntervalText] = useState<string | null>(null);
  const [stopAtTarget, setStopAtTarget] = useState<boolean | null>(null);
  const [points, setPoints] = useState<PowerPoint[] | null>(null);
  const basePoints = (() => {
    if (!base) return [];
    const read = curvePointsToPower(base.curvePoints);
    return read.length >= 2 ? read : powerCurvePresets(capKw)[0].points;
  })();
  const shownPoints = points ?? basePoints;
  const shownEnabled = enabled ?? base?.enabled ?? false;
  const shownInterval = intervalText ?? String(base?.intervalSeconds ?? 10);
  const shownStop = stopAtTarget ?? base?.stopAtTargetSoc ?? false;
  const autoDirty =
    enabled !== null ||
    intervalText !== null ||
    stopAtTarget !== null ||
    points !== null;

  const selectTab = (next: ConfigTab) => {
    setTab(next);
    tabRefs.current.get(next)?.focus();
  };
  const onRailKey = (event: React.KeyboardEvent) => {
    const index = TABS.findIndex((item) => item.id === tab);
    const step =
      event.key === "ArrowDown" || event.key === "ArrowRight"
        ? 1
        : event.key === "ArrowUp" || event.key === "ArrowLeft"
          ? -1
          : 0;
    if (!step) return;
    event.preventDefault();
    selectTab(TABS[(index + step + TABS.length) % TABS.length].id);
  };

  const handleSave = async () => {
    setError(null);
    let ev: EVSettingsPatch | null = null;
    if (evDirty) {
      const values = {
        battery: parse(battery),
        maxKw: parse(maxKw),
        initialSoc: parse(initialSoc),
        targetSoc: parse(targetSoc),
      };
      const problem =
        values.battery == null || values.battery <= 0
          ? t("cpPanels.config.errBattery")
          : values.maxKw == null || values.maxKw <= 0
            ? t("cpPanels.config.errMaxPower")
            : values.initialSoc == null ||
                values.initialSoc < 0 ||
                values.initialSoc > 100
              ? t("cpPanels.config.errInitialSoc")
              : values.targetSoc == null ||
                  values.targetSoc < 0 ||
                  values.targetSoc > 100
                ? t("cpPanels.config.errTargetSoc")
                : null;
      if (problem) {
        setTab("ev");
        setError(problem);
        return;
      }
      ev = evPatch;
    }
    let auto: AutoMeterValueConfig | null = null;
    if (autoDirty && base) {
      const interval = parse(shownInterval);
      if (interval == null || interval < 1 || !Number.isInteger(interval)) {
        setTab("auto");
        setError(t("cpPanels.config.errInterval"));
        return;
      }
      auto = {
        ...base,
        enabled: shownEnabled,
        intervalSeconds: interval,
        stopAtTargetSoc: shownStop,
        // An untouched curve is kept as it was: reading it into power points
        // and back is an approximation.
        curvePoints: points ? powerToCurvePoints(points) : base.curvePoints,
      };
    }

    setSaving(true);
    try {
      if (ev) {
        try {
          await chargePointService.setEVSettings(cpId, connectorId, ev);
        } catch (err) {
          console.error(
            `Failed to set EV settings on ${cpId}/${connectorId}`,
            err,
          );
          setError(
            t("cpPanels.config.evNotApplied", { error: describeError(err) }),
          );
          return;
        }
        setEvDirty(false);
      }
      if (syncDraft !== null && syncDraft !== syncLive) {
        sync.setAutoSyncSocMeter(syncDraft);
      }
      if (auto) {
        // Two steps, reported apart: a curve can be live on the connector and
        // yet not stored.
        try {
          await chargePointService.setAutoMeterValueConfig(
            cpId,
            connectorId,
            auto,
          );
        } catch (err) {
          console.error(
            `Failed to apply auto meter values on ${cpId}/${connectorId}`,
            err,
          );
          setError(
            t("cpPanels.config.autoNotApplied", { error: describeError(err) }),
          );
          return;
        }
        try {
          await chargePointService.saveAutoMeterConfig(cpId, connectorId, auto);
        } catch (err) {
          console.error(
            `Failed to save auto meter values for ${cpId}/${connectorId}`,
            err,
          );
          setError(
            t("cpPanels.config.autoNotSaved", { error: describeError(err) }),
          );
          return;
        }
      }
      onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  const vehicle = vehiclePick?.value ?? (modelName || CUSTOM);

  return (
    <>
      <div className="grid min-h-[380px] flex-1 grid-cols-1 overflow-auto sm:grid-cols-[170px_minmax(0,1fr)]">
        <div
          role="tablist"
          aria-label={t("cpPanels.config.sections")}
          aria-orientation="vertical"
          onKeyDown={onRailKey}
          className="flex gap-0.5 overflow-x-auto border-b border-cx-border bg-cx-sub px-2 py-2.5 sm:flex-col sm:border-b-0 sm:border-r"
        >
          {TABS.map((item) => (
            <button
              key={item.id}
              ref={(el) => {
                if (el) tabRefs.current.set(item.id, el);
                else tabRefs.current.delete(item.id);
              }}
              type="button"
              role="tab"
              id={`${tabsId}-${item.id}-tab`}
              aria-selected={tab === item.id}
              aria-controls={`${tabsId}-${item.id}`}
              tabIndex={tab === item.id ? 0 : -1}
              onClick={() => setTab(item.id)}
              className={cn(
                "whitespace-nowrap rounded-[7px] px-2.5 py-[7px] text-left text-[13px] font-medium text-cx-muted hover:text-cx-fg",
                tab === item.id &&
                  "bg-cx-card text-cx-fg shadow-[0_0_0_1px_var(--cx-border-strong)]",
              )}
            >
              {t(item.labelKey)}
            </button>
          ))}
        </div>

        {tab === "ev" && (
          <section
            role="tabpanel"
            id={`${tabsId}-ev`}
            aria-labelledby={`${tabsId}-ev-tab`}
            className="flex flex-col gap-3.5 px-[18px] pb-[18px] pt-4"
          >
            <div>
              <h3 className="text-[15px] font-semibold text-cx-fg">
                {t("cpPanels.config.evHeading")}
              </h3>
              <p className="mt-0.5 text-[12.5px] text-cx-muted">
                {t("cpPanels.config.evIntro")}
              </p>
            </div>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-x-3.5 gap-y-2.5">
              <Field label={t("cpPanels.config.vehicle")} wide>
                <select
                  aria-label={t("cpPanels.config.vehicle")}
                  value={vehicle}
                  onChange={(e) => {
                    const preset = e.target.value;
                    const choice = readVehicleChoice(
                      preset,
                      vehicleProfiles.profiles,
                    );
                    if (choice.kind === "unusable") {
                      setVehicleNotes({ warnings: [], error: choice.message });
                      return;
                    }
                    setEvDirty(true);
                    if (choice.kind === "profile") {
                      setVehiclePick({
                        value: preset,
                        patch: choice.settings,
                      });
                      setVehicleNotes({
                        warnings: choice.warnings,
                        error: null,
                      });
                      setModelName(choice.settings.modelName);
                      setBattery(String(choice.settings.batteryCapacityKwh));
                      setMaxKw(String(choice.settings.maxChargingPowerKw));
                      return;
                    }
                    setVehicleNotes(null);
                    if (preset === CUSTOM || !isPresetName(preset)) {
                      // Custom, or the current model again: the vehicle on
                      // screen is kept — a pick made earlier in this session
                      // included — only its option is no longer selected.
                      setVehiclePick((current) =>
                        current ? { value: null, patch: current.patch } : null,
                      );
                      setModelName(preset);
                      return;
                    }
                    setVehiclePick({
                      value: null,
                      patch: presetForConnector(preset),
                    });
                    const values = EV_PRESETS[preset] ?? {};
                    setModelName(preset);
                    if (values.batteryCapacityKwh != null) {
                      setBattery(String(values.batteryCapacityKwh));
                    }
                    if (values.maxChargingPowerKw != null) {
                      setMaxKw(String(values.maxChargingPowerKw));
                    }
                  }}
                  className={cn(FILTER_SELECT_CLASS, "w-full")}
                >
                  {!vehiclePick?.value && (
                    <OwnModelOption modelName={modelName} />
                  )}
                  <VehicleProfileOptions state={vehicleProfiles} />
                  {Object.entries(EV_PRESETS).map(([name, values]) => (
                    <option key={name} value={name}>
                      {name === CUSTOM
                        ? t("cpPanels.config.custom")
                        : `${name} · ${values.batteryCapacityKwh} kWh · ${values.maxChargingPowerKw} kW`}
                    </option>
                  ))}
                </select>
              </Field>
              <div className="col-span-full -mt-1 flex flex-col gap-1">
                <span className="text-xs text-cx-muted">
                  {draftEv.currentType ?? "AC"}
                  {draftEv.currentType !== "DC" &&
                    ` · ${t("cpPanels.config.phase", {
                      count: draftEv.phases ?? 1,
                    })}`}
                  {" · "}
                  {draftEv.chargingCurve?.length
                    ? t("cpPanels.config.curvePoints", {
                        count: draftEv.chargingCurve.length,
                      })
                    : t("cpPanels.config.flatCurve")}
                </span>
                <VehicleChoiceNotes notes={vehicleNotes} />
              </div>
              <Field label={t("cpPanels.config.battery")} unit="kWh">
                <input
                  type="number"
                  min={1}
                  aria-label={t("cpPanels.config.batteryAria")}
                  value={battery}
                  onChange={(e) => editEv(setBattery)(e.target.value)}
                  className={NUMBER_CLASS}
                />
              </Field>
              <Field label={t("cpPanels.config.maxPower")} unit="kW">
                <input
                  type="number"
                  min={1}
                  aria-label={t("cpPanels.config.maxPowerAria")}
                  value={maxKw}
                  onChange={(e) => editEv(setMaxKw)(e.target.value)}
                  className={NUMBER_CLASS}
                />
              </Field>
              <Field label={t("cpPanels.config.initialSoc")} unit="%">
                <input
                  type="number"
                  min={0}
                  max={100}
                  aria-label={t("cpPanels.config.initialSocAria")}
                  value={initialSoc}
                  onChange={(e) => editEv(setInitialSoc)(e.target.value)}
                  className={NUMBER_CLASS}
                />
              </Field>
              <Field label={t("cpPanels.config.targetSoc")} unit="%">
                <input
                  type="number"
                  min={0}
                  max={100}
                  aria-label={t("cpPanels.config.targetSocAria")}
                  value={targetSoc}
                  onChange={(e) => editEv(setTargetSoc)(e.target.value)}
                  className={NUMBER_CLASS}
                />
              </Field>
            </div>
            <Field label={t("cpPanels.config.behavior")} wide>
              <select
                aria-label={t("cpPanels.config.behavior")}
                value={behaviorShown}
                onChange={(e) => {
                  const value = e.target.value;
                  if (value === CUSTOM_BEHAVIOR) return;
                  setBehaviorPick(
                    isVehicleBehaviorPresetId(value) ? value : "",
                  );
                  setEvDirty(true);
                }}
                className={FILTER_SELECT_CLASS}
              >
                <option value="">{t("cpPanels.config.behaviorNone")}</option>
                {BEHAVIOR_OPTIONS.map(([id, label]) => (
                  <option key={id} value={id}>
                    {t(label)}
                  </option>
                ))}
                {behaviorShown === CUSTOM_BEHAVIOR && (
                  <option value={CUSTOM_BEHAVIOR} disabled>
                    {t("cpPanels.config.behaviorCustom")}
                  </option>
                )}
              </select>
            </Field>
            <p className="-mt-1 text-[12px] text-cx-muted">
              {t("cpPanels.config.behaviorHint")}
            </p>
            <Switch
              label={t("cpPanels.config.syncLabel")}
              checked={syncShown}
              disabled={!canSync || (!sync.isKnown && sync.error === null)}
              onChange={setSyncDraft}
              title={
                canSync
                  ? t("cpPanels.config.syncTitleOk")
                  : t("cpPanels.config.syncTitleNeedsBattery")
              }
              className="text-[13px]"
            >
              {t("cpPanels.config.syncText")}
            </Switch>
            {sync.error && (
              <p role="alert" className="text-xs text-cx-rose">
                {sync.error}
              </p>
            )}
          </section>
        )}

        {tab === "auto" && (
          <section
            role="tabpanel"
            id={`${tabsId}-auto`}
            aria-labelledby={`${tabsId}-auto-tab`}
            className="flex min-w-0 flex-col gap-3.5 px-[18px] pb-[18px] pt-4"
          >
            <div>
              <h3 className="text-[15px] font-semibold text-cx-fg">
                {t("cpPanels.config.autoHeading")}
              </h3>
              <p className="mt-0.5 text-[12.5px] text-cx-muted">
                {t("cpPanels.config.autoIntro")}
              </p>
            </div>
            {load.state === "loading" && (
              <p className="text-[12.5px] text-cx-muted">
                {t("cpPanels.config.autoLoading")}
              </p>
            )}
            {load.state === "error" && (
              <p role="alert" className="text-xs text-cx-rose">
                {load.message}
              </p>
            )}
            {base && (
              <>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[12.5px] text-cx-muted">
                  <Switch
                    label={t("cpPanels.config.enabled")}
                    checked={shownEnabled}
                    onChange={setEnabled}
                  >
                    {t("cpPanels.config.enabled")}
                  </Switch>
                  <span className="inline-flex items-center gap-1.5">
                    {t("cpPanels.config.every")}
                    <input
                      type="number"
                      min={1}
                      aria-label={t("cpPanels.config.intervalAria")}
                      value={shownInterval}
                      onChange={(e) => setIntervalText(e.target.value)}
                      className={cn(FILTER_INPUT_CLASS, "w-16 py-1 font-mono")}
                    />
                    s
                  </span>
                  <Switch
                    label={t("cpPanels.config.stopAtTarget")}
                    checked={shownStop}
                    onChange={setStopAtTarget}
                    title={t("cpPanels.config.stopAtTargetTitle")}
                  >
                    {t("cpPanels.config.stopAtTarget")}
                  </Switch>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="mr-1 text-xs text-cx-muted">
                    {t("cpPanels.config.presets")}
                  </span>
                  {powerCurvePresets(capKw).map((preset) => (
                    <Button
                      key={preset.id}
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setPoints(preset.points)}
                    >
                      {preset.label}
                    </Button>
                  ))}
                </div>
                <CurveEditor
                  points={shownPoints}
                  onChange={setPoints}
                  capKw={capKw}
                  intervalSeconds={parse(shownInterval) ?? 0}
                  capacityKwh={draftEv.batteryCapacityKwh}
                />
              </>
            )}
          </section>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-cx-border px-4 py-3">
        {error && (
          <p role="alert" className="mr-auto text-xs text-cx-rose">
            {error}
          </p>
        )}
        <Button
          type="button"
          variant="outline"
          onClick={() => onOpenChange(false)}
        >
          {t("cpPanels.config.cancel")}
        </Button>
        <Button
          type="button"
          disabled={saving}
          onClick={() => void handleSave()}
        >
          {t("cpPanels.config.save")}
        </Button>
      </div>
    </>
  );
};

/**
 * The connector's settings in one dialog with a tab rail: **EV** (vehicle
 * preset, battery, max power, initial and target SoC, SoC ↔ meter sync) and
 * **Auto meter** (on / off, interval, stop at target SoC, presets and the curve
 * editor). Save applies what changed: `setEVSettings`, the sync preference,
 * then `setAutoMeterValueConfig` and `saveAutoMeterConfig`.
 */
const ConnectorConfigDialog: React.FC<ConnectorConfigDialogProps> = ({
  open,
  ...body
}) => {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={body.onOpenChange}>
      <DialogContent className="flex max-h-[calc(100vh-32px)] w-[min(880px,calc(100vw-32px))] max-w-none flex-col gap-0 overflow-hidden border-cx-border-strong bg-cx-card p-0 text-cx-fg sm:rounded-xl">
        <div className="flex items-center gap-2.5 border-b border-cx-border py-3 pl-4 pr-12">
          <DialogTitle className="text-[15px] font-semibold tracking-normal">
            {t("cpPanels.config.dialogTitle", { id: body.connectorId })}
          </DialogTitle>
          <StatusPill status={body.status} />
          <DialogDescription className="sr-only">
            {t("cpPanels.config.dialogDescription")}
          </DialogDescription>
        </div>
        {open && <ConfigBody {...body} />}
      </DialogContent>
    </Dialog>
  );
};

export default ConnectorConfigDialog;

/** The select value of a behavior set elsewhere that is not a bare preset. */
const CUSTOM_BEHAVIOR = "__custom__";

/** The presets the Config dialog offers (#835), with their labels. */
const BEHAVIOR_OPTIONS: ReadonlyArray<
  readonly [VehicleBehaviorPresetId, MessageKey]
> = [
  ["immediate", "cpPanels.config.behaviorImmediate"],
  ["target-soc", "cpPanels.config.behaviorTargetSoc"],
  ["delayed-15min", "cpPanels.config.behaviorDelayed15min"],
  ["overnight", "cpPanels.config.behaviorOvernight"],
  ["ev-pause-resume", "cpPanels.config.behaviorEvPauseResume"],
  ["demand-dip", "cpPanels.config.behaviorDemandDip"],
];

/** What the behavior select shows for the connector's current behavior: a
 *  bare preset by its id, none as "", anything else as Custom. */
function behaviorValue(
  behavior: VehicleBehaviorConfig | undefined,
): VehicleBehaviorPresetId | "" | typeof CUSTOM_BEHAVIOR {
  if (!behavior) return "";
  const bare =
    behavior.policy === undefined &&
    behavior.intent === undefined &&
    behavior.stopWhenDone === undefined;
  return bare && isVehicleBehaviorPresetId(behavior.preset)
    ? behavior.preset
    : CUSTOM_BEHAVIOR;
}
