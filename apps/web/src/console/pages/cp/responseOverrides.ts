import type { ResponseOverrideRequest } from "@ocpp-cp-simulator/core/cp/domain/charge-point/responseOverrideRequest";
import type { MessageKey } from "@/i18n";

/**
 * The console's response-override form (NEED-02): pure model, no React.
 * The form arms `set_response_override` through `ChargePointService`.
 */

/** The answer kinds the form offers (the RPC also has `raw` and
 *  `callResultError`, which the form leaves out). */
export type AnswerKind =
  | "status"
  | "callResult"
  | "callError"
  | "delay"
  | "noAnswer";

export const ANSWER_KINDS: ReadonlyArray<{
  value: AnswerKind;
  labelKey: MessageKey;
}> = [
  { value: "status", labelKey: "cpPanels.overrides.kind.status" },
  { value: "callResult", labelKey: "cpPanels.overrides.kind.callResult" },
  { value: "callError", labelKey: "cpPanels.overrides.kind.callError" },
  { value: "delay", labelKey: "cpPanels.overrides.kind.delay" },
  { value: "noAnswer", labelKey: "cpPanels.overrides.kind.noAnswer" },
];

export type RepeatKind = "once" | "count" | "persistent";

/**
 * The largest delay the form accepts. The RPC contract caps `delayMs` at
 * 25000 although core and the docs allow 600000 (finding D1-CP-1); the
 * smaller bound is the one every transport accepts.
 */
export const FORM_MAX_DELAY_MS = 25_000;

/** CALLERROR codes offered as suggestions; any string is sent. */
export const SUGGESTED_ERROR_CODES = [
  "NotImplemented",
  "NotSupported",
  "InternalError",
  "ProtocolError",
  "SecurityError",
  "FormatViolation",
  "PropertyConstraintViolation",
  "OccurrenceConstraintViolation",
  "TypeConstraintViolation",
  "GenericError",
] as const;

export interface OverrideFormState {
  action: string;
  kind: AnswerKind;
  status: string;
  payloadText: string;
  errorCode: string;
  errorDescription: string;
  /** Text of the delay field; empty means none. */
  delayText: string;
  repeat: RepeatKind;
  /** Text of the count field (repeat `count`). */
  timesText: string;
}

export type BuildResult =
  | { request: ResponseOverrideRequest }
  | { problemKey: MessageKey; values?: Record<string, number> };

function parseWhole(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  return Number(text.trim());
}

/** The request the form describes, or the first reason it cannot be armed. */
export function buildOverrideRequest(state: OverrideFormState): BuildResult {
  if (state.action === "") return { problemKey: "cpPanels.overrides.noAction" };
  const base: { action: string } = { action: state.action };

  let delayMs: number | undefined;
  if (state.kind !== "noAnswer" && state.delayText.trim() !== "") {
    const parsed = parseWhole(state.delayText);
    if (parsed === null || parsed > FORM_MAX_DELAY_MS) {
      return {
        problemKey: "cpPanels.overrides.badDelay",
        values: { max: FORM_MAX_DELAY_MS },
      };
    }
    delayMs = parsed;
  }
  if (state.kind === "delay" && delayMs === undefined) {
    return { problemKey: "cpPanels.overrides.delayRequired" };
  }

  let repeat: { times?: number; persistent?: boolean } = {};
  if (state.repeat === "persistent") repeat = { persistent: true };
  if (state.repeat === "count") {
    const times = parseWhole(state.timesText);
    if (times === null || times < 1) {
      return { problemKey: "cpPanels.overrides.badTimes" };
    }
    repeat = { times };
  }
  const delay = delayMs === undefined ? {} : { delayMs };

  switch (state.kind) {
    case "status":
      if (state.status === "") {
        return { problemKey: "cpPanels.overrides.noStatus" };
      }
      return {
        request: {
          ...base,
          mode: "status",
          status: state.status,
          ...delay,
          ...repeat,
        },
      };
    case "callResult": {
      let payload: unknown;
      try {
        payload = JSON.parse(state.payloadText);
      } catch {
        return { problemKey: "cpPanels.overrides.notJson" };
      }
      return {
        request: { ...base, mode: "callResult", payload, ...delay, ...repeat },
      };
    }
    case "callError":
      if (state.errorCode.trim() === "") {
        return { problemKey: "cpPanels.overrides.noErrorCode" };
      }
      return {
        request: {
          ...base,
          mode: "callError",
          errorCode: state.errorCode.trim(),
          ...(state.errorDescription === ""
            ? {}
            : { errorDescription: state.errorDescription }),
          ...delay,
          ...repeat,
        },
      };
    case "delay":
      return { request: { ...base, mode: "delay", ...delay, ...repeat } };
    case "noAnswer":
      return { request: { ...base, mode: "noAnswer", ...repeat } };
  }
}

/** One override this console armed, as the list shows it. */
export interface ArmedOverride {
  readonly action: string;
  readonly request: ResponseOverrideRequest;
  /** Uses left; `Infinity` for persistent. */
  readonly remaining: number;
  readonly armedAt: number;
}

export function armedFrom(
  request: ResponseOverrideRequest,
  now: number,
): ArmedOverride {
  return {
    action: request.action,
    request,
    remaining: request.persistent
      ? Number.POSITIVE_INFINITY
      : Math.max(1, request.times ?? 1),
    armedAt: now,
  };
}

/** Arming again for an action replaces its override (one per action, as in
 *  the engine's CallOverrides). Newest first. */
export function withArmed(
  list: readonly ArmedOverride[],
  next: ArmedOverride,
): ArmedOverride[] {
  return [next, ...list.filter((entry) => entry.action !== next.action)];
}

/** One use of `action` spent; an entry with none left is dropped. */
export function spendOne(
  list: readonly ArmedOverride[],
  action: string,
): ArmedOverride[] {
  return list.flatMap((entry) => {
    if (entry.action !== action) return [entry];
    const remaining = entry.remaining - 1;
    return remaining <= 0 ? [] : [{ ...entry, remaining }];
  });
}

// The engine logs every answer an override gives ("Response override: Reset
// → …", "… answer delayed …") and an armed one it could not honour
// ("Response override armed for X cannot be honoured"); each of these spent
// one use (InboundCallGate). Log text is not a contract: this is how the
// console keeps its list close to the engine's, not a guarantee.
const USED_LINE = /Response override(?: armed for|:) ([A-Za-z0-9]+)/;

/** The action whose override answered, if `message` is such a log line. */
export function overrideUsedBy(message: string): string | null {
  return USED_LINE.exec(message)?.[1] ?? null;
}

/** The details of what the override answers (its kind is labelled apart). */
export function describeAnswer(request: ResponseOverrideRequest): string {
  const mode = request.mode ?? "status";
  const delay =
    request.delayMs !== undefined && mode !== "delay"
      ? ` (+${request.delayMs} ms)`
      : "";
  switch (mode) {
    case "status":
      return `${request.status ?? ""}${delay}`;
    case "callResult":
      return `${JSON.stringify(request.payload)}${delay}`;
    case "callError":
    case "callResultError":
      return `${request.errorCode ?? ""}${delay}`;
    case "raw":
      return delay.trim();
    case "delay":
      return `${request.delayMs ?? 0} ms`;
    case "noAnswer":
      return "";
  }
}
