import { describeDefaultBehaviors } from "@ocpp-cp-simulator/core/cp/application/engine/behaviors/index";
import type { RuntimeSocketIoDeps } from "../socketServer";
import { runCpBatch, runCpBulk } from "../cpBulk";
import {
  RpcFailure,
  STATIONS_MAX,
  CP_BULK_WAIT_MS,
  type CpBulkResult,
  type CpScenarioRunResult,
  type CpListItem,
  type StoredLogsInfo,
  type Params,
} from "@ocpp-cp-simulator/contracts/index";
import {
  validateLayerConfig,
  type NetworkSimLayerConfig,
} from "@ocpp-cp-simulator/core/cp/infrastructure/transport/network-sim/config";
import { type EVSettings } from "@ocpp-cp-simulator/core/cp/domain/connector/EVSettings";
import { runFacadeOperation } from "./facadeErrors";
import { snapshotToRegistryCpWire } from "./wireSnapshot";
import { batchFailureReason } from "./cpProvisioning";
import { selectLogWindow } from "@ocpp-cp-simulator/core/cp/shared/window";
import type { RegistryChargePointService } from "../RegistryChargePointService";
import { storedLogsInfo } from "../registryStoredLogs";

export async function listCps(
  chargePointService: RegistryChargePointService,
  params: Params<"cp.list">,
): Promise<CpListItem[]> {
  // #470: the selector is applied before any status snapshot is built.
  return runFacadeOperation(async () =>
    (await chargePointService.listChargePoints(params.labels)).map(
      snapshotToRegistryCpWire,
    ),
  );
}

/**
 * `cp.bulk` (#470): one lifecycle action on every charge point a label
 * selector matches, each through the same facade call — and so the same error
 * classification — as the per-CP method of that name.
 */
export async function bulkCps(
  deps: RuntimeSocketIoDeps,
  { labels, action }: Params<"cp.bulk">,
): Promise<CpBulkResult> {
  const service = deps.chargePointService;
  const cpIds = service.selectChargePointIds(labels);
  // Refused before acting: nothing caps the registry, and a match the result
  // arrays cannot hold would fail result validation after every action ran.
  if (cpIds.length > STATIONS_MAX) {
    throw new RpcFailure(
      "invalid_params",
      `the selector matches ${cpIds.length} charge points, more than ${STATIONS_MAX}; narrow it`,
    );
  }
  // Each action is named after the facade method that runs it.
  return runCpBulk(
    cpIds,
    (cpId) => runFacadeOperation(() => service[action](cpId)),
    {
      waitMs: deps.cpBulkWaitMs ?? CP_BULK_WAIT_MS,
      failureReason: batchFailureReason,
    },
  );
}

/**
 * `cp.scenario.run` (#486): `run_scenario_template` on every charge point a
 * label selector matches, through the same facade call as the per-CP method.
 * Each entry reports the scenario id its charge point started, to follow with
 * `scenario_status` / `scenario.runs.list`. Selection, the refusal of too many
 * and the fan-out are `cp.bulk`'s.
 */
export async function runScenarioOnSelector(
  deps: RuntimeSocketIoDeps,
  params: Params<"cp.scenario.run">,
): Promise<CpScenarioRunResult> {
  const service = deps.chargePointService;
  const cpIds = service.selectChargePointIds(params.labels);
  if (cpIds.length > STATIONS_MAX) {
    throw new RpcFailure(
      "invalid_params",
      `the selector matches ${cpIds.length} charge points, more than ${STATIONS_MAX}; narrow it`,
    );
  }
  const { once, maxDurationSeconds } = params;
  const batch = await runCpBatch(
    cpIds,
    (cpId) =>
      runFacadeOperation(() =>
        service.runScenarioTemplate(cpId, params.templateId, {
          connectorId: params.connector,
          evSettings: params.evSettings as Partial<EVSettings> | undefined,
          strict: params.strict,
          ...(once === undefined ? {} : { once }),
          ...(maxDurationSeconds === undefined ? {} : { maxDurationSeconds }),
        }),
      ),
    {
      waitMs: deps.cpBulkWaitMs ?? CP_BULK_WAIT_MS,
      failureReason: batchFailureReason,
    },
  );
  return {
    matched: batch.matched,
    started: batch.succeeded.map(({ cpId, value }) => ({
      cpId,
      scenarioId: value.scenarioId,
    })),
    failed: batch.failed,
  };
}

