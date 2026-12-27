import { useTranslation } from "react-i18next";
import React from "react";

import { Button } from "@/components/ui/button";

export interface PagerProps {
  /** From 1. */
  page: number;
  pages: number;
  onChange: (page: number) => void;
}

/** Previous / next under a long list; nothing when it fits on one page. */
const Pager: React.FC<PagerProps> = ({ page, pages, onChange }) => {
  const { t } = useTranslation();
  if (pages <= 1) return null;
  return (
    <nav
      aria-label={t("consoleShared.pager.label")}
      className="mt-3 flex items-center justify-end gap-2 text-xs text-cx-muted"
    >
      <span data-testid="pager-position">
        {t("consoleShared.pager.position", { page, pages })}
      </span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={page <= 1}
        onClick={() => onChange(page - 1)}
      >
        {t("consoleShared.pager.previous")}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={page >= pages}
        onClick={() => onChange(page + 1)}
      >
        {t("consoleShared.pager.next")}
      </Button>
    </nav>
  );
};

export default Pager;
