import { partialMatchProblem } from "../../../../scenario/deepPartialMatch";
import type {
  CancelReservationNodeData,
  ConnectionTriggerNodeData,
  CsmsCallTriggerNodeData,
  RemoteStartTriggerNodeData,
  RemoteStopTriggerNodeData,
  ReservationTriggerNodeData,
  ReserveNowNodeData,
  StatusTriggerNodeData,
} from "../ScenarioTypes";
import type { IdTokenTypeName } from "../../../domain/connector/Transaction";
import { runTriggerWait } from "../waits";
import {
  connectorScopeOf,
  connectorScopeProblem,
  describeConnectorScope,
} from "../../../../scenario/connectorScope";
import { redactSensitiveText } from "../../../shared/redaction";
import type { CancellablePromise } from "../cancellable";
import {
  HOOK_STDERR_TAIL_MAX,
  type ScenarioHookResult,
} from "../ScenarioHooks";
import type { Flow, NodeRunContext } from "./context";

/**
 * Execute remote start trigger node with progress updates
 * Waits for RemoteStartTransaction request from central system
 * Captures the tagId for use by subsequent Transaction nodes
 */
export async function executeRemoteStartTrigger(
  ctx: NodeRunContext,
  nodeId: string,
  data: RemoteStartTriggerNodeData,
  flow: Flow,
): Promise<void> {
  const waitForRemoteStart = ctx.callbacks.onWaitForRemoteStart;
  if (!waitForRemoteStart) return;

  const answer = (
    await runTriggerWait(
      ctx,
      nodeId,
      flow,
      data.timeout,
      (seconds) => `Timeout waiting for remote start (${seconds}s)`,
      () =>
        armed(ctx, "remoteStartTrigger", data.hook, nodeId, () =>
          waitForRemoteStart(),
        ),
    )
  )?.value;
  // A cancelled branch (schema 1.9) leaves the run's capture alone.
  if (flow.scope.cancelled) return;
  // A wait continued past (#240) captures nothing, so the next Transaction
  // node falls back to its own tag.
  if (answer === undefined) {
    ctx.remoteStartTagId = null;
    ctx.remoteStartOptions = null;
  } else if (typeof answer === "string") {
    ctx.remoteStartTagId = answer;
    ctx.remoteStartOptions = { triggerReason: "RemoteStart" };
  } else {
    ctx.remoteStartTagId = answer.tagId;
    ctx.remoteStartOptions = {
      triggerReason: "RemoteStart",
      ...(answer.remoteStartId !== undefined
        ? { remoteStartId: answer.remoteStartId }
        : {}),
      // The type the CSMS sent; a Transaction node's own idTokenType wins
      // (executeTransaction spreads the node's value last).
      ...(answer.idTokenType !== undefined
        ? { idTokenType: answer.idTokenType }
        : {}),
      // The group the request named (F01.FR.21/22, #839).
      ...(answer.groupIdToken !== undefined
        ? { groupIdToken: answer.groupIdToken }
        : {}),
    };
  }
}
/**
 * Execute remote stop trigger node. Mirror of executeRemoteStartTrigger
 * but for the CSMS-initiated stop side. Parks the scenario until the
 * runtime callback resolves (the runtime installs a scenario-stop
 * handler on the CP so the default RemoteStopTransactionHandler defers
 * to us).
 */
export async function executeRemoteStopTrigger(
  ctx: NodeRunContext,
  nodeId: string,
  data: RemoteStopTriggerNodeData,
  flow: Flow,
): Promise<void> {
  const waitForRemoteStop = ctx.callbacks.onWaitForRemoteStop;
  if (!waitForRemoteStop) return;

  // Capture {reason, triggerReason} so the next Transaction Stop node can
  // pass `reason` through to StopTransaction.req. The runtime hard-codes
  // "Remote" for the CSMS path (§6.21). A continued wait (#240) captures
  // nothing, so that node falls back to its own stopReason.
  const result = await runTriggerWait(
    ctx,
    nodeId,
    flow,
    data.timeout,
    (seconds) => `Timeout waiting for remote stop (${seconds}s)`,
    () =>
      armed(ctx, "remoteStopTrigger", data.hook, nodeId, () =>
        waitForRemoteStop(),
      ),
  );
  if (flow.scope.cancelled) return;
  ctx.remoteStopReason = result?.value?.reason ?? null;
  ctx.remoteStopOptions = result
    ? { triggerReason: result.value?.triggerReason ?? "RemoteStop" }
    : null;
}
/**
 * Execute status trigger node with progress updates
 * Waits for connector status to change to target status
 */
