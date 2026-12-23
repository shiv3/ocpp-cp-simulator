import type { ChargePointService } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";
import type { StopReason } from "@ocpp-cp-simulator/core/cp/domain/connector/Transaction";

/** `disconnect`'s optional stop (contracts STOP_ON_CLOSE). */
export interface DisconnectCommandOptions {
  readonly stopTransactions?: boolean;
  readonly reason?: StopReason;
}

/** `run_scenario`'s options; `run_scenario_file` takes `strict` only. */
export interface ScenarioStartOptions {
  readonly strict?: boolean;
  readonly awaitArmed?: boolean;
}

/**
 * What the daemon's registry service adds to the port for the CP-command
 * parameters the port does not carry (#299 tag pool, `disconnect`'s
 * stopTransactions, `run_scenario`'s strict / awaitArmed). JSON Lines runs on
 * that service, so it honours them as the daemon facade does.
 */
interface RegistryCommandExtras {
  resolveIdTag(id: string, tagId?: string, connectorId?: number): string;
  stopTransactionsThenClose(
    id: string,
    close: "remove" | "disconnect",
    reason?: StopReason,
  ): Promise<void>;
  runScenario(
    id: string,
    connectorId: number,
    scenarioId: string,
    options?: ScenarioStartOptions,
  ): Promise<void>;
}

function registryExtra<K extends keyof RegistryCommandExtras>(
  service: ChargePointService,
  key: K,
  what: string,
): RegistryCommandExtras[K] {
  const fn = (service as unknown as Partial<RegistryCommandExtras>)[key];
  if (typeof fn !== "function") {
    throw new Error(`${what} needs a daemon-backed charge point`);
  }
  return (fn as (...args: never[]) => unknown).bind(
    service,
  ) as RegistryCommandExtras[K];
}

/** The tag a control-plane call presents: a missing one comes from the pool. */
export function facadeIdTag(
  service: ChargePointService,
  cpId: string,
  tagId: string | undefined,
  connectorId?: number,
): string {
  return (
    tagId ??
    registryExtra(service, "resolveIdTag", "a missing tagId")(
      cpId,
      undefined,
      connectorId,
    )
  );
}

export function facadeDisconnect(
  service: ChargePointService,
  cpId: string,
  options: DisconnectCommandOptions | undefined,
): Promise<void> {
  if (options?.stopTransactions !== true) return service.disconnect(cpId);
  return registryExtra(
    service,
    "stopTransactionsThenClose",
    "disconnect stopTransactions",
  )(cpId, "disconnect", options.reason);
}

export function facadeRunScenario(
  service: ChargePointService,
  cpId: string,
  connectorId: number,
  scenarioId: string,
  options: ScenarioStartOptions | undefined,
): Promise<void> {
  if (options?.strict === undefined && options?.awaitArmed === undefined) {
    return service.runScenario(cpId, connectorId, scenarioId);
  }
  return registryExtra(service, "runScenario", "run_scenario options")(
    cpId,
    connectorId,
    scenarioId,
    options,
  );
}
