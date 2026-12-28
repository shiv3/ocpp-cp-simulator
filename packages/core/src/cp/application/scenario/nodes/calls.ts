import type {
  CallResponseNodeData,
  ConfigSetNodeData,
  DataTransferNodeData,
  ExternalLimitNodeData,
  OcppCallNodeData,
  RawFrameNodeData,
  StatusNotificationNodeData,
  UnlockOutcomeNodeData,
  UseBehaviorNodeData,
} from "../ScenarioTypes";
import { fillIdTokenTypes } from "@ocpp-cp-simulator/contracts/transactionVocabulary";
import { wallMsBetween } from "../../../shared/clock";
import { resolveFrom } from "../resolveFrom";
import { jsonProblem } from "../../behavior/paramsSchema";
import { formatRawFrameOutcome } from "../../verification/rawFrameOutcome";
import {
  OCPP_CALL_RESPONSE_TIMEOUT_MS,
  RAW_FRAME_DEFAULT_WAIT_MS,
  looseMessageIdOf,
} from "../../../domain/types/OcppCall";
import type { Flow, NodeRunContext } from "./context";

/** Send a StatusNotification.req with the user-supplied payload. */
export async function executeStatusNotification(
  ctx: NodeRunContext,
  data: StatusNotificationNodeData,
): Promise<void> {
  // ScenarioRuntime resolves the bound connectorId for the runtime. When
  // the node specifies an explicit connectorId we use that (e.g. 0 to
  // target the CP main controller); otherwise the runtime fills in the
  // scenario's bound connector.
  if (!ctx.callbacks.onSendStatusNotification) return;
  const targetConnectorId = data.connectorId ?? -1;
  ctx.callbacks.onSendStatusNotification(targetConnectorId, data.status, {
    errorCode: data.errorCode,
    info: data.info,
    vendorErrorCode: data.vendorErrorCode,
    vendorId: data.vendorId,
  });
  ctx.callbacks.log?.(
    `StatusNotification connector=${targetConnectorId} status=${data.status}${
      data.errorCode ? ` errorCode=${data.errorCode}` : ""
    }`,
    "info",
  );
}
/** Pre-arm the connector's next UnlockConnector.req response. */
export async function executeUnlockOutcome(
  ctx: NodeRunContext,
  data: UnlockOutcomeNodeData,
): Promise<void> {
  if (!ctx.callbacks.onSetUnlockOutcome) {
    ctx.callbacks.log?.(
      "UnlockOutcome: no onSetUnlockOutcome callback wired",
      "warn",
    );
    return;
  }
  ctx.callbacks.onSetUnlockOutcome(data.outcome);
  ctx.callbacks.log?.(`Connector unlockResponse → ${data.outcome}`, "info");
}
/** Apply a ChangeConfiguration locally via the ConfigurationStore. */
export async function executeConfigSet(
  ctx: NodeRunContext,
  data: ConfigSetNodeData,
): Promise<void> {
  if (!ctx.callbacks.onConfigSet) {
    ctx.callbacks.log?.("ConfigSet: no onConfigSet callback wired", "warn");
    return;
  }
  if (data.failIfRefused === true) {
    ctx.callbacks.onConfigSet(data.key, data.value, { failIfRefused: true });
  } else {
    ctx.callbacks.onConfigSet(data.key, data.value);
  }
  ctx.callbacks.log?.(`ConfigSet ${data.key}='${data.value}'`, "info");
}
/** Send a CP-initiated DataTransfer.req with the user's vendor/message id. */
export async function executeDataTransfer(
  ctx: NodeRunContext,
  data: DataTransferNodeData,
): Promise<void> {
  if (!ctx.callbacks.onSendDataTransfer) {
    ctx.callbacks.log?.(
      "DataTransfer: no onSendDataTransfer callback wired",
      "warn",
    );
    return;
  }
  ctx.callbacks.onSendDataTransfer(data.vendorId, data.messageId, data.data);
  ctx.callbacks.log?.(`DataTransfer vendorId=${data.vendorId}`, "info");
}
/** Send an expert OCPP call (#389) and log the answer. A CALLERROR is an
 *  answer — often the one the scenario is after — so the flow goes on; a
 *  refusal or no answer throws and fails the run. */