export async function executeStatusTrigger(
  ctx: NodeRunContext,
  nodeId: string,
  data: StatusTriggerNodeData,
  flow: Flow,
): Promise<void> {
  const waitForStatus = ctx.callbacks.onWaitForStatus;
  if (!waitForStatus) return;

  await runTriggerWait(
    ctx,
    nodeId,
    flow,
    data.timeout,
    (seconds) =>
      `Timeout waiting for status: ${data.targetStatus} (${seconds}s)`,
    () => waitForStatus(data.targetStatus),
  );
}
/**
 * Execute reserve now node
 */
export async function executeReserveNow(
  ctx: NodeRunContext,
  data: ReserveNowNodeData,
): Promise<void> {
  if (!ctx.callbacks.onReserveNow) return;

  // Generate reservation ID if not provided
  const reservationId = data.reservationId || ctx.rng.int(0, 1000000);

  await ctx.callbacks.onReserveNow(
    data.expiryMinutes,
    data.idTag,
    data.parentIdTag,
    reservationId,
  );
}
/**
 * Execute cancel reservation node
 */
export async function executeCancelReservation(
  ctx: NodeRunContext,
  data: CancelReservationNodeData,
): Promise<void> {
  if (!ctx.callbacks.onCancelReservation) return;

  await ctx.callbacks.onCancelReservation(data.reservationId);
}
/**
 * Execute reservation trigger node (wait for ReserveNow request)
 */
export async function executeReservationTrigger(
  ctx: NodeRunContext,
  nodeId: string,
  data: ReservationTriggerNodeData,
  flow: Flow,
): Promise<void> {
  const waitForReservation = ctx.callbacks.onWaitForReservation;
  if (!waitForReservation) return;

  await runTriggerWait(
    ctx,
    nodeId,
    flow,
    data.timeout,
    (seconds) => `Timeout waiting for reservation (${seconds}s)`,
    () =>
      armed(ctx, "reservationTrigger", data.hook, nodeId, () =>
        // A reservation that already stands is today's answer; with a hook it
        // is not caused by the hook, so only a new one counts.
        data.hook !== undefined && ctx.callbacks.onRunHook
          ? waitForReservation({ ignoreExisting: true })
          : waitForReservation(),
      ),
  );
}
/**
 * Issue #110: park the scenario until the CSMS sends `data.action`.
 * Mirror of executeRemoteStopTrigger; the CP core handler still runs,
 * we only synchronize on arrival and log the payload.
 */