/**
 * `cp.network_sim.save` (#487): `network_sim.cp.save` on every charge point a
 * label selector matches. One-shot, like `cp.bulk`: the layer is written for
 * the charge points that match now and no rule is stored. A SOAP charge point
 * is not network-simulated, so it is reported in `failed` (`soap_unsupported`)
 * and nothing is persisted for it. An invalid config is refused for the whole
 * call before any charge point is touched.
 */
export async function saveNetworkSimOnSelector(
  deps: RuntimeSocketIoDeps,
  { labels, config }: Params<"cp.network_sim.save">,
): Promise<CpBulkResult> {
  const service = deps.chargePointService;
  const cpIds = service.selectChargePointIds(labels);
  if (cpIds.length > STATIONS_MAX) {
    throw new RpcFailure(
      "invalid_params",
      `the selector matches ${cpIds.length} charge points, more than ${STATIONS_MAX}; narrow it`,
    );
  }
  if (config !== null) {
    const checked = validateLayerConfig(config);
    if (!checked.ok) {
      throw new RpcFailure(
        "invalid_params",
        `Invalid network simulation config: ${checked.errors.join("; ")}`,
      );
    }
  }
  return runCpBulk(
    cpIds,
    (cpId) =>
      runFacadeOperation(async () => {
        const target = deps.registry.get(cpId);
        if (!target) {
          throw new RpcFailure("not_found", `cpId not found: ${cpId}`);
        }
        if (target.isSoapChargePoint()) {
          throw new RpcFailure(
            "invalid_params",
            "soap_unsupported: network simulation applies to WebSocket charge points only",
          );
        }
        await service.saveNetworkSimCp(
          cpId,
          config as NetworkSimLayerConfig | null,
        );
      }),
    {
      waitMs: deps.cpBulkWaitMs ?? CP_BULK_WAIT_MS,
      failureReason: batchFailureReason,
    },
  );
}

export async function deleteCp(
  deps: RuntimeSocketIoDeps,
  { cpId, stopTransactions, reason }: Params<"cp.delete">,
): Promise<{ ok: true }> {
  await runFacadeOperation(() =>
    stopTransactions === true
      ? deps.chargePointService.stopTransactionsThenClose(
          cpId,
          "remove",
          reason,
        )
      : deps.chargePointService.removeChargePoint(cpId),
  );
  return { ok: true };
}

export async function getLogs(
  deps: RuntimeSocketIoDeps,
  params: Params<"logs.get">,
): Promise<ReadonlyArray<unknown>> {
  const entries = await runFacadeOperation(() =>
    deps.chargePointService.listStoredLogs(params.cpId),
  );
  // `limit` selects the NEWEST n (see selectLogWindow). It used to take the
  // oldest n, which made the parameter useless on a long-running charge point:
  // no limit could reach recent activity.
  return selectLogWindow(entries, {
    limit: params.limit,
    offset: params.offset,
    order: params.order ?? "asc",
  });
}

/** `logs.info`: what is missing before the first line of `logs.get`. */
export function getLogsInfo(
  { registry, database }: RuntimeSocketIoDeps,
  { cpId }: Params<"logs.info">,
): StoredLogsInfo {
  return storedLogsInfo(registry, database ?? null, cpId);
}

export async function clearLogs(
  deps: RuntimeSocketIoDeps,
  { cpId }: Params<"logs.clear">,
): Promise<{ ok: true }> {
  await runFacadeOperation(() => deps.chargePointService.clearStoredLogs(cpId));
  return { ok: true };
}

export async function resetState(
  deps: RuntimeSocketIoDeps,
): Promise<{ ok: true }> {
  await runFacadeOperation(() => deps.chargePointService.resetAllState());
  // The table is truncated with the others; without --state-db the profiles
  // live in the repository's memory, which only the repository can empty.
  deps.vehicleProfiles.clear();
  deps.registryEvents?.emitReset();
  return { ok: true };
}

/** `behavior.list`: what is loaded, what is being watched, the built-ins. */
export function listBehaviors(deps: RuntimeSocketIoDeps) {
  return {
    behaviors: deps.registry.library.describe(),
    watching: deps.registry.library.watching,
    defaults: describeDefaultBehaviors(),
  };
}
