/**
 * csmsResponseValidation.ts -- checks the CSMS's answers in a run's wire
 * transcript (#1167): every CALLRESULT against the response schema of the
 * action of the CALL it answers, every CALLERROR against the frame rules
 * (an error code its OCPP version knows, an `errorDetails` object).
 *
 * Observe only. It reads the frames the {@link TranscriptBuffer} already
 * captured, after the run, so it cannot change how the station handles an
 * answer, what it writes or when. It never throws: a failure of the check
 * itself yields no violations.
 *
 * Everything lives here on purpose. The protocol layer is due to be replaced
 * by an external SDK, and this module needs nothing from it but the wire
 * frames and the vendored schemas.
 */

import {
  OCPPErrorCodeV16,
  OCPPErrorCodeV201,
} from "@ocpp-cp-simulator/ocpp/enums";
import { strictValidationIssues } from "@ocpp-cp-simulator/ocpp/validate";
import {
  OCPP16_RPC_DIALECT,
  OCPP2X_RPC_DIALECT,
  violationKind,
  type ViolationKind,
} from "@ocpp-cp-simulator/ocpp-rpc/index";
import { responseSchema } from "../engine/responseValidation";
import {
  redactSensitiveText,
  redactSensitiveValue,
} from "../../shared/redaction";
import type { AssertionResult } from "../scenario/ScenarioTypes";
import type { Frame } from "./ocpp";

/**
 * What a run does with the violations it finds.
 * - `report`: listed on the run result as information; the verdict is
 *   untouched (the default of every entry point).
 * - `warning`: also a warning-severity assertion result, so the compatibility
 *   verdict reads WARNING.
 * - `failing`: also a failure-severity assertion result, so the run FAILs.
 */
export type ResponseValidationMode = "report" | "warning" | "failing";

export type ResponseViolationKind =
  "schema" | "callerror_code" | "callerror_details";

/** One answer of the CSMS that breaks the protocol. */
export interface ResponseViolation {
  readonly kind: ResponseViolationKind;
  /** The action of the CALL the answer belongs to. */
  readonly action: string;
  readonly uniqueId: string;
  /** Transcript `seq` of the answer. */
  readonly frameRef: number;
  /** Transcript `seq` of the CALL it answers. */
  readonly callRef: number;
  /** Schema violations: the kind of the first (most structural) problem. */
  readonly violation?: ViolationKind;
  /** Schema violations: the error code this OCPP version names for it, the
   *  one a station would answer such a payload with. */
  readonly dialectCode?: string;
  /** What is wrong, redacted, at most {@link MAX_ISSUES} entries. */
  readonly issues: string[];
  /** The offending payload (or error details), redacted and truncated. */
  readonly excerpt?: string;
}

/** The additive `responseValidation` field of a run result. */
export interface ResponseValidationReport {
  readonly mode: ResponseValidationMode;
  /** CSMS answers that were matched to a CALL and judged. */
  readonly checked: number;
  /** CSMS answers whose CALL is not in the transcript (it was sent before
   *  the run began, or the id was already answered): not judged. */
  readonly unmatched: number;
  readonly violations: ResponseViolation[];
}

export const RESPONSE_SCHEMA_ASSERTION_ID = "csms-response-schema";
const MAX_ISSUES = 5;
const MAX_ISSUE_LENGTH = 200;
const MAX_EXCERPT_LENGTH = 200;
const MAX_LISTED_IN_DETAIL = 5;

const CODES_V16: ReadonlySet<string> = new Set(Object.values(OCPPErrorCodeV16));
const CODES_V2X: ReadonlySet<string> = new Set(
  Object.values(OCPPErrorCodeV201),
);

type Dialect = "1.6" | "2.x";

function dialectOf(ocppVersion: string): Dialect | null {
  if (ocppVersion === "OCPP-1.6J") return "1.6";
  if (ocppVersion === "OCPP-2.0.1" || ocppVersion === "OCPP-2.1") return "2.x";
  return null; // SOAP and the retired versions have no JSON frames to judge
}

function excerptOf(value: unknown): string {
  let text: string | undefined;
  try {
    text = JSON.stringify(redactSensitiveValue(value));
  } catch {
    text = undefined;
  }
  text = text ?? String(value);
  return text.length > MAX_EXCERPT_LENGTH
    ? `${text.slice(0, MAX_EXCERPT_LENGTH)}…`
    : text;
}

function cap(text: string): string {
  const redacted = redactSensitiveText(text);
  return redacted.length > MAX_ISSUE_LENGTH
    ? `${redacted.slice(0, MAX_ISSUE_LENGTH)}…`
    : redacted;
}

