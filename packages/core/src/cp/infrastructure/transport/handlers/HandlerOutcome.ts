/**
 * What an inbound CALL handler returns: a response payload, or a
 * `HandlerOutcome` that also carries an effect to run once the response has
 * settled on the wire. `network-sim/ResponseEffectQueue.ts` re-exports these.
 */

export interface HandlerOutcome {
  kind: "handler-outcome";
  payload: unknown;
  afterResponseSettled: () => void;
}

export type HandlerResult = unknown | HandlerOutcome;

/**
 * Type guard to check if a value is a HandlerOutcome.
 */
export function isHandlerOutcome(r: HandlerResult): r is HandlerOutcome {
  return (
    r != null &&
    typeof r === "object" &&
    (r as { kind?: unknown }).kind === "handler-outcome"
  );
}

/**
 * Normalize a handler result into payload and optional effect.
 * If the result is a HandlerOutcome, extract the payload and effect.
 * Otherwise, treat the entire result as a payload with no effect.
 */
export function normalizeHandlerResult(r: HandlerResult): {
  payload: unknown;
  effect: (() => void) | null;
} {
  if (isHandlerOutcome(r)) {
    return {
      payload: r.payload,
      effect: r.afterResponseSettled,
    };
  }
  return {
    payload: r,
    effect: null,
  };
}
