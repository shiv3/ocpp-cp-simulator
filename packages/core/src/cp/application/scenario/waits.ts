import { deriveExpectation } from "./ScenarioExpectations";
import { timeoutStep } from "../../../scenario/scenarioGraph";
import { cancelIfCancellable } from "./cancellable";
import { WaitControl, type WaitSignal } from "./WaitControl";
import type { Flow, NodeRunContext } from "./nodes/context";
import type { BranchScope } from "./branchScope";
import type { TimerHandle } from "../../shared/clock";

/**
 * Park on a trigger wait (#240). The executor owns the node's timeout
 * through a {@link WaitControl} instead of the runtime, so an operator can
 * extend it, retry the wait (withdraw it and arm it again with the full
 * timeout) or continue past it without the awaited event. Resolves with
 * the awaited answer, or null when there is none (continued, force-skipped
 * or stopped). Timeout-bearing waits also surface 100ms remaining-time
 * progress events.
 *
 * When the timeout expires the run fails with the timeout error, unless
 * the node has a timeout edge (schema 1.8, `timeoutStep`): then the wait
 * resolves with null like a continued one (nothing is captured) and
 * `flow.timeoutTarget` sends the branch along that edge.
 */
export async function runTriggerWait<T>(
  ctx: NodeRunContext,
  nodeId: string,
  flow: Flow,
  timeoutSeconds: number | undefined,
  timeoutMessage: (seconds: number) => string,
  startWait: () => Promise<T>,
): Promise<{ value: T } | null> {
  // SCN-20: absent or 0 waits forever; a negative or non-numeric timeout is
  // a mistake, not "forever", so it fails the node instead of parking it.
  const rawTimeout: unknown = timeoutSeconds;
  if (
    rawTimeout !== undefined &&
    rawTimeout !== null &&
    (typeof rawTimeout !== "number" ||
      !Number.isFinite(rawTimeout) ||
      rawTimeout < 0)
  ) {
    throw new Error(
      `${nodeId}: timeout must be a number of at least 0 seconds, got ${JSON.stringify(rawTimeout)}`,
    );
  }
  const timeoutMs = Math.max(0, timeoutSeconds || 0) * 1000;
  const node = ctx.scenario.nodes.find((n) => n.id === nodeId);
  const expectation = node
    ? deriveExpectation(node, ctx.scenario.targetId)
    : null;
  const program = ctx.program();
  const programNode = program.nodesById.get(nodeId);
  const onTimeout = programNode ? timeoutStep(program, programNode) : null;

  for (;;) {
    const startedAt = ctx.clock.now();
    const control = new WaitControl(
      timeoutMs,
      (seconds) => new Error(timeoutMessage(seconds)),
      ctx.clock,
    );
    ctx.parkedWaits.push({ nodeId, control, expectation, startedAt });
    const stopProgress = reportWaitProgress(ctx, nodeId, control);
    let waitPromise: Promise<T> | undefined;
    // Only this attempt's own answer is returned: a withdrawn attempt that
    // answers late (e.g. with a stale RemoteStart tag) never reaches the run.
    let answer = null as { value: T } | null;
    let timeoutError: unknown = null;
    let outcome: WaitSignal | "settled" | "timedOut";
    try {
      waitPromise = startWait();
      // SCN-16: publish "waiting" only once the listener is attached, so a
      // caller released by it (run_scenario's awaitArmed) cannot send its
      // call into the gap between the state and the listener.
      ctx.notifyStateChange();
      outcome = await Promise.race([
        ctx
          .waitWithOptionalForceSkip(
            waitPromise.then((value) => {
              answer = { value };
            }),
            flow.scope,
          )
          .then(() => "settled" as const),
        // Without a timeout edge the expiry rejects and fails the run.
        onTimeout
          ? control.expired.catch((error: unknown) => {
              timeoutError = error;
              return "timedOut" as const;
            })
          : control.expired,
        control.signal,
      ]);
    } finally {
      if (waitPromise) cancelIfCancellable(waitPromise);
      control.dispose();
      stopProgress();
      ctx.unpark(control);
      ctx.notifyStateChange();
    }

    // A cancelled branch (schema 1.9) captures nothing.
    if (flow.scope.cancelled) return null;
    if (outcome === "settled") return answer;
    if (outcome === "timedOut" && onTimeout && !ctx.aborted) {
      const reason =
        timeoutError instanceof Error
          ? timeoutError.message
          : String(timeoutError);
      ctx.callbacks.log?.(
        `[${ctx.scenario.name}] ${reason}; "${
          node?.data?.label || nodeId
        }" goes on along its timeout edge to "${
          onTimeout.target.data?.label || onTimeout.target.id
        }"`,
        "info",
      );
      flow.timeoutTarget = onTimeout.target;
      return null;
    }
    if (outcome === "continue" || ctx.aborted) return null;
  }
}

/** Emit the 100ms remaining-time progress of a timeout-bearing wait;
 *  returns the function that stops it. */