export async function executeOcppCall(
  ctx: NodeRunContext,
  data: OcppCallNodeData,
  flow: Flow,
): Promise<void> {
  if (!ctx.callbacks.onSendOcppCall) {
    ctx.callbacks.log?.("OCPP call: no onSendOcppCall callback wired", "warn");
    return;
  }
  const { action, skipValidation, applyResponse, withinMs } = data;
  if (withinMs !== undefined) {
    // Refused before anything is sent: a bound that cannot be read is a
    // scenario error, not a call to find out about afterwards.
    if (
      typeof withinMs !== "number" ||
      !Number.isFinite(withinMs) ||
      withinMs < 0
    ) {
      throw new Error(
        `ocppCall(${action}): withinMs must be a non-negative number, got ${JSON.stringify(withinMs)}`,
      );
    }
    if (data.messageType === "send") {
      throw new Error(
        `ocppCall(${action}): withinMs does not apply to a SEND, which is never answered`,
      );
    }
  }
  const authored = resolveFrom(
    data.payload,
    ctx.fromScope(flow),
    `ocppCall(${action})`,
  ) as Record<string, unknown>;
  // A payload that skips the schema check is sent as written, faults included.
  const payload = skipValidation ? authored : fillIdTokenTypes(authored);
  if (data.messageType === "send") {
    // #1096: an OCPP 2.1 SEND is never answered; written is all there is.
    if (!ctx.callbacks.onSendOcppSend) {
      ctx.callbacks.log?.(
        "OCPP send: no onSendOcppSend callback wired",
        "warn",
      );
      return;
    }
    const sent = ctx.callbacks.onSendOcppSend({
      action,
      payload,
      skipValidation,
    });
    const outcome = await Promise.race([
      sent,
      flow.scope.ended.then(() => null),
    ]);
    if (outcome === null) {
      sent.catch(() => undefined);
      return;
    }
    ctx.callbacks.log?.(`OCPP send ${action} → ${outcome.sentFrame}`, "info");
    return;
  }
  const sentAt = ctx.clock.now();
  const call = ctx.callbacks.onSendOcppCall({
    action,
    payload,
    skipValidation,
    applyResponse,
  });
  // stop() must not wait up to 25 s for the answer. Once stopped, the call's
  // fate is no longer this run's: a later rejection is swallowed rather than
  // reported as a run error after `execution.stopped`.
  const outcome = await Promise.race([call, flow.scope.ended.then(() => null)]);
  if (outcome === null) {
    call.catch(() => undefined);
    return;
  }
  // From the CALL written to the answer received when the transport says so;
  // else from when the node asked, which includes any time spent queued.
  const tookMs = outcome.wire
    ? wallMsBetween(ctx.clock, outcome.wire.sentAt, outcome.wire.answeredAt)
    : wallMsBetween(ctx.clock, sentAt, ctx.clock.now());
  flow.response =
    outcome.kind === "callResult"
      ? {
          kind: "result",
          action,
          messageId: outcome.messageId,
          payload: outcome.payload,
        }
      : {
          kind: "error",
          action,
          messageId: outcome.messageId,
          errorCode: outcome.errorCode,
          errorDescription: outcome.errorDescription,
          errorDetails: outcome.errorDetails,
        };
  if (outcome.kind === "callResult") {
    ctx.callbacks.log?.(
      `OCPP call ${data.action} → CALLRESULT ${JSON.stringify(outcome.payload)}`,
      "info",
    );
  } else {
    ctx.callbacks.log?.(
      `OCPP call ${data.action} → CALLERROR ${outcome.errorCode}: ${outcome.errorDescription}`,
      "warn",
    );
  }
  if (withinMs !== undefined && tookMs > withinMs) {
    throw new Error(
      `ocppCall(${action}): the answer took ${tookMs} ms, more than withinMs ${withinMs}`,
    );
  }
}
/**
 * After a reply the node keeps listening this long (or until the socket
 * closes) before it completes, so a CSMS that answers and hangs up at once
 * is seen to close before the next node reads the connection state.
 */
