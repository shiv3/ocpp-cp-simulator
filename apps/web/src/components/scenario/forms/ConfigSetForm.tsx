import { useTranslation } from "react-i18next";
import { CheckboxField } from "./FormFields";
import type { NodeFormComponentProps, NodeFormData } from "./types";

export default function ConfigSetForm({
  value,
  onChange,
}: NodeFormComponentProps<NodeFormData>) {
  const { t } = useTranslation();
  return (
    <CheckboxField
      id="config-set-fail-if-refused"
      label={t("scenarioEditor.configSet.failIfRefused")}
      checked={value.failIfRefused === true}
      onChange={(failIfRefused) => onChange({ ...value, failIfRefused })}
    />
  );
}