export async function executeCsmsCallTrigger(
  ctx: NodeRunContext,
  nodeId: string,
  data: CsmsCallTriggerNodeData,
  flow: Flow,
): Promise<void> {
  const waitForCsmsCall = ctx.callbacks.onWaitForCsmsCall;
  if (!waitForCsmsCall) return;
  if (
    data.payload !== undefined &&
    (typeof data.payload !== "object" ||
      data.payload === null ||
      Array.isArray(data.payload))
  ) {
    throw new Error(
      `csmsCallTrigger(${data.action}): payload condition must be a JSON object`,
    );
  }
  const matcherProblem =
    data.payload === undefined ? null : partialMatchProblem(data.payload);
  if (matcherProblem) {
    throw new Error(`csmsCallTrigger(${data.action}): ${matcherProblem}`);
  }
  const replace = data.behavior === "replace";
  const scope = connectorScopeOf(data);
  if (scope) {
    const problem = connectorScopeProblem(scope);
    if (problem) throw new Error(`csmsCallTrigger(${data.action}): ${problem}`);
    if (replace) {
      throw new Error(
        `csmsCallTrigger(${data.action}): connectorId/evseId need behavior "observe"; with "replace" put the connector in the payload condition`,
      );
    }
  }
  const result = await runTriggerWait(
    ctx,
    nodeId,
    flow,
    data.timeout,
    (seconds) =>
      `Timeout waiting for CSMS call ${data.action}${describeConnectorScope(
        scope,
      )}${data.payload ? " matching payload" : ""} (${seconds}s)`,
    () => {
      // Armed first: a call counts only if it arrives after this point.
      const arm = () =>
        waitForCsmsCall(
          data.action,
          data.payload,
          replace
            ? {
                scenarioId: ctx.scenario.id,
                nodeId,
                ...(data.onBusy ? { onBusy: data.onBusy } : {}),
              }
            : undefined,
          scope,
        );
      // Without a runner the hook is a hint: the node waits as it always did.
      const runHook = ctx.callbacks.onRunHook;
      if (data.hook === undefined || !runHook) return arm();
      return withHook(
        ctx,
        `csmsCallTrigger(${data.action})`,
        data.hook,
        runHook,
        arm,
        nodeId,
      );
    },
  );
  if (result) {
    ctx.callbacks.log?.(`CSMS call received: ${result.value.action}`, "info");
    if (replace) {
      if (!result.value.exchange) {
        throw new Error(
          `csmsCallTrigger(${data.action}): behavior "replace" is not available on this station`,
        );
      }
      // The branch owns the CALL from here on.
      flow.exchange = result.value.exchange;
      flow.answered = false;
      // A remote start the scenario owns is still a remote start: the next
      // Start Transaction carries the tag the CSMS sent, as after a
      // `remoteStartTrigger`, not the station's own default.
      captureOwnedRemoteStart(ctx, result.value.action, result.value.payload);
    }
  }
}
/** The one place a trigger node's `hook` is honoured (#1166): `arm` arms the
 *  node's wait; with a hook and a runner the hook starts right after, as
 *  {@link withHook} describes. No hook, or no runner: `arm()` alone, which is
 *  what the node did before the field existed. */
function armed<T>(
  ctx: NodeRunContext,
  label: string,
  hook: string | undefined,
  nodeId: string,
  arm: () => Promise<T>,
): Promise<T> {
  const runHook = ctx.callbacks.onRunHook;
  if (hook === undefined || !runHook) return arm();
  return withHook(ctx, label, hook, runHook, arm, nodeId);
}

/**
 * #1166: the node's wait (`arm`) plus the hook that should cause its call. The
 * wait is armed first and the hook starts synchronously after it, so every
 * call the wait sees arrived after the hook started; a call the CSMS made
 * earlier was seen by nobody. When the run has a station state to wait for
 * first (`onHookReady`: the id of a transaction whose StartTransaction.conf is
 * still on its way), arming and starting both follow that wait, in that order.
 *
 * - The hook ends non-zero or times out while no call has arrived: the node
 *   fails with the exit code and the redacted tail of stderr.
 * - The call has arrived first: the node has what it waits for and goes on.
 *   The hook is not aborted (a REST request the CSMS is still answering must
 *   finish); if it then fails, a warning goes to the run's log. The runtime
 *   aborts it when the run ends.
 * - The wait is withdrawn before the call arrives (timeout, stop, retry,
 *   continue): the hook is aborted through its signal.
 */