export const RAW_FRAME_SETTLE_MS = 300;

/**
 * Schema 1.14 (#1169): send one raw frame as written and record what the CSMS
 * did with it: an answer, a closed socket or silence. None of the three fails
 * the run, because telling them apart is the point (a `callerror_code`
 * assertion judges it); a frame that cannot be written at all (no open
 * socket) does. The outcome goes to the scenario log as a structured line the
 * run's transcript reads.
 */
export async function executeRawFrame(
  ctx: NodeRunContext,
  nodeId: string,
  data: RawFrameNodeData,
  flow: Flow,
): Promise<void> {
  if (!ctx.callbacks.onSendRawFrame) {
    ctx.callbacks.log?.("Raw frame: no onSendRawFrame callback wired", "warn");
    return;
  }
  if (typeof data.frame !== "string") {
    throw new Error("rawFrame: frame must be a string");
  }
  const { waitMs } = data;
  if (
    waitMs !== undefined &&
    (typeof waitMs !== "number" ||
      !Number.isFinite(waitMs) ||
      waitMs < 0 ||
      waitMs > OCPP_CALL_RESPONSE_TIMEOUT_MS)
  ) {
    throw new Error(
      `rawFrame: waitMs must be between 0 and ${OCPP_CALL_RESPONSE_TIMEOUT_MS}, got ${JSON.stringify(waitMs)}`,
    );
  }
  const sent = ctx.callbacks.onSendRawFrame({
    frame: data.frame,
    ...(waitMs === undefined ? {} : { waitMs }),
    collectMs: RAW_FRAME_SETTLE_MS,
  });
  const outcome = await Promise.race([sent, flow.scope.ended.then(() => null)]);
  if (outcome === null) {
    sent.catch(() => undefined);
    return;
  }
  ctx.callbacks.log?.(
    formatRawFrameOutcome({
      node: nodeId,
      frame: outcome.sentFrame,
      // A cut-off frame has no messageId in the outcome; a CSMS that could
      // read its id may still answer with it.
      messageId: outcome.messageId,
      partialId:
        outcome.messageId === null ? looseMessageIdOf(outcome.sentFrame) : null,
      waitMs: Math.min(
        Math.max(0, waitMs ?? RAW_FRAME_DEFAULT_WAIT_MS),
        OCPP_CALL_RESPONSE_TIMEOUT_MS,
      ),
      reply: outcome.reply,
      closed: outcome.closed,
      replies: outcome.replies.length,
      unmatched: (outcome.unmatched ?? []).map((u) => ({
        id: typeof u.id === "string" ? u.id : String(u.id),
        code: typeof u.code === "string" ? u.code : String(u.code),
      })),
    }),
    "info",
  );
}
/** #931: set or clear an external electrical limit on the station. */
export function executeExternalLimit(
  ctx: NodeRunContext,
  data: ExternalLimitNodeData,
): void {
  if (!ctx.callbacks.onExternalLimit) {
    throw new Error("externalLimit: this station takes no external limits");
  }
  if (data.action !== "set" && data.action !== "clear") {
    throw new Error('externalLimit: action must be "set" or "clear"');
  }
  ctx.callbacks.onExternalLimit(data);
  const cap = [
    data.maxPowerW !== undefined ? `${data.maxPowerW} W` : "",
    data.maxCurrentA !== undefined ? `${data.maxCurrentA} A` : "",
  ]
    .filter(Boolean)
    .join(", ");
  ctx.callbacks.log?.(
    data.action === "set"
      ? `External limit ${data.source ?? ""}: ${cap}`
      : `External limit cleared (${data.source ?? "every source"})`,
    "info",
  );
}
/** Schema 1.14 (#1169): reboot the station (close, reconnect, boot again). */
export function executeStationReboot(ctx: NodeRunContext): void {
  if (!ctx.callbacks.onRebootStation) {
    throw new Error("stationReboot: this station cannot be rebooted");
  }
  ctx.callbacks.onRebootStation();
  ctx.callbacks.log?.("Rebooting the station (LocalReset)", "info");
}
/**
 * Schema 1.5 (#566): answer the CALL this branch took over and wait until
 * the answer settled on the wire. An answer that was not delivered (the
 * connection closed or changed, the frame was dropped) fails the run.
 */