function isPlainObject(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkResult(
  dialect: Dialect,
  ocppVersion: string,
  action: string,
  payload: unknown,
): Pick<
  ResponseViolation,
  "violation" | "dialectCode" | "issues" | "excerpt"
> | null {
  const schema = responseSchema(action, ocppVersion);
  if (schema === undefined) return null; // no schema bundled: cannot judge
  const issues = strictValidationIssues(schema, payload);
  if (issues.length === 0) return null;
  const violation = violationKind(issues);
  const codes =
    dialect === "1.6"
      ? OCPP16_RPC_DIALECT.violationCodes
      : OCPP2X_RPC_DIALECT.violationCodes;
  return {
    violation,
    dialectCode: codes[violation],
    issues: issues.slice(0, MAX_ISSUES).map((i) => cap(i.message)),
    excerpt: excerptOf(payload),
  };
}

function checkError(
  dialect: Dialect,
  code: string,
  details: unknown,
): Pick<ResponseViolation, "kind" | "issues" | "excerpt"> | null {
  const known = dialect === "1.6" ? CODES_V16 : CODES_V2X;
  if (!known.has(code)) {
    const other = dialect === "1.6" ? CODES_V2X : CODES_V16;
    const spelling = other.has(code)
      ? ` (the other OCPP version's spelling; this one writes ${
          dialect === "1.6"
            ? "FormationViolation / OccurenceConstraintViolation"
            : "FormatViolation / OccurrenceConstraintViolation"
        })`
      : "";
    return {
      kind: "callerror_code",
      issues: [cap(`unknown error code "${code}"${spelling}`)],
    };
  }
  if (!isPlainObject(details)) {
    return {
      kind: "callerror_details",
      issues: ["errorDetails is not a JSON object"],
      excerpt: excerptOf(details),
    };
  }
  return null;
}

/**
 * Judges every answer the CSMS sent in `frames`. `frames` are in capture
 * order and their index is the `seq` the transcript reports, so the refs
 * point at transcript entries.
 *
 * An answer is matched to the latest unanswered CALL the station sent with
 * its id. An answer with no such CALL (sent before the run began, or a second
 * answer to an id already answered) is counted in `unmatched` and not judged.
 * A CALL whose id is reused before it was answered is superseded by the newer
 * one. Returns `null` for a version with no JSON frames.
 */
export function validateCsmsResponses(
  frames: readonly Frame[],
  ocppVersion: string,
): Omit<ResponseValidationReport, "mode"> | null {
  const dialect = dialectOf(ocppVersion);
  if (dialect === null) return null;
  const pending = new Map<string, { action: string; seq: number }>();
  const violations: ResponseViolation[] = [];
  let checked = 0;
  let unmatched = 0;
  frames.forEach((frame, seq) => {
    try {
      if (frame.kind === "call") {
        if (frame.direction === "sent") {
          pending.set(frame.uniqueId, { action: frame.action, seq });
        }
        return;
      }
      if (frame.direction !== "received") return;
      const call = pending.get(frame.uniqueId);
      if (!call) {
        unmatched += 1;
        return;
      }
      pending.delete(frame.uniqueId);
      checked += 1;
      const base = {
        action: call.action,
        uniqueId: frame.uniqueId,
        frameRef: seq,
        callRef: call.seq,
      };
      if (frame.kind === "callresult") {
        const found = checkResult(
          dialect,
          ocppVersion,
          call.action,
          frame.payload,
        );
        if (found) violations.push({ kind: "schema", ...base, ...found });
      } else {
        const found = checkError(dialect, frame.errorCode, frame.errorDetails);
        if (found) violations.push({ ...base, ...found });
      }
    } catch {
      // A frame the check cannot judge is not a violation.
    }
  });
  return { checked, unmatched, violations };
}

/**
 * The assertion result that carries the violations into the verdict, for the
 * `warning` and `failing` modes; `null` when there is nothing to report.
 */
export function responseViolationAssertion(
  report: ResponseValidationReport,
): AssertionResult | null {
  if (report.mode === "report" || report.violations.length === 0) return null;
  const listed = report.violations
    .slice(0, MAX_LISTED_IN_DETAIL)
    .map((v) => `${v.action} ${v.uniqueId}: ${v.issues.join("; ")}`);
  const more = report.violations.length - listed.length;
  return {
    id: RESPONSE_SCHEMA_ASSERTION_ID,
    type: "response_schema",
    status: "failed",
    description: "CSMS CALLRESULT and CALLERROR frames conform to OCPP",
    detail: `${report.violations.length} violation(s): ${listed.join(" | ")}${
      more > 0 ? ` | and ${more} more` : ""
    }`,
    severity: report.mode === "failing" ? "failure" : "warning",
    frameRefs: report.violations.map((v) => v.frameRef),
  };
}
