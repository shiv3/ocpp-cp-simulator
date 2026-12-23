import type {
  LastRunOutcome,
  ScenarioIntrospection,
  ScenarioRunView,
} from "@ocpp-cp-simulator/core/cp/domain/charge-point/DiagnosticsSources";
import type { ScenarioExecutor } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioExecutor";
import type { ScenarioDefinition } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import type { LastRunStatuses } from "./lastRunStatuses";
import type { CLIChargePointService } from "../service";

/** What the scenario read model needs from `CLIChargePointService`. */
export interface ScenarioIntrospectionHost extends Pick<
  CLIChargePointService,
  "getScenarioRunResult"
> {
  readonly scenarios: Map<
    string,
    { readonly definition: ScenarioDefinition; readonly connectorId: number }
  >;
  readonly executors: Map<string, ScenarioExecutor>;
  readonly runIdByScenario: Map<string, string>;
  readonly lastRunStatusByScenario: LastRunStatuses;
}

/**
 * The scenario read model of this station (#925, #927): installed
 * scenarios, the runs in progress (one per connector at most) and the last
 * finished run, from the live executors and the stored reports, never from
 * a copy.
 */
export function scenarioIntrospection(
  host: ScenarioIntrospectionHost,
): ScenarioIntrospection {
  return {
    installed: () =>
      [...host.scenarios].map(([id, entry]) => ({
        id,
        name: entry.definition.name,
        connectorId: entry.connectorId,
        enabled: entry.definition.enabled !== false,
      })),
    activeRuns: () => {
      const runs: ScenarioRunView[] = [];
      for (const [scenarioId, executor] of host.executors) {
        const entry = host.scenarios.get(scenarioId);
        const ctx = executor.getContext();
        if (ctx.state === "completed" || ctx.state === "error") continue;
        runs.push({
          runId: host.runIdByScenario.get(scenarioId) ?? "",
          scenarioId,
          ...(entry ? { scenarioName: entry.definition.name } : {}),
          connectorId: entry?.connectorId ?? 0,
          state: ctx.state === "idle" ? "running" : ctx.state,
          stepNodeId: ctx.currentNodeId,
          ...(ctx.waitDeadlineAt !== undefined
            ? { waitDeadlineAt: ctx.waitDeadlineAt }
            : {}),
        });
      }
      return runs;
    },
    lastRun: () => {
      const scenarioId = host.lastRunStatusByScenario.lastFinishedScenarioId;
      if (scenarioId === null) return null;
      const status = host.lastRunStatusByScenario.get(scenarioId);
      if (!status?.runId) return null;
      const result = host.getScenarioRunResult(scenarioId, status.runId);
      const outcome: LastRunOutcome = result?.stopped
        ? "stopped"
        : status.state === "error" || result?.verdict === "BLOCKED"
          ? "error"
          : result?.verdict === "FAIL"
            ? "failed"
            : "passed";
      return {
        runId: status.runId,
        scenarioId,
        connectorId: host.scenarios.get(scenarioId)?.connectorId ?? 0,
        outcome,
        ...(result ? { endedAt: Date.parse(result.endedAt) } : {}),
      };
    },
    definition: (scenarioId) => host.scenarios.get(scenarioId)?.definition,
  };
}
