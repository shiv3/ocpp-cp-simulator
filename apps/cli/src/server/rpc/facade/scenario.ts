import * as fs from "fs";
import { RpcFailure, type RpcCall } from "@ocpp-cp-simulator/contracts/index";
import type { Database } from "@ocpp-cp-simulator/core/cp/domain/persistence/Database";
import {
  isScenarioDefinitionShape,
  type ScenarioDefinition,
} from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import { validateScenarioSchema } from "@ocpp-cp-simulator/core/scenario/scenarioSchemaValidator";
import { type EVSettings } from "@ocpp-cp-simulator/core/cp/domain/connector/EVSettings";
import {
  requireChargePointSnapshot,
  runFacadeOperation,
} from "../facadeErrors";
import { stripUndefined } from "../cpProvisioning";
import type { FileReloadManager } from "../../FileReloadManager";
import { attachScenarioFile, detachScenarioFile } from "../scenarioDefinitions";
import { facadeScenarioReport } from "../../../suite/scenarioReportJunit";
import type { RegistryChargePointService } from "../../RegistryChargePointService";
import { handled, type FacadeDispatchResult } from "./shared";

/** Facade RPCs: scenario catalogue and run control. Moved verbatim from facadeCpCommands.ts. */
type ScenarioCall = Extract<
  RpcCall,
  {
    method:
      | "list_scenario_templates"
      | "load_scenario_template"
      | "load_scenario"
      | "list_scenarios"
      | "run_scenario"
      | "scenario_status"
      | "scenario_report"
      | "get_scenario"
      | "stop_scenario"
      | "scenario_reset"
      | "step_scenario"
      | "extend_scenario_wait"
      | "retry_scenario_wait"
      | "continue_scenario_wait"
      | "stop_all_scenarios"
      | "remove_scenario"
      | "run_scenario_file"
      | "run_scenario_template";
  }
>;

/**
 * Issue #214: advisory (warning-only) schema check for a scenario value
 * received over the `load_scenario` RPC. Never throws and never blocks
 * loading — a schema mismatch is logged and the caller proceeds exactly as
 * it would have before this check existed.
 */
function warnOnScenarioSchemaMismatch(source: string, value: unknown): void {
  const result = validateScenarioSchema(value);
  if (!result.valid) {
    console.warn(
      `[socketServer] "${source}" does not match packages/core/schema/scenario.schema.json (loading anyway): ${result.errors.slice(0, 5).join("; ")}`,
    );
  }
}

export interface ScenarioDispatchContext {
  /** Null unless the daemon runs with `--watch` (#314). */
  readonly fileReload: FileReloadManager | null;
  /** The `--state-db`, when there is one. Separate from `fileReload` on
   *  purpose: a `watched_scenario_files` row is a fact about stored state, so
   *  invalidating it must not depend on this daemon happening to watch (#314). */
  readonly database: Database | null;
}

