import type {
  Behavior,
  BehaviorParams,
} from "@ocpp-cp-simulator/contracts/behavior";

/**
 * The lifecycle timings of the station (#1153). The behavior answers no CALL:
 * it is the place the knobs live, so they follow the same rules as every other
 * param (schema, `--behavior-params`, `cp.behaviors.set`, `useBehavior`).
 * The station reads them through `engine.effectiveParams("default.lifecycle")`
 * at the moment the lifecycle step happens. Both default to 0, which adds no
 * wait and no turn: the traffic is the one the station always had.
 */
export const LIFECYCLE_BEHAVIOR_ID = "default.lifecycle";

export const LIFECYCLE_PARAMS: BehaviorParams = {
  schema: {
    type: "object",
    properties: {
      rebootDelayMs: {
        type: "integer",
        minimum: 0,
        maximum: 3_600_000,
        title: "Reboot delay (ms)",
        description:
          "Time the station takes to shut down after a Reset stopped its transactions, before the BootNotification (or the reconnect of a Hard reset). A power loss in between cancels the reboot",
      },
      queueResumeDelayMs: {
        type: "integer",
        minimum: 0,
        maximum: 3_600_000,
        title: "Queue resume delay (ms)",
        description:
          "Wait after an Accepted BootNotification before the messages queued while the station could not send are flushed",
      },
    },
  },
  defaults: { rebootDelayMs: 0, queueResumeDelayMs: 0 },
};

export function lifecycleBehavior(): Behavior {
  return { api: 1, id: LIFECYCLE_BEHAVIOR_ID, params: LIFECYCLE_PARAMS };
}