function withHook<T>(
  ctx: NodeRunContext,
  label: string,
  hook: unknown,
  runHook: NonNullable<NodeRunContext["callbacks"]["onRunHook"]>,
  arm: () => Promise<T>,
  nodeId: string,
): CancellablePromise<T> {
  if (typeof hook !== "string" || hook.trim() === "") {
    throw new Error(`${label}: hook must be a non-empty string`);
  }
  const log = ctx.callbacks.log;
  const abort = new AbortController();
  let arrived = false;
  let done = false;
  let withdrawn = false;
  let wait: Promise<T> | undefined;
  const result = new Promise<T>((resolve, reject) => {
    const fail = (message: string) => {
      if (arrived) {
        log?.(`Hook "${hook}" ${message}; the CSMS call had arrived`, "warn");
      } else if (!done && !abort.signal.aborted) {
        done = true;
        reject(new Error(`${label}: hook "${hook}" ${message}`));
      }
    };
    const begin = (waitedMs: number): void => {
      if (withdrawn) return;
      wait = arm();
      wait.then(
        (value) => {
          arrived = true;
          done = true;
          resolve(value);
        },
        (error: unknown) => {
          done = true;
          reject(error);
        },
      );
      log?.(`Hook "${hook}" started`, "info");
      let started: Promise<ScenarioHookResult>;
      try {
        started = runHook(hook, abort.signal, nodeId, waitedMs);
      } catch (error) {
        fail(`could not start: ${describe(error)}`);
        return;
      }
      started.then(
        (outcome) => {
          if (outcome.timedOut) {
            fail(`timed out${tail(outcome)}`);
          } else if (outcome.exitCode !== 0) {
            fail(`failed with exit code ${outcome.exitCode}${tail(outcome)}`);
          } else {
            log?.(`Hook "${hook}" finished`, "info");
          }
        },
        (error: unknown) => fail(`could not run: ${describe(error)}`),
      );
    };
    const ready = ctx.callbacks.onHookReady?.(abort.signal);
    if (ready === undefined) {
      begin(0);
    } else {
      ready.then(begin, (error: unknown) => {
        if (!withdrawn && !done) {
          done = true;
          reject(
            new Error(
              `${label}: hook "${hook}" not started: ${describe(error)}`,
            ),
          );
        }
      });
    }
  }) as CancellablePromise<T>;
  result.cancel = () => {
    withdrawn = true;
    if (!arrived) abort.abort();
    (wait as CancellablePromise<unknown> | undefined)?.cancel?.();
  };
  return result;
}

const describe = (error: unknown): string =>
  redactSensitiveText(error instanceof Error ? error.message : String(error));

/** `: <redacted tail of stderr>`, or nothing when the hook wrote none. */
const tail = (outcome: ScenarioHookResult): string => {
  const text = (outcome.stderrTail ?? "").trim();
  if (text === "") return "";
  const bounded =
    text.length > HOOK_STDERR_TAIL_MAX
      ? text.slice(text.length - HOOK_STDERR_TAIL_MAX)
      : text;
  return `: ${redactSensitiveText(bounded)}`;
};

/** Remembers the tag (and 2.x remote start id / token type) of an owned
 *  RemoteStartTransaction (1.6) or RequestStartTransaction (2.x) for the next
 *  Start Transaction node. Other actions, or a payload without a tag, leave the
 *  capture alone. */
function captureOwnedRemoteStart(
  ctx: NodeRunContext,
  action: string,
  payload: unknown,
): void {
  if (typeof payload !== "object" || payload === null) return;
  const body = payload as Record<string, unknown>;
  if (action === "RemoteStartTransaction") {
    if (typeof body.idTag !== "string" || body.idTag === "") return;
    ctx.remoteStartTagId = body.idTag;
    ctx.remoteStartOptions = { triggerReason: "RemoteStart" };
  } else if (action === "RequestStartTransaction") {
    const token = body.idToken;
    if (typeof token !== "object" || token === null) return;
    const { idToken, type } = token as Record<string, unknown>;
    if (typeof idToken !== "string" || idToken === "") return;
    ctx.remoteStartTagId = idToken;
    ctx.remoteStartOptions = {
      triggerReason: "RemoteStart",
      ...(typeof body.remoteStartId === "number"
        ? { remoteStartId: body.remoteStartId }
        : {}),
      ...(typeof type === "string"
        ? { idTokenType: type as IdTokenTypeName }
        : {}),
    };
  }
}
/** Issue #240: park until the WebSocket reaches data.event. */
export async function executeConnectionTrigger(
  ctx: NodeRunContext,
  nodeId: string,
  data: ConnectionTriggerNodeData,
  flow: Flow,
): Promise<void> {
  const waitForConnection = ctx.callbacks.onWaitForConnection;
  if (!waitForConnection) return;
  const result = await runTriggerWait(
    ctx,
    nodeId,
    flow,
    data.timeout,
    (seconds) => `Timeout waiting for ${data.event} (${seconds}s)`,
    () => waitForConnection(data.event),
  );
  if (result) ctx.callbacks.log?.(`Connection event: ${data.event}`, "info");
}
