/**
 * The command options JSON Lines and the daemon RPC both take (SPEC-01), and
 * how each single-charge-point target applies them: the options a client
 * interface does not declare reach the daemon-side service here.
 */
import type { StopReason } from "@ocpp-cp-simulator/contracts/transactionVocabulary";
import type { ChargePointService } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";
import type { CLIChargePointService } from "./service";

/** The options `disconnect` takes on every surface. */
export interface DisconnectCommandOptions {
  readonly stopTransactions?: boolean;
  readonly reason?: StopReason;
}

/** The daemon-side service's stop-then-close (`disconnect` with
 *  `stopTransactions`). */
interface StopThenClose {
  stopTransactionsThenClose(
    id: string,
    close: "disconnect",
    reason?: StopReason,
  ): Promise<void>;
}

/** The per-run options `run_scenario` takes on every surface. */
export interface RunScenarioCommandOptions {
  readonly strict?: boolean;
  readonly awaitArmed?: boolean;
}

/** The daemon-side services that can draw an idTag from a pool (#299). */
interface IdTagResolver {
  resolveIdTag(id: string, tagId?: string, connectorId?: number): string;
}

/** `tagId`, or one drawn from the pool; a service that cannot draw one needs
 *  the caller's. */
export function resolveFacadeTag(
  service: ChargePointService,
  cpId: string,
  tagId: string | undefined,
  connectorId?: number,
): string {
  if (tagId !== undefined) return tagId;
  const resolver = service as Partial<IdTagResolver>;
  if (typeof resolver.resolveIdTag !== "function") {
    throw new Error("Missing or invalid parameter: tagId (expected string)");
  }
  return resolver.resolveIdTag(cpId, undefined, connectorId);
}

/** `runScenario` of a daemon-side service, which takes the run options the
 *  client interface does not declare. */
type RunScenarioWithOptions = (
  id: string,
  connectorId: number,
  scenarioId: string,
  options?: RunScenarioCommandOptions,
) => Promise<void>;

/** The refusal of an option only a daemon-backed charge point can apply. */
export const needsDaemon = (command: string): Error =>
  new Error(
    `${command} with stopTransactions needs a daemon-backed charge point`,
  );

/** `disconnect` on a daemon-side service: stop the transactions first when
 *  asked, as the control plane does. */
export function facadeDisconnect(
  service: ChargePointService,
  cpId: string,
  options?: DisconnectCommandOptions,
): Promise<void> {
  if (options?.stopTransactions !== true) return service.disconnect(cpId);
  const stopper = service as Partial<StopThenClose>;
  if (typeof stopper.stopTransactionsThenClose !== "function") {
    throw needsDaemon("disconnect");
  }
  return stopper.stopTransactionsThenClose(cpId, "disconnect", options.reason);
}

/** `run_scenario` on a daemon-side service, with its run options. */
export function facadeRunScenario(
  service: ChargePointService,
  cpId: string,
  connectorId: number,
  scenarioId: string,
  options?: RunScenarioCommandOptions,
): Promise<void> {
  if (options === undefined) {
    return service.runScenario(cpId, connectorId, scenarioId);
  }
  const run = service.runScenario.bind(service) as RunScenarioWithOptions;
  return run(cpId, connectorId, scenarioId, options);
}

/** `run_scenario` on an in-process charge point: `strict` for the run,
 *  `awaitArmed` answers once it has armed or ended. */
export async function legacyRunScenario(
  service: CLIChargePointService,
  connectorId: number,
  scenarioId: string,
  options?: RunScenarioCommandOptions,
): Promise<void> {
  if (options?.strict === undefined) {
    service.runScenario(connectorId, scenarioId);
  } else {
    service.runScenario(connectorId, scenarioId, { strict: options.strict });
  }
  if (options?.awaitArmed) await service.waitForScenarioArmed(scenarioId);
}
