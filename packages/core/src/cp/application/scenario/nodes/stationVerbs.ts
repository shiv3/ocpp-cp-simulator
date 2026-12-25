/**
 * Schema 1.16: the station-verb nodes. Each is one control-plane operation
 * the station already has, run from inside the scenario:
 *
 * | node           | operation                                   | returns when            |
 * | -------------- | ------------------------------------------- | ----------------------- |
 * | `evReady`      | `ev_ready`                                  | the state is recorded   |
 * | `presentToken` | `authorize` (Authorize.req)                 | the request is queued   |
 * | `powerCycle`   | `power.loss` with `restoreAfterMs`          | the power is off        |
 * | `setVehicle`   | `set_ev_settings` (the run's evSettings)    | the settings are merged |
 *
 * None of them waits for more than its operation does: follow a
 * `powerCycle` with a `connectionTrigger`.
 * The data is checked with the operation's own schema
 * (`scenario/stationVerbData.ts`); a host that does not offer the operation
 * fails the run naming the node type.
 */
import type {
  EvReadyNodeData,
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
