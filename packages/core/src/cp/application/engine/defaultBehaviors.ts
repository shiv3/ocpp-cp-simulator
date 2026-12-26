import type {
  Behavior,
  CallBehavior,
} from "@ocpp-cp-simulator/contracts/behavior";
import type { StationHandlers } from "../../domain/engine/ChargePointEngine";
import { csmsActionAliases } from "../../domain/types/csmsActionNames";
import { STATION_HANDLER_ACTIONS } from "./behaviors/defaultActions";

/** A default behavior's answer to one action. */
export interface DefaultCall {
  readonly behavior: Behavior;
  readonly call: CallBehavior;
}

/**
 * The behaviors that answer when no user behavior does, and the station's own
 * handlers (#1631) that an `extend` handler can wrap. Owned by the engine,
 * read by the call runner and the behavior lifecycle.
 */
export class DefaultBehaviors {
  /** The default behavior answering each action. */
  readonly byAction = new Map<string, DefaultCall>();
  /** The default behaviors by id (`byAction` is keyed by action). */
  readonly byId = new Map<string, Behavior>();
  private stationHandlers: StationHandlers | null = null;

  /** Add `behavior`, and every action its `onCall` answers, to the table. */
  add(behavior: Behavior): void {
    this.byId.set(behavior.id, behavior);
    for (const [action, call] of Object.entries(behavior.onCall ?? {})) {
      this.byAction.set(action, { behavior, call });
    }
  }

  /** Does a default behavior answer `action`? */
  has(action: string): boolean {
    return this.byAction.has(action);
  }

  /** Does a default behavior or the station's own handler answer `action`
   *  or one of its spellings? */
  hasFor(action: string): boolean {
    return csmsActionAliases(action).some(
      (name) => this.byAction.has(name) || STATION_HANDLER_ACTIONS.has(name),
    );
  }

  setStationHandlers(handlers: StationHandlers | null): void {
    this.stationHandlers = handlers;
  }

  runStationHandler(action: string, payload: unknown) {
    if (!this.stationHandlers) throw new Error(`No handler for ${action}`);
    return this.stationHandlers.run(action, payload);
  }
}
