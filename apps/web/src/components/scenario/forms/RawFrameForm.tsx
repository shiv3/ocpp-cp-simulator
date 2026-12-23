import { useTranslation } from "react-i18next";
import { NumberField, TextField, TextareaField } from "./FormFields";
import type { NodeFormComponentProps, NodeFormData } from "./types";

/** The longest wait the transport allows for a raw frame's answer (ms). */
const MAX_WAIT_MS = 25_000;

/** #1169: one WebSocket text frame sent as written (truncated, unknown or
 *  invalid on purpose). The node records what the CSMS did with it; a
 *  `callerror_code` assertion judges it. */
export default function RawFrameForm({
  value,
  onChange,
}: NodeFormComponentProps<NodeFormData>) {
  const { t } = useTranslation();
  const waitMs = value.waitMs;
  // An authored wait the editor cannot show as a valid number is kept and
  // flagged, never dropped.
  const invalidWait =
    waitMs !== undefined &&
    (typeof waitMs !== "number" ||
      !Number.isFinite(waitMs) ||
      waitMs < 0 ||
      waitMs > MAX_WAIT_MS);
  return (
    <div className="space-y-3">
      <TextField
        label={t("scenarioEditor.form.label")}
        value={(value.label as string | undefined) ?? ""}
        onChange={(label) => onChange({ ...value, label })}
      />
      <TextareaField
        label={t("scenarioEditor.rawFrame.frame")}
        value={typeof value.frame === "string" ? value.frame : ""}
        onChange={(frame) => onChange({ ...value, frame })}
        placeholder='[2,"id","Heartbeat",{}]'
        rows={3}
      />
      <p className="text-xs text-muted">
        {t("scenarioEditor.rawFrame.frameHelp")}
      </p>
      <div>
        <NumberField
          label={t("scenarioEditor.rawFrame.waitMs")}
          value={typeof waitMs === "number" ? waitMs : ""}
          onChange={(next) => onChange({ ...value, waitMs: next })}
          min={0}
        />
        {invalidWait && (
          <p
            role="alert"
            className="text-xs text-red-600 dark:text-red-400 mt-1"
          >
            {t("scenarioEditor.rawFrame.waitMsInvalid", {
              value: JSON.stringify(waitMs),
              max: MAX_WAIT_MS,
            })}
          </p>
        )}
        <p className="text-xs text-muted mt-1">
          {t("scenarioEditor.rawFrame.waitMsHelp")}
        </p>
      </div>
    </div>
  );
}
