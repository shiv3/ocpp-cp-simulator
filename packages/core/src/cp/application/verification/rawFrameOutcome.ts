/**
 * rawFrameOutcome.ts -- what a `rawFrame` node (#1169) saw of the CSMS, as the
 * record that travels from the node to the run's assertions.
 *
 * A run's transcript holds frames, and a frame that is not valid JSON, a
 * socket that was closed and an answer that never came leave none. The node
 * therefore writes one structured line to the scenario log; the
 * {@link TranscriptBuffer} of the run picks it up and the `callerror_code`
 * assertion reads it back. Observe only: nothing here changes what is sent.
 */

/** Prefix of the scenario log line that carries an outcome record. */
export const RAW_FRAME_OUTCOME_PREFIX = "Raw frame outcome: ";

/** What one `rawFrame` node did and what came back. */
export interface RawFrameOutcomeRecord {
  /** Id of the scenario node that sent the frame. */
  readonly node: string;
  /** The frame as sent. */
  readonly frame: string;
  /** Index 1 of the frame when it is a JSON array holding a string there. */
  readonly messageId: string | null;
  /** The id read from the text of a frame that is not valid JSON (a cut-off
   *  frame), which a CSMS may still have read; null otherwise. */
  readonly partialId: string | null;
  /** The wait for an answer, in milliseconds. */
  readonly waitMs: number | null;
  /** The first CALLRESULT / CALLERROR that answered it, or null. */
  readonly reply: unknown[] | null;
  /** The cause when the socket closed during the wait: before an answer, or,
   *  with a `reply`, within the settle window after it. */
  readonly closed: string | null;
  /** How many answers arrived before the node returned. */
  readonly replies: number;
  /** CALLERRORs with another id that arrived during the wait (not consumed). */
  readonly unmatched: ReadonlyArray<{ id: string; code: string }>;
}

export function formatRawFrameOutcome(record: RawFrameOutcomeRecord): string {
  return `${RAW_FRAME_OUTCOME_PREFIX}${JSON.stringify(record)}`;
}

/** The record in a log message, or null for any other message. */
export function parseRawFrameOutcome(
  message: string,
): RawFrameOutcomeRecord | null {
  // The scenario runtime puts the bound connector in front of every line.
  const at = message.indexOf(RAW_FRAME_OUTCOME_PREFIX);
  if (at < 0 || !/^(\[connector \d+\] )?$/.test(message.slice(0, at))) {
    return null;
  }
  try {
    const value = JSON.parse(
      message.slice(at + RAW_FRAME_OUTCOME_PREFIX.length),
    ) as Partial<RawFrameOutcomeRecord> | null;
    if (
      !value ||
      typeof value.node !== "string" ||
      typeof value.frame !== "string"
    ) {
      return null;
    }
    return {
      node: value.node,
      frame: value.frame,
      messageId: typeof value.messageId === "string" ? value.messageId : null,
      reply: Array.isArray(value.reply) ? value.reply : null,
      partialId: typeof value.partialId === "string" ? value.partialId : null,
      waitMs: typeof value.waitMs === "number" ? value.waitMs : null,
      closed: typeof value.closed === "string" ? value.closed : null,
      replies: typeof value.replies === "number" ? value.replies : 0,
      unmatched: Array.isArray(value.unmatched)
        ? value.unmatched
            .filter(
              (u): u is { id: string; code: string } =>
                !!u && typeof u.id === "string" && typeof u.code === "string",
            )
            .map((u) => ({ id: u.id, code: u.code }))
        : [],
    };
  } catch {
    return null;
  }
}
