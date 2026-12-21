import { useTranslation } from "react-i18next";
import { TextField } from "./FormFields";
import type { NodeFormData } from "./types";

/** The `hook` of a trigger node (schema 1.14, #1166): the name of what makes
 *  the CSMS send the awaited call. Empty removes it. */
export function HookField({
  value,
  onChange,
}: {
  value: NodeFormData;
  onChange: (next: NodeFormData) => void;
}) {
  const { t } = useTranslation();
  return (
    <div>
      <TextField
        label={t("scenarioEditor.csmsCallTrigger.hook")}
        value={typeof value.hook === "string" ? value.hook : ""}
        onChange={(hook) => onChange({ ...value, hook })}
        placeholder="remote_start"
      />
      <p className="text-xs text-muted mt-1">
        {t("scenarioEditor.csmsCallTrigger.hookHelp")}
      </p>
    </div>
  );
}
