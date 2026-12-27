import type { ChargePointEngine } from "../engine/ChargePointEngine";

/**
 * One lifecycle timing of the station (#1153), in ms: a param of the
 * `default.lifecycle` behavior, read when the step happens so a scenario's
 * `useBehavior` layer applies to the steps inside its run. Anything that is not
 * a positive finite number (no engine yet, a stale layer) is 0, which adds no
 * wait.
 */
export function lifecycleDelayMs(
  engine: Pick<ChargePointEngine, "effectiveParams"> | undefined,
  name: "rebootDelayMs" | "queueResumeDelayMs",
): number {
  if (!engine) return 0;
  try {
    const value = engine.effectiveParams("default.lifecycle")[name];
    return typeof value === "number" && Number.isFinite(value) && value > 0
      ? value
      : 0;
  } catch {
    return 0;
  }
}

/**
 * A yes/no lifecycle param of `default.lifecycle`, read when the step happens
 * (see {@link lifecycleDelayMs}). Anything but `true` is false, the default of
 * every flag.
 */
export function lifecycleFlag(
  engine: Pick<ChargePointEngine, "effectiveParams"> | undefined,
  name: "sendBeforeBootAnswer" | "retryBootAfterPending",
): boolean {
  if (!engine) return false;
  try {
    return engine.effectiveParams("default.lifecycle")[name] === true;
  } catch {
    return false;
  }
}
