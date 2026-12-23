import { STOP_REASONS } from "@ocpp-cp-simulator/core/cp/domain/connector/Transaction";
import { optionalBoolean, optionalEnum } from "./jsonModeParams";
import type {
  DisconnectCommandOptions,
  ScenarioStartOptions,
} from "./singleCpCommandExtras";

/**
 * The optional CP-command parameters the daemon takes and JSON Lines used to
 * drop: `disconnect`'s STOP_ON_CLOSE and `run_scenario`'s strict /
 * awaitArmed. Absent keys stay absent, so an old command calls as before.
 */

export function disconnectOptions(
  params: Record<string, unknown>,
): DisconnectCommandOptions | undefined {
  const stopTransactions = optionalBoolean(params, "stopTransactions");
  const reason = optionalEnum(params, "reason", STOP_REASONS);
  if (stopTransactions === undefined && reason === undefined) return undefined;
  return { stopTransactions, reason };
}

export function scenarioStartOptions(
  params: Record<string, unknown>,
  keys: readonly ("strict" | "awaitArmed")[] = ["strict", "awaitArmed"],
): ScenarioStartOptions | undefined {
  const options: { strict?: boolean; awaitArmed?: boolean } = {};
  for (const key of keys) {
    const value = optionalBoolean(params, key);
    if (value !== undefined) options[key] = value;
  }
  return Object.keys(options).length === 0 ? undefined : options;
}
