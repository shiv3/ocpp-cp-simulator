import type { ScenarioDefinition } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import type { CLIChargePointService } from "../../service";

/**
 * Put the scenarios of a replaced station back on its successor: the stored
 * ones, then the in-memory snapshot (`loadScenario` upserts on the scenario
 * id). A scenario that no longer loads is not thrown: it is warned about
 * under `warnFor` (the charge point id), or ignored without it.
 */
export function reattachScenarios(
  svc: CLIChargePointService,
  snapshot: ReadonlyArray<{
    readonly connectorId: number;
    readonly definition: ScenarioDefinition;
  }>,
  warnFor?: string,
): void {
  svc.restoreScenariosFromDatabase();
  for (const { connectorId, definition } of snapshot) {
    try {
      svc.loadScenario(connectorId, definition);
    } catch (err) {
      if (warnFor === undefined) continue;
      console.warn(
        `[CPRegistry] Failed to re-attach scenario ${definition.id} to ${warnFor}/connector ${connectorId} during update:`,
        err,
      );
    }
  }
}
