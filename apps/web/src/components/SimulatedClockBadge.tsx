import React from "react";
import { useTranslation } from "react-i18next";
import { useClockInfo } from "../data/hooks/useClockInfo";
import { cn } from "@/lib/utils";

/**
 * The simulated time of a daemon run with `--time-scale` or
 * `--time-mode stepped`, and that an external program drives it in the
 * stepped case. Nothing when the daemon is on the platform clock.
 */
const SimulatedClockBadge: React.FC<{ className?: string }> = ({
  className,
}) => {
  const { t } = useTranslation();
  const clock = useClockInfo();
  if (!clock) return null;
  const time = clock.now.replace("T", " ").replace(/\.\d+Z$/, "Z");
  return (
    <div
      role="status"
      data-testid="simulated-clock"
      title={t("common.clock.title")}
      className={cn(
        "text-xs font-medium text-amber-700 dark:text-amber-400",
        className,
      )}
    >
      {clock.kind === "stepped"
        ? t("common.clock.stepped", { time })
        : t("common.clock.scaled", { time, scale: clock.scale })}
    </div>
  );
};

export default SimulatedClockBadge;
