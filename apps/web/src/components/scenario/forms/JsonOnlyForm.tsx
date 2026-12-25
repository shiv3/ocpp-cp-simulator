import { useTranslation } from "react-i18next";

/** Schema 1.16: the station-verb steps have no form yet. Their settings are
 *  written in the scenario JSON; the editor keeps them unchanged. */
export default function JsonOnlyForm() {
  const { t } = useTranslation();
  return (
    <div className="text-sm text-muted">
      {t("scenarioEditor.jsonOnlyConfig")}
    </div>
  );
}
