import React, { useId } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";

/** One armed override as the list draws it. */
export interface ArmedOverrideRow {
  action: string;
  /** Translated answer kind, e.g. "Status". */
  kindLabel: string;
  /** What is answered, e.g. `Rejected (+500 ms)`; may be empty. */
  details: string;
  /** Uses left; `Infinity` until cleared. */
  remaining: number;
}

export interface ArmedOverridesListProps {
  rows: readonly ArmedOverrideRow[];
  busy: boolean;
  onRemove: (action: string) => void;
  onClearAll: () => void;
}

/** The overrides armed from this console, with remove and clear all. */
const ArmedOverridesList: React.FC<ArmedOverridesListProps> = ({
  rows,
  busy,
  onRemove,
  onClearAll,
}) => {
  const { t } = useTranslation();
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="space-y-3"
      data-testid="armed-overrides"
    >
      <div className="flex items-center justify-between gap-3">
        <h3
          id={titleId}
          className="text-sm font-semibold text-cx-fg"
        >
          {t("cpPanels.overrides.armedTitle")}
        </h3>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={busy}
          onClick={onClearAll}
          title={t("cpPanels.overrides.clearAllHint")}
        >
          {t("cpPanels.overrides.clearAll")}
        </Button>
      </div>
      {rows.length === 0 ? (
        <p className="text-xs text-cx-muted">
          {t("cpPanels.overrides.noneArmed")}
        </p>
      ) : (
        <table className="w-full text-left text-sm">
          <thead className="text-xs text-cx-muted">
            <tr>
              <th scope="col" className="py-1 pr-4 font-medium">
                {t("cpPanels.overrides.action")}
              </th>
              <th scope="col" className="py-1 pr-4 font-medium">
                {t("cpPanels.overrides.answer")}
              </th>
              <th scope="col" className="py-1 pr-4 font-medium">
                {t("cpPanels.overrides.remaining")}
              </th>
              <th scope="col" className="py-1">
                <span className="sr-only">
                  {t("cpPanels.overrides.remove")}
                </span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.action}
                data-testid="armed-override-row"
                className="border-t border-cx-border"
              >
                <td className="py-1.5 pr-4 font-mono text-xs">{row.action}</td>
                <td className="py-1.5 pr-4">
                  <span className="font-medium">{row.kindLabel}</span>
                  {row.details !== "" && (
                    <span className="ml-2 break-all font-mono text-xs text-cx-fg2">
                      {row.details}
                    </span>
                  )}
                </td>
                <td className="py-1.5 pr-4 text-xs">
                  {Number.isFinite(row.remaining)
                    ? t("cpPanels.overrides.usesLeft", { count: row.remaining })
                    : t("cpPanels.overrides.untilCleared")}
                </td>
                <td className="py-1.5 text-right">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    aria-label={t("cpPanels.overrides.removeFor", {
                      action: row.action,
                    })}
                    onClick={() => onRemove(row.action)}
                  >
                    {t("cpPanels.overrides.remove")}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="text-xs text-cx-muted">
        {t("cpPanels.overrides.listHint")}
      </p>
    </section>
  );
};

export default ArmedOverridesList;