export async function dispatchScenarioCommand(
  chargePointService: RegistryChargePointService,
  call: ScenarioCall,
  id: string,
  ctx: ScenarioDispatchContext,
): Promise<FacadeDispatchResult> {
  const { fileReload, database } = ctx;
  switch (call.method) {
    case "list_scenario_templates": {
      await requireChargePointSnapshot(chargePointService, id);
      return handled(
        await runFacadeOperation(() =>
          chargePointService.getScenarioTemplates(),
        ),
      );
    }
    case "load_scenario_template": {
      const { params } = call;
      return handled(
        await runFacadeOperation(() =>
          chargePointService.loadScenarioTemplate(
            id,
            params.templateId,
            params.connector,
            params.evSettings as Partial<EVSettings> | undefined,
          ),
        ),
      );
    }
    case "load_scenario": {
      const { params } = call;
      const connectorId = params.connector;
      if (typeof params.file === "string") {
        // Kept, not re-read: the reload baseline has to be the bytes this
        // definition came from, or a write between here and the watch starting
        // is recorded as already-seen and never applied (#314).
        const loadedText = fs.readFileSync(params.file, "utf-8");
        const parsed: unknown = JSON.parse(loadedText);
        if (!isScenarioDefinitionShape(parsed)) {
          throw new RpcFailure("invalid_params", "");
        }
        warnOnScenarioSchemaMismatch(params.file, parsed);
        const loaded = await runFacadeOperation(() =>
          chargePointService.loadScenario(id, connectorId, parsed),
        );
        // #314: a scenario loaded *from a path* is watchable; the inline
        // `params.scenario` branch below has no file behind it and is not.
        attachScenarioFile(fileReload, database, {
          filePath: params.file,
          cpId: id,
          connectorId,
          scenarioId: loaded.scenarioId,
          loadedText,
        });
        return handled(loaded);
      }
      if (params.scenario) {
        warnOnScenarioSchemaMismatch(
          "load_scenario params.scenario",
          params.scenario,
        );
        const loaded = await runFacadeOperation(() =>
          chargePointService.loadScenario(
            id,
            connectorId,
            params.scenario as unknown as ScenarioDefinition,
          ),
        );
        // #314: an inline definition replaces whatever was under this id, file
        // or not. Leaving an earlier `load_scenario { file }` watch in place
        // would let the next edit of that file overwrite the definition the
        // operator just installed by hand — and leaving its persisted row in
        // place would let a later `--watch` restart do the same, which is why
        // that goes whether or not this daemon is watching anything.
        detachScenarioFile(
          fileReload,
          database,
          id,
          connectorId,
          loaded.scenarioId,
        );
        return handled(loaded);
      }
      throw new Error("Either 'file' or 'scenario' parameter is required");
    }
    case "list_scenarios": {
      const { params } = call;
      return handled(
        await runFacadeOperation(() =>
          chargePointService.listScenarios(id, params.connector),
        ),
      );
    }
    case "run_scenario": {
      const { params } = call;
      const { strict, awaitArmed } = params;
      await runFacadeOperation(() =>
        chargePointService.runScenario(
          id,
          params.connector,
          params.scenarioId,
          strict !== undefined || awaitArmed !== undefined
            ? { strict, awaitArmed }
            : undefined,
        ),
      );
      return handled(undefined);
    }
    case "scenario_status": {
      const { params } = call;
      return handled(
        await runFacadeOperation(() =>
          chargePointService.getScenarioStatus(
            id,
            params.connector,
            params.scenarioId,
          ),
        ),
      );
    }
    case "scenario_report":
      return handled(
        await runFacadeOperation(() =>
          facadeScenarioReport(chargePointService, id, call.params),
        ),
      );
    case "get_scenario": {
      const { params } = call;
      return handled(
        await runFacadeOperation(() =>
          chargePointService.getScenario(
            id,
            params.connector,
            params.scenarioId,
          ),
        ),
      );
    }
    case "stop_scenario": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.stopScenario(
          id,
          params.connector,
          params.scenarioId,
        ),
      );
      return handled(undefined);
    }
    case "scenario_reset": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.resetScenario(
          id,
          params.connector,
          params.scenarioId,
        ),
      );
      return handled(undefined);
    }
    case "step_scenario": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.stepScenario(
          id,
          params.connector,
          params.scenarioId,
          params.force === true,
        ),
      );
      return handled(undefined);
    }
    case "extend_scenario_wait": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.extendScenarioWait(
          id,
          params.connector,
          params.scenarioId,
          params.seconds,
        ),
      );
      return handled(undefined);
    }
    case "retry_scenario_wait": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.retryScenarioWait(
          id,
          params.connector,
          params.scenarioId,
        ),
      );
      return handled(undefined);
    }
    case "continue_scenario_wait": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.continueScenarioWait(
          id,
          params.connector,
          params.scenarioId,
        ),
      );
      return handled(undefined);
    }
    case "stop_all_scenarios": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.stopAllScenarios(id, params.connector),
      );
      return handled(undefined);
    }
    case "remove_scenario": {
      const { params } = call;
      const connectorId = params.connector;
      const scenarioId = params.scenarioId;
      const before = await runFacadeOperation(() =>
        chargePointService.listScenarios(id, connectorId),
      );
      await runFacadeOperation(() =>
        chargePointService.removeScenario(id, connectorId, scenarioId),
      );
      const after = await chargePointService.listScenarios(id, connectorId);
      // #314: the file behind a removed scenario stops being watched, or the
      // next edit would re-create the scenario that was just deleted. The
      // persisted row goes unconditionally — it is a fact about stored state,
      // not about `--watch`, and a daemon running without the flag would
      // otherwise leave it for a later watched restart to reattach.
      detachScenarioFile(fileReload, database, id, connectorId, scenarioId);
      return handled({
        removed:
          before.some((scenario) => scenario.scenarioId === scenarioId) &&
          !after.some((scenario) => scenario.scenarioId === scenarioId),
      });
    }
    case "run_scenario_file": {
      const { params } = call;
      const filePath = params.file;
      const connectorId = params.connector;
      let loadedText: string | undefined;
      const started = await runFacadeOperation(() =>
        chargePointService.runScenarioFile(id, filePath, {
          connectorId,
          strict: params.strict,
          onSourceText: (text) => {
            loadedText = text;
          },
        }),
      );
      attachScenarioFile(fileReload, database, {
        filePath,
        cpId: id,
        connectorId,
        scenarioId: started.scenarioId,
        loadedText,
      });
      return handled(started);
    }
    case "run_scenario_template": {
      const { params } = call;
      const { once, maxDurationSeconds } = params;
      return handled(
        await runFacadeOperation(() =>
          chargePointService.runScenarioTemplate(id, params.templateId, {
            connectorId: params.connector,
            evSettings: params.evSettings as Partial<EVSettings> | undefined,
            strict: params.strict,
            ...stripUndefined({ once, maxDurationSeconds }),
          }),
        ),
      );
    }
    default:
      return { handled: false };
  }
}
