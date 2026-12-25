/**
 * Schema 1.16: the station-verb nodes. Each is one control-plane operation
 * the station already has, run from inside the scenario:
 *
 * | node           | operation                                   | returns when            |
 * | -------------- | ------------------------------------------- | ----------------------- |
 * | `evReady`      | `ev_ready`                                  | the state is recorded   |
 * | `presentToken` | `authorize` (Authorize.req)                 | the request is queued   |
 * | `powerCycle`   | `power.loss` with `restoreAfterMs`          | the power is off        |
 * | `networkFault` | `network_sim.disconnect.trigger`            | the rule has fired      |
 * | `modem`        | `modem.command`                             | the command is applied  |
 * | `setVehicle`   | `set_ev_settings` (the run's evSettings)    | the settings are merged |
 *
 * None of them waits for more than its operation does: follow a
 * `powerCycle` or a `networkFault` `trigger` with a `connectionTrigger`.
 * The data is checked with the operation's own schema
 * (`scenario/stationVerbData.ts`); a host that does not offer the operation
 * fails the run naming the node type.
 */
import type {
  EvReadyNodeData,
  ModemNodeData,
  NetworkFaultNodeData,
  PowerCycleNodeData,
  PresentTokenNodeData,
  SetVehicleNodeData,
} from "../ScenarioTypes";
import { stationVerbDataErrors } from "../../../../scenario/stationVerbData";
import type { NodeRunContext } from "./context";

function checked(type: string, data: unknown): void {
  const errors = stationVerbDataErrors(type, data);
  if (errors.length > 0) throw new Error(errors.join("; "));
}

const unavailable = (type: string, what: string): Error =>
  new Error(`${type}: this station cannot ${what} from a scenario`);

const reason = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

export function executeEvReady(
  ctx: NodeRunContext,
  data: EvReadyNodeData,
): void {
  checked("evReady", data);
  if (!ctx.callbacks.onSetEvReady)
    throw unavailable("evReady", "set the EV ready state");
  try {
    ctx.callbacks.onSetEvReady(data.ready);
  } catch (err) {
    throw new Error(`evReady: ${reason(err)}`, { cause: err });
  }
  ctx.callbacks.log?.(`EV ${data.ready ? "ready" : "not ready"}`, "info");
}

export function executePresentToken(
  ctx: NodeRunContext,
  data: PresentTokenNodeData,
): void {
  checked("presentToken", data);
  if (!ctx.callbacks.onPresentToken)
    throw unavailable("presentToken", "present an id token");
  try {
    ctx.callbacks.onPresentToken(data.tagId, data.idTokenType);
  } catch (err) {
    throw new Error(`presentToken: ${reason(err)}`, { cause: err });
  }
  ctx.callbacks.log?.(`Id token presented: ${data.tagId}`, "info");
}

export function executePowerCycle(
  ctx: NodeRunContext,
  data: PowerCycleNodeData,
): void {
  checked("powerCycle", data);
  if (!ctx.callbacks.onPowerCycle)
    throw unavailable("powerCycle", "lose power");
  try {
    ctx.callbacks.onPowerCycle({
      restoreAfterMs: data.restoreAfterMs,
      ...(data.transactions === undefined
        ? {}
        : { transactions: data.transactions }),
      ...(data.txResumptionTimeoutSeconds === undefined
        ? {}
        : { txResumptionTimeoutSeconds: data.txResumptionTimeoutSeconds }),
    });
  } catch (err) {
    // PowerStateError codes: unsupported_transport (OCPP-S),
    // already_powered_off.
    throw new Error(`powerCycle: ${reason(err)}`, { cause: err });
  }
  ctx.callbacks.log?.(
    `Power lost; it returns after ${data.restoreAfterMs} ms`,
    "info",
  );
}

export function executeNetworkFault(
  ctx: NodeRunContext,
  data: NetworkFaultNodeData,
): void {
  checked("networkFault", data);
  if (!ctx.callbacks.onTriggerNetworkFault) {
    throw unavailable("networkFault", "trigger a network simulation rule");
  }
  const result = ctx.callbacks.onTriggerNetworkFault(data.ruleId);
  if (!result.ok) {
    throw new Error(`networkFault: rule ${data.ruleId}: ${result.error}`);
  }
  ctx.callbacks.log?.(`Network rule ${data.ruleId} triggered`, "info");
}

export function executeModem(ctx: NodeRunContext, data: ModemNodeData): void {
  checked("modem", data);
  if (!ctx.callbacks.onModemCommand)
    throw unavailable("modem", "command a modem");
  let result: { ok: true } | { ok: false; error: string };
  try {
    result = ctx.callbacks.onModemCommand({
      command: data.command,
      ...(data.sim === undefined ? {} : { sim: data.sim }),
      ...(data.networkInterface === undefined
        ? {}
        : { networkInterface: data.networkInterface }),
      ...(data.reporting === undefined ? {} : { reporting: data.reporting }),
    });
  } catch (err) {
    throw new Error(`modem ${data.command}: ${reason(err)}`, { cause: err });
  }
  if (!result.ok) throw new Error(`modem ${data.command}: ${result.error}`);
  ctx.callbacks.log?.(`Modem: ${data.command}`, "info");
}

export async function executeSetVehicle(
  ctx: NodeRunContext,
  data: SetVehicleNodeData,
): Promise<void> {
  checked("setVehicle", data);
  if (!ctx.callbacks.onSetEVSettings)
    throw unavailable("setVehicle", "change the vehicle");
  try {
    await ctx.callbacks.onSetEVSettings(data.settings);
  } catch (err) {
    throw new Error(`setVehicle: ${reason(err)}`, { cause: err });
  }
  ctx.callbacks.log?.(
    `Vehicle settings: ${Object.keys(data.settings).join(", ")}`,
    "info",
  );
}
