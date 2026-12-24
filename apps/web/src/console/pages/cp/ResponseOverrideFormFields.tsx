import React, { useId } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import SegmentedControl from "../../components/SegmentedControl";
import {
  ANSWER_KINDS,
  FORM_MAX_DELAY_MS,
  SUGGESTED_ERROR_CODES,
  type AnswerKind,
  type OverrideFormState,
  type RepeatKind,
} from "./responseOverrides";

export interface ResponseOverrideFormFieldsProps {
  value: OverrideFormState;
  onChange: (next: OverrideFormState) => void;
  /** CSMS-initiated actions of the charge point's OCPP version. */
  actions: readonly string[];
  /** Values of the chosen action's response `status`; empty when the
   *  response has none (the status answer is then disabled). */
  statuses: readonly string[];
  /** Put the chosen action's default CALLRESULT back into the payload. */
  onResetPayload: () => void;
  /** Pick another action (the container refills status and payload). */
  onActionChange: (action: string) => void;
}

const LABEL = "text-xs font-semibold text-cx-fg2";
const SELECT =
  "rounded-md border border-cx-border-strong bg-cx-card px-2 py-1 text-sm text-cx-fg";

/**
 * The fields of the response-override form (NEED-02): which action, what
 * answer, how often, how late. Draws only; the container owns the state and
 * the service calls.
 */
const ResponseOverrideFormFields: React.FC<ResponseOverrideFormFieldsProps> = ({
  value,
  onChange,
  actions,
  statuses,
  onResetPayload,
  onActionChange,
}) => {
  const { t } = useTranslation();
  const codesId = useId();
  const set = (patch: Partial<OverrideFormState>) =>
    onChange({ ...value, ...patch });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-4">
        <label className="flex flex-col gap-1">
          <span className={LABEL}>{t("cpPanels.overrides.action")}</span>
          <select
            value={value.action}
            onChange={(e) => onActionChange(e.target.value)}
            className={SELECT}
          >
            {actions.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-col gap-1">
          <span className={LABEL}>{t("cpPanels.overrides.answer")}</span>
          <SegmentedControl<AnswerKind>
            label={t("cpPanels.overrides.answer")}
            value={value.kind}
            onChange={(kind) => set({ kind })}
            options={ANSWER_KINDS.map((kind) => ({
              value: kind.value,
              label: t(kind.labelKey),
              disabled: kind.value === "status" && statuses.length === 0,
              title:
                kind.value === "status" && statuses.length === 0
                  ? t("cpPanels.overrides.noStatusField")
                  : undefined,
            }))}
          />
        </div>
      </div>

      {value.kind === "status" && (
        <label className="flex flex-col gap-1">
          <span className={LABEL}>{t("cpPanels.overrides.status")}</span>
          <select
            value={value.status}
            onChange={(e) => set({ status: e.target.value })}
            className={`${SELECT} w-fit`}
          >
            {statuses.map((status) => (
              <option key={status} value={status}>
                {status}
              </option>
            ))}
          </select>
        </label>
      )}

      {value.kind === "callResult" && (
        <div className="space-y-2">
          <div className="flex items-center gap-3">
            <span className={LABEL}>{t("cpPanels.overrides.payload")}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onResetPayload}
            >
              {t("cpPanels.overrides.resetPayload")}
            </Button>
          </div>
          <Textarea
            aria-label={t("cpPanels.overrides.payload")}
            value={value.payloadText}
            onChange={(e) => set({ payloadText: e.target.value })}
            rows={8}
            spellCheck={false}
            className="font-mono text-xs"
          />
          <p className="text-xs text-cx-muted">
            {t("cpPanels.overrides.payloadHint")}
          </p>
        </div>
      )}

      {value.kind === "callError" && (
        <div className="flex flex-wrap items-end gap-4">
          <label className="flex flex-col gap-1">
            <span className={LABEL}>{t("cpPanels.overrides.errorCode")}</span>
            <Input
              value={value.errorCode}
              onChange={(e) => set({ errorCode: e.target.value })}
              list={codesId}
              className="w-64"
            />
            <datalist id={codesId}>
              {SUGGESTED_ERROR_CODES.map((code) => (
                <option key={code} value={code} />
              ))}
            </datalist>
          </label>
          <label className="flex min-w-[320px] flex-1 flex-col gap-1">
            <span className={LABEL}>
              {t("cpPanels.overrides.errorDescription")}
            </span>
            <Input
              value={value.errorDescription}
              onChange={(e) => set({ errorDescription: e.target.value })}
            />
          </label>
        </div>
      )}

      <div className="flex flex-wrap items-end gap-4">
        {value.kind !== "noAnswer" && (
          <label className="flex flex-col gap-1">
            <span className={LABEL}>
              {value.kind === "delay"
                ? t("cpPanels.overrides.delayRequiredLabel")
                : t("cpPanels.overrides.delayLabel")}
            </span>
            <Input
              type="number"
              inputMode="numeric"
              min={0}
              max={FORM_MAX_DELAY_MS}
              step={100}
              value={value.delayText}
              onChange={(e) => set({ delayText: e.target.value })}
              className="w-40"
            />
          </label>
        )}
        <div className="flex flex-col gap-1">
          <span className={LABEL}>{t("cpPanels.overrides.repeat")}</span>
          <SegmentedControl<RepeatKind>
            label={t("cpPanels.overrides.repeat")}
            value={value.repeat}
            onChange={(repeat) => set({ repeat })}
            options={[
              { value: "once", label: t("cpPanels.overrides.repeatOnce") },
              { value: "count", label: t("cpPanels.overrides.repeatCount") },
              {
                value: "persistent",
                label: t("cpPanels.overrides.repeatPersistent"),
              },
            ]}
          />
        </div>
        {value.repeat === "count" && (
          <label className="flex flex-col gap-1">
            <span className={LABEL}>{t("cpPanels.overrides.times")}</span>
            <Input
              type="number"
              inputMode="numeric"
              min={1}
              step={1}
              value={value.timesText}
              onChange={(e) => set({ timesText: e.target.value })}
              className="w-24"
            />
          </label>
        )}
      </div>
      <p className="text-xs text-cx-muted">
        {t("cpPanels.overrides.delayHint", { max: FORM_MAX_DELAY_MS })}
      </p>
    </div>
  );
};

export default ResponseOverrideFormFields;