export async function executeCallResponse(
  ctx: NodeRunContext,
  data: CallResponseNodeData,
  flow: Flow,
): Promise<void> {
  const exchange = flow.exchange;
  if (!exchange) {
    throw new Error(
      'callResponse: this branch holds no CALL; place it after a csmsCallTrigger with behavior "replace"',
    );
  }
  if (flow.answered) {
    throw new Error(
      `callResponse: the ${exchange.action} CALL of this branch is already answered`,
    );
  }
  if (
    (data.kind === "accepted" || data.kind === "rejected") &&
    (data.payload !== undefined || data.skipValidation)
  ) {
    throw new Error(
      `callResponse: kind "${data.kind}" is the ${exchange.action} answer of the station's OCPP version and takes no payload`,
    );
  }
  const payload =
    data.kind === "result"
      ? (resolveFrom(
          data.payload ?? {},
          ctx.fromScope(flow),
          `callResponse(${exchange.action})`,
        ) as Record<string, unknown>)
      : undefined;
  const settled = await Promise.race([
    exchange.answer({
      kind: data.kind,
      ...(payload === undefined ? {} : { payload }),
      ...(data.errorCode === undefined ? {} : { errorCode: data.errorCode }),
      ...(data.errorDescription === undefined
        ? {}
        : { errorDescription: data.errorDescription }),
      ...(data.skipValidation ? { skipValidation: true } : {}),
    }),
    flow.scope.ended.then(() => null),
  ]);
  if (settled === null) {
    // Cancelled mid-answer (schema 1.9): the answer is on its way, never
    // answer the CALL again.
    if (flow.scope.cancelled) flow.answered = true;
    return;
  }
  flow.answered = true;
  if (!settled.delivered) {
    throw new Error(
      `callResponse: the answer to ${exchange.action} was not delivered (${settled.reason})`,
    );
  }
  ctx.callbacks.log?.(`Answered ${exchange.action} with ${data.kind}`, "info");
}
/** Schema 1.5 (#566): select a behavior loaded on the station. */
export function executeUseBehavior(
  ctx: NodeRunContext,
  nodeId: string,
  data: UseBehaviorNodeData,
): void {
  if (!ctx.callbacks.onUseBehavior) {
    throw new Error("useBehavior: this station cannot select behaviors");
  }
  const mode = data.mode ?? "use";
  if (mode !== "use" && mode !== "disable") {
    throw new Error(
      `useBehavior: mode must be "use" or "disable", got ${JSON.stringify(mode)}`,
    );
  }
  const params = data.params;
  if (params !== undefined) {
    const bad = jsonProblem(params, "params");
    if (bad || typeof params !== "object" || Array.isArray(params)) {
      throw new Error(
        `useBehavior ${data.behaviorId}: params must be a JSON object${bad ? ` (${bad})` : ""}`,
      );
    }
    if (mode === "disable" && Object.keys(params).length > 0) {
      throw new Error(
        `useBehavior ${data.behaviorId}: mode "disable" takes no params`,
      );
    }
  }
  ctx.callbacks.onUseBehavior(data.behaviorId, nodeId, {
    mode,
    ...(params === undefined ? {} : { params }),
  });
  ctx.callbacks.log?.(
    mode === "disable"
      ? `Disabling behavior ${data.behaviorId} for this run`
      : `Using behavior ${data.behaviorId}` +
          (params && Object.keys(params).length > 0
            ? ` with params ${JSON.stringify(params)}`
            : ""),
    "info",
  );
}
