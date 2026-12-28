import { useTranslation } from "react-i18next";
import { SelectField, TextField } from "./FormFields";
import { STATION_OPTION_CHOICES as CHOICES } from "./nodeForm/stationOption";
import type { NodeFormComponentProps, NodeFormData } from "./types";

const OPTIONS = [
  "boot.onReconnect",
  "meter.decimalSeparator",
  "meter.emptyMeterValues",
  "status.ocpp2Cadence",
  "smartCharging.profilesLostOn",
  "reservations.lostOn",
] as const;

export default function StationOptionForm({
  value,
  onChange,
}: NodeFormComponentProps<NodeFormData>) {
  const { t } = useTranslation();
  const option = (value.option as string | undefined) ?? OPTIONS[0];
  const unset = value.action === "unset";
  const choices = CHOICES[option];
  const current = (value.value as string | undefined) ?? "";
  return (
    <div className="space-y-3">
      <TextField
        label={t("scenarioEditor.form.label")}
        value={(value.label as string | undefined) ?? ""}
        onChange={(label) => onChange({ ...value, label })}
      />
      <SelectField
        label={t("scenarioEditor.stationOption.action")}
        value={unset ? "unset" : "set"}
        onChange={(action) =>
          onChange({
            ...value,
            action,
            value: current === "" ? (CHOICES[option]?.[0] ?? "") : current,
          })
        }
        options={[
          { value: "set", label: t("scenarioEditor.stationOption.set") },
          { value: "unset", label: t("scenarioEditor.stationOption.unset") },
        ]}
      />
      <SelectField
        label={t("scenarioEditor.stationOption.option")}
        value={option}
        onChange={(next) =>
          onChange({ ...value, option: next, value: CHOICES[next]?.[0] ?? "" })
        }
        options={OPTIONS.map((o) => ({ value: o, label: o }))}
      />
      {unset ? null : choices ? (
        <SelectField
          label={t("scenarioEditor.stationOption.value")}
          value={choices.includes(current) ? current : choices[0]!}
          onChange={(next) => onChange({ ...value, value: next })}
          options={choices.map((c) => ({ value: c, label: c }))}
        />
      ) : (
        <div>
          <TextField
            label={t("scenarioEditor.stationOption.value")}
            value={current}
            onChange={(next) => onChange({ ...value, value: next })}
            placeholder="boot, connectionLoss"
          />
          <p className="text-xs text-muted mt-1">
            {t("scenarioEditor.stationOption.listHelp")}
          </p>
        </div>
      )}
      <p className="text-xs text-muted">
        {t("scenarioEditor.stationOption.endsWithRun")}
      </p>
    </div>
  );
}
