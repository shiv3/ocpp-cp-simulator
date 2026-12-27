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
      sendBeforeBootAnswer: {
        type: "boolean",
        title: "Send before the first boot answer",
        description:
          "OCPP 2.x only. After a start, a reset or a power restore the station sends Authorize, StatusNotification, TransactionEvent and the like before the CSMS has answered its BootNotification, as some real stations do. Off (the default): nothing but the BootNotification goes out until the answer (B01.FR.08), and TransactionEvents wait in the offline queue",
      },
      retryBootAfterPending: {
        type: "boolean",
        title: "Retry the boot after Pending",
        description:
          "OCPP 1.6 only. A station answered Pending sends the BootNotification again once the answered interval has passed, as many real stations do. Off (the default): it waits for the CSMS (a TriggerMessage) and does not boot again by itself. OCPP 2.x always retries (B02.FR.07)",
      },
    },
  },
  defaults: {
    rebootDelayMs: 0,
    queueResumeDelayMs: 0,
    sendBeforeBootAnswer: false,
    retryBootAfterPending: false,
  },
};

export function lifecycleBehavior(): Behavior {
  return { api: 1, id: LIFECYCLE_BEHAVIOR_ID, params: LIFECYCLE_PARAMS };
}
