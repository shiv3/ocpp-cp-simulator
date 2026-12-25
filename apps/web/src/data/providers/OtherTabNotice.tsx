import { useTranslation } from "react-i18next";

/**
 * Shown in place of the console when another tab owns the Local-mode
 * stations: this tab runs and writes nothing, and says so.
 */
export function OtherTabNotice({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div
      role="alert"
      className="flex h-screen w-screen flex-col items-center justify-center gap-3 p-6 text-center"
    >
      <h1 className="text-base font-semibold">{t("common.otherTab.title")}</h1>
      <p className="max-w-xl text-sm text-muted-foreground">
        {t("common.otherTab.body")}
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="rounded-[7px] border border-cx-border-strong px-3 py-1.5 text-sm font-medium text-cx-fg2 hover:bg-cx-sub hover:text-cx-fg"
      >
        {t("common.otherTab.retry")}
      </button>
    </div>
  );
}
