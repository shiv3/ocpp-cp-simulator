/**
 * The `callerror_code` assertion (schema 1.14, #1169): how the CSMS answered a
 * deliberately bad message that a `rawFrame` node sent.
 *
 * The verdict of one case, from what came back:
 * - a CALLERROR with a code in `errorCodes`: passed;
 * - a CALLERROR with a code in `warnCodes`: failed with severity warning;
 * - a CALLERROR with any other code: failed;
 * - a CALLRESULT: failed (a bad message must never be accepted);
 * - the CSMS closed the socket instead of answering: failed, with the
 *   severity `onClosed` (default failure);
 * - nothing came back and the socket stayed open: failed, with the severity
 *   `onNoAnswer` (default failure).
 * A CALLERROR whose message id is neither the id of the frame nor "-1" (what
 * OCPP-J 2.0.1 Part 4 4.2.3 asks for when the id could not be read) passes
 * only as a warning.
 *
 * The code sets live in the template, not here: which codes a specification
 * allows for a case is a decision a reviewer changes in the JSON.
 */

import type { AssertionResult, AssertionSpec } from "../scenario/ScenarioTypes";
import { redactSensitiveText } from "../../shared/redaction";
import { frameIndices, makeResult, numericOccurrence } from "./assertionResult";
import { findAllCalls, findCall, findResponseFor, type Frame } from "./ocpp";
import type { RawFrameOutcomeRecord } from "./rawFrameOutcome";

/** The message id an unreadable frame is answered with (OCPP-J 2.0.1 4.2.3). */
export const UNREADABLE_MESSAGE_ID = "-1";
const MAX_TEXT = 200;

function shown(text: unknown): string {
  const redacted = redactSensitiveText(String(text));
  return redacted.length > MAX_TEXT
    ? `${redacted.slice(0, MAX_TEXT)}…`
    : redacted;
}

function stringList(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((v) => typeof v === "string")
    ? (value as string[])
    : null;
}

/** These two assertions have no "any" or "all": say so instead of guessing. */
function rejectOccurrence(spec: AssertionSpec): AssertionResult | undefined {
  if (spec.occurrence !== "all" && spec.occurrence !== "any") return undefined;
  return makeResult(
    spec,
    "failed",
    spec.description ?? `assertion ${spec.id}`,
    `occurrence "${spec.occurrence}" is not supported by ${spec.type}`,
  );
}

export function evaluateCallErrorCode(
  spec: AssertionSpec,
  outcomes: readonly RawFrameOutcomeRecord[],
): AssertionResult {
  const unsupported = rejectOccurrence(spec);
  if (unsupported) return unsupported;
  const fallback = spec.description ?? `assertion ${spec.id}`;
  const accepted = stringList(spec.errorCodes);
  const warned = spec.warnCodes === undefined ? [] : stringList(spec.warnCodes);
  if (!spec.node || !accepted || accepted.length === 0 || warned === null) {
    return makeResult(
      spec,
      "failed",
      fallback,
      "callerror_code requires 'node' and a non-empty 'errorCodes' list of strings ('warnCodes' must be a list of strings too)",
    );
  }
  const description = `${spec.node}: CALLERROR ${accepted.join(" | ")}`;
  const record = outcomes.filter((o) => o.node === spec.node)[
    numericOccurrence(spec)
  ];
  if (!record) {
    return makeResult(
      spec,
      "failed",
      description,
      `the rawFrame node ${spec.node} recorded no outcome (it did not run, or the run ended before it)`,
    );
  }
  const verdict = (
    status: "passed" | "failed",
    severity: "failure" | "warning",
    detail: string,
  ): AssertionResult => ({
    ...makeResult(spec, status, description, detail),
    severity,
  });

  const reply = record.reply;
  if (reply) {
    if (reply[0] === 3) {
      return verdict(
        "failed",
        "failure",
        `the CSMS answered with a CALLRESULT (${shown(JSON.stringify(reply[2]))}); a message like this must be answered with a CALLERROR`,
      );
    }
    const code = typeof reply[2] === "string" ? reply[2] : String(reply[2]);
    const answered = `CALLERROR ${shown(code)}${
      reply[3] ? ` "${shown(reply[3])}"` : ""
    }`;
    const id = reply[1];
    // "-1" answers a frame whose id cannot be read (OCPP-J 2.0.1 Part 4
    // 4.2.3; OCPP-J 1.6 has no such rule): a frame that is not valid JSON.
    // For a frame with a readable id it is the wrong id.
    const idOk =
      id === record.messageId ||
      id === record.partialId ||
      (id === UNREADABLE_MESSAGE_ID && record.messageId === null);
    const frameId = record.messageId ?? record.partialId;
    const idNote = idOk
      ? ""
      : ` with message id ${JSON.stringify(id)} (${
          frameId === null
            ? "the id of the frame cannot be read"
            : `the id of the frame is ${JSON.stringify(frameId)}`
        }; "${UNREADABLE_MESSAGE_ID}" is for a frame whose id cannot be read, OCPP-J 2.0.1 Part 4 4.2.3, OCPP-J 1.6 has no such rule)`;
    const closedAfter =
      record.closed === null
        ? ""
        : `; the CSMS then closed the WebSocket (${shown(record.closed)})`;
    if (accepted.includes(code)) {
      return idOk
        ? verdict(
            "passed",
            spec.severity ?? "failure",
            `${answered}${closedAfter}`,
          )
        : verdict("failed", "warning", `${answered}${idNote}${closedAfter}`);
    }
    if (warned.includes(code)) {
      return verdict(
        "failed",
        "warning",
        `${answered}${idNote}: allowed, but not the code the specification names (${accepted.join(", ")})${closedAfter}`,
      );
    }
    return verdict(
      "failed",
      "failure",
      `${answered}${idNote}: expected ${accepted.join(" or ")}${
        warned.length > 0 ? ` (tolerated: ${warned.join(", ")})` : ""
      }${closedAfter}`,
    );
  }
  if (record.closed !== null) {
    return verdict(
      "failed",
      spec.onClosed ?? "failure",
      `the CSMS closed the WebSocket (${shown(record.closed)}) instead of answering with a CALLERROR`,
    );
  }
  const waited = record.waitMs === null ? "" : ` within ${record.waitMs} ms`;
  const stray =
    record.unmatched.length > 0
      ? `; a CALLERROR with another id arrived meanwhile (${record.unmatched
          .map((u) => `${shown(u.code)} for ${JSON.stringify(shown(u.id))}`)
          .join(", ")}), which is not taken as the answer`
      : "";
  return verdict(
    "failed",
    spec.onNoAnswer ?? "failure",
    `the CSMS did not answer${waited} and kept the WebSocket open; a CALLERROR was expected${stray}`,
  );
}

