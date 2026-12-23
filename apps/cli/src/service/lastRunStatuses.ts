import type { ScenarioExecutionContext } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";

/**
 * Terminal execution context of the last finished run, per scenarioId.
 *
 * `getScenarioStatus` used to read only `_executors`, which runScenario's
 * finally() deletes from — so status went null the instant a run ended. A
 * client polling for `state === "completed"` never succeeded, and could not
 * distinguish "unknown scenarioId" (still null) from "already finished",
 * even though the run was sitting in the run history the whole time.
 *
 * Entries live until the scenario is removed or its run discarded, and are
 * overwritten by the next run. Bounded by the number of loaded scenarios, so
 * unlike the run history this needs no eviction cap.
 *
 * An entry is only ever set when a run finishes, so the key set last names
 * the scenario whose run finished last (#927 `lastRun`). It is kept when that
 * entry is deleted: the reader then finds no status and reports no last run.
 */
export class LastRunStatuses extends Map<string, ScenarioExecutionContext> {
  private _lastFinishedScenarioId: string | null = null;

  /** The scenario whose run finished last; null before any run finished. */
  get lastFinishedScenarioId(): string | null {
    return this._lastFinishedScenarioId;
  }

  override set(scenarioId: string, status: ScenarioExecutionContext): this {
    this._lastFinishedScenarioId = scenarioId;
    return super.set(scenarioId, status);
  }
}
