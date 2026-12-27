import { useTranslation } from "react-i18next";
import React from "react";

import { cn } from "@/lib/utils";
import type { ScenarioExpectation } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import {
  describeExpectation,
  formatElapsed,
  remainingWaitMs,
} from "../lib/scenarioExpectation";
import { useNow } from "../lib/useNow";

export interface WaitingExpectationProps {
  expectation: ScenarioExpectation;
  currentNodeStartedAt: number | null;
  /** #240: the runtime's deadline for the wait, when reported. */
  waitDeadlineAt?: number | null;
  /** Current time (ms) from a caller that already ticks one. Omitted, the
   *  component ticks its own — and only while the countdown can move, so
   *  the second-by-second re-render stays local to it. */
  now?: number;
  className?: string;
}

/** "Waiting for `<action>`" plus the remaining timeout of a parked scenario
 *  node — shared by the CP page's Active scenarios panel and the run page. */
const WaitingExpectation: React.FC<WaitingExpectationProps> = ({
  expectation,
  currentNodeStartedAt,
  waitDeadlineAt,
  now,
  className,
}) => {
  const { t } = useTranslation();
  const countdownMoves =
    now === undefined &&
    (waitDeadlineAt != null ||
      (Boolean(expectation.timeoutMs) && currentNodeStartedAt != null));

  const ownNow = useNow(1000, countdownMoves);

  const remaining = remainingWaitMs(
    expectation,
    currentNodeStartedAt,
    now ?? ownNow,
    waitDeadlineAt,
  );
  return (
    <div className={cn("flex flex-col gap-1", className)}>
      <div>
        {t("consoleShared.waitingExpectation.waitingFor")}{" "}
        <code className="rounded bg-cx-sub px-1 py-0.5 font-mono text-xs">
          {describeExpectation(expectation)}
        </code>
      </div>
      {remaining !== null ? (
        <div>
          {t("consoleShared.waitingExpectation.timeoutIn", {
            time: formatElapsed(remaining),
          })}
        </div>
      ) : (
        <div>{t("consoleShared.waitingExpectation.noTimeout")}</div>
      )}
    </div>
  );
};

export default WaitingExpectation;