/**
 * The `callresult_received` assertion (schema 1.14, #1169): the CALL of
 * `action` was answered with a CALLRESULT, not a CALLERROR and not nothing.
 * It is how a robustness template shows the station is still usable after a
 * bad message (a Heartbeat is answered).
 */
export function evaluateCallResultReceived(
  spec: AssertionSpec,
  frames: readonly Frame[],
): AssertionResult {
  const fallbackDescription = spec.description ?? `assertion ${spec.id}`;
  if (spec.occurrence === "any")
    return rejectOccurrence(spec) as AssertionResult;
  if (!spec.action) {
    return makeResult(
      spec,
      "failed",
      fallbackDescription,
      "callresult_received requires 'action'",
    );
  }
  const direction = spec.direction ?? "sent";
  if (spec.occurrence === "all") {
    // Every CALL of the action, in the direction, was answered with a
    // CALLRESULT (J02.FR.19: "every TransactionEventRequest"); no such CALL
    // fails, so a template that never sent one cannot pass.
    const calls = findAllCalls(frames, direction, spec.action);
    const description = `every ${spec.action} answered with a CALLRESULT`;
    if (calls.length === 0) {
      return makeResult(
        spec,
        "failed",
        description,
        `no ${direction} CALL found for action=${spec.action}`,
      );
    }
    const answers = calls.map((c) => findResponseFor(frames, c));
    const refs = frameIndices(frames, ...calls, ...answers).sort(
      (a, b) => a - b,
    );
    const bad = calls.findIndex((_, i) => answers[i]?.kind !== "callresult");
    if (bad === -1) {
      return makeResult(spec, "passed", description, undefined, refs);
    }
    const answer = answers[bad];
    return makeResult(
      spec,
      "failed",
      description,
      answer?.kind === "callerror"
        ? `${spec.action} CALL ${bad + 1} of ${calls.length} (uniqueId=${calls[bad].uniqueId}) got CALLERROR ${answer.errorCode}: ${shown(answer.errorDescription)}`
        : `${spec.action} CALL ${bad + 1} of ${calls.length} (uniqueId=${calls[bad].uniqueId}) was not answered`,
      refs,
    );
  }
  const occurrence = numericOccurrence(spec);
  const description = `${spec.action} answered with a CALLRESULT`;
  const call = findCall(frames, direction, spec.action, occurrence);
  if (!call) {
    return makeResult(
      spec,
      "failed",
      description,
      `no ${direction} CALL found for action=${spec.action} (occurrence ${occurrence})`,
    );
  }
  const answer = findResponseFor(frames, call);
  const refs = frameIndices(frames, call, answer);
  if (!answer) {
    return makeResult(
      spec,
      "failed",
      description,
      `no response frame found for uniqueId=${call.uniqueId} (${spec.action})`,
      refs,
    );
  }
  if (answer.kind === "callresult") {
    return makeResult(spec, "passed", description, undefined, refs);
  }
  return makeResult(
    spec,
    "failed",
    description,
    `expected CALLRESULT, got CALLERROR ${answer.errorCode}: ${redactSensitiveText(answer.errorDescription)}`,
    refs,
  );
}