function reportWaitProgress(
  ctx: NodeRunContext,
  nodeId: string,
  control: WaitControl,
): () => void {
  if (control.deadlineAt === null) return () => {};

  const progressInterval = ctx.clock.setInterval(() => {
    const remaining = (control.remainingMs() ?? 0) / 1000;
    const total = control.totalSeconds;
    ctx.callbacks.onNodeProgress?.(nodeId, remaining, total);
    const progressData = {
      scenarioId: ctx.scenario.id,
      nodeId,
      remaining,
      total,
    };
    ctx.eventEmitter?.emit("nodeProgress", progressData); // Backward compatibility
    ctx.eventEmitter?.emit("node.progress", progressData); // Hierarchical event
    if (remaining <= 0) ctx.clock.clearInterval(progressInterval);
  }, 100);

  return () => {
    ctx.clock.clearInterval(progressInterval);
    const total = control.totalSeconds;
    ctx.callbacks.onNodeProgress?.(nodeId, 0, total);
    ctx.eventEmitter?.emit("nodeProgress", {
      scenarioId: ctx.scenario.id,
      nodeId,
      remaining: 0,
      total,
    });
  };
}

export async function waitWithProgress(
  ctx: NodeRunContext,
  nodeId: string,
  totalSeconds: number,
  scope: BranchScope,
): Promise<void> {
  if (ctx.callbacks.onDelay) {
    const delay = ctx.callbacks.onDelay(totalSeconds);
    try {
      await ctx.waitWithOptionalForceSkip(delay, scope);
    } finally {
      cancelIfCancellable(delay);
    }
    return;
  }

  const updateInterval = 100; // Update progress every 100ms
  let elapsed = 0;

  const progressInterval = ctx.clock.setInterval(() => {
    elapsed += updateInterval / 1000;
    const remaining = Math.max(0, totalSeconds - elapsed);

    if (ctx.callbacks.onNodeProgress) {
      ctx.callbacks.onNodeProgress(nodeId, remaining, totalSeconds);
    }

    // Emit node progress events
    const progressData = {
      scenarioId: ctx.scenario.id,
      nodeId,
      remaining,
      total: totalSeconds,
    };
    ctx.eventEmitter?.emit("nodeProgress", progressData); // Backward compatibility
    ctx.eventEmitter?.emit("node.progress", progressData); // Hierarchical event

    if (remaining <= 0) {
      ctx.clock.clearInterval(progressInterval);
    }
  }, updateInterval);

  try {
    await ctx.waitWithOptionalForceSkip(
      ctx.sleep(totalSeconds * 1000, scope),
      scope,
    );
  } finally {
    ctx.clock.clearInterval(progressInterval);

    // Final progress update
    if (ctx.callbacks.onNodeProgress) {
      ctx.callbacks.onNodeProgress(nodeId, 0, totalSeconds);
    }

    // Emit final progress events
    const finalProgressData = {
      scenarioId: ctx.scenario.id,
      nodeId,
      remaining: 0,
      total: totalSeconds,
    };
    ctx.eventEmitter?.emit("nodeProgress", finalProgressData); // Backward compatibility
    ctx.eventEmitter?.emit("node.progress", finalProgressData); // Hierarchical event
  }
}

/**
 * Wait if execution is paused
 */
export async function waitIfPaused(
  ctx: NodeRunContext,
  scope: BranchScope,
): Promise<void> {
  // `sleep` resolves at once after an abort: without the `aborted` check a
  // run cut while paused would spin here on resolved promises forever.
  while (ctx.stateName() === "paused" && !scope.cancelled && !ctx.aborted) {
    await sleep(ctx, 100, scope);
  }
}

/**
 * Wait for step command
 */
export async function waitForStep(
  ctx: NodeRunContext,
  scope: BranchScope,
): Promise<void> {
  const stateName = ctx.stateName();
  if (stateName !== "stepping") return;

  if (ctx.pendingSteps > 0) {
    ctx.pendingSteps -= 1;
    ctx.sendStep();
    return;
  }

  let localResolve: () => void = () => {};
  const stepPromise = new Promise<void>((resolve) => {
    localResolve = () => resolve();
  });
  ctx.stepWaiters.push(localResolve);

  try {
    await Promise.race([stepPromise, scope.ended]);
  } finally {
    removeWaiter(ctx.stepWaiters, localResolve);
  }
}

export async function waitWithOptionalForceSkip(
  ctx: NodeRunContext,
  waitPromise: Promise<unknown>,
  scope: BranchScope,
): Promise<void> {
  const stateName = ctx.stateName();
  if (stateName !== "stepping") {
    await Promise.race([waitPromise, scope.ended]);
    return;
  }

  let localResolve: () => void = () => {};
  const forcePromise = new Promise<void>((resolve) => {
    localResolve = () => resolve();
  });
  ctx.forceSkipWaiters.push(localResolve);

  try {
    await Promise.race([waitPromise, forcePromise, scope.ended]);
  } finally {
    removeWaiter(ctx.forceSkipWaiters, localResolve);
  }
}

/** Drops `waiter` from `waiters` if a step or skip did not take it yet. */
function removeWaiter(waiters: Array<() => void>, waiter: () => void): void {
  const index = waiters.indexOf(waiter);
  if (index >= 0) waiters.splice(index, 1);
}

/**
 * Sleep utility
 */
export function sleep(
  ctx: NodeRunContext,
  ms: number,
  scope: BranchScope,
): Promise<void> {
  if (ctx.aborted || scope.cancelled) {
    return Promise.resolve();
  }
  let handle: TimerHandle | null = null;
  const timer = new Promise<void>((resolve) => {
    handle = ctx.clock.setTimeout(() => {
      handle = null;
      resolve();
    }, ms);
  });
  return Promise.race([timer, scope.ended]).finally(() => {
    // A stopped or cancelled branch leaves no live timer behind.
    if (handle !== null) ctx.clock.clearTimeout(handle);
  });
}
