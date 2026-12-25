import type { ScenarioDefinition } from "./graph";

/**
 * #179 Phase 2b: the kind of check an {@link AssertionSpec} performs against
 * the captured OCPP wire transcript of one scenario run.
 */
export type AssertionType =
  | "ocpp_sent"
  | "ocpp_received"
  | "ocpp_absent"
  | "response_status"
  | "idtag_info_status"
  | "payload_match"
  | "message_order"
  | "message_after"
  | "state_transition"
  | "no_unexpected"
  | "response_time"
  /** Schema 1.14 (#1169): how the CSMS answered a deliberately bad message
   *  sent by a `rawFrame` node. */
  | "callerror_code"
  /** Schema 1.14 (#1169): the CALL was answered with a CALLRESULT (no status
   *  to compare: a Heartbeat). A CALLERROR or no answer fails. */
  | "callresult_received"
  /** Schema 1.15: a quantity of the bound connector (power,
   *  current, limit, SoC, phases, status, limitedBy, energy) at a point or
   *  over a window of the run, read from samples taken during the run. */
  | "station_state"
  /** Schema 1.15: the spacing between consecutive CALLs of an
   *  action lies within bounds, over at least `minCount` of them. */
  | "message_interval"
  /** Schema 1.15: the time from a station event (a reconnect, a
   *  power restore) to the first CALL of an action lies within bounds. */
  | "recovery_time"
  /** Not authorable: the result a run records for CSMS answers that break
   *  the protocol (#1167, `validateResponses` run option). */
  | "response_schema";

/** The quantities a `station_state` assertion reads (schema 1.15). */
export type StationQuantity =
  | "acceptedW"
  | "offeredW"
  | "currentA"
  | "offeredCurrentA"
  | "scheduleLimitW"
  | "boundW"
  | "soc"
  | "activePhases"
  | "status"
  | "limitedBy"
  | "energyWh";

/** Station events an assertion can be anchored at (schema 1.15). */
export type StationEventKind =
  | "connected"
  | "reconnected"
  | "disconnected"
  | "power_lost"
  | "power_restored";

/**
 * Where the window of a `station_state` assertion starts (schema 1.15): the
 * capture time of the `occurrence`-th CALL of `action` in `direction`
 * (default `"sent"`), or the `occurrence`-th station `event` of the run.
 * Absent: the start of the run.
 */
export interface AssertionAnchor {
  action?: string;
  direction?: "sent" | "received";
  event?: StationEventKind;
  /** 0-based; default 0. */
  occurrence?: number;
}

/**
 * How an assertion failure affects the run verdict (#247). "failure"
 * (default): normative OCPP conformance check; failing it fails the run.
 * "warning": compatibility observation (e.g. OCTT quirks); failing it yields
 * a compatibility WARNING, promoted to FAIL only in strict mode.
 */
export type AssertionSeverity = "failure" | "warning";

/**
 * Declarative assertion attached to a {@link ScenarioDefinition}. Evaluated
 * against the run's captured {@link Frame} transcript by
 * `evaluateAssertions` (packages/core/src/cp/application/verification/ScenarioAssertions.ts)
 * once the run ends. Field usage varies by `type` — see that module's
 * mapping doc.
 */
export interface AssertionSpec {
  /** Stable identifier; echoed on the corresponding {@link AssertionResult}. */
  id: string;
  description?: string;
  type: AssertionType;
  /** OCPP action for frame-based assertion types. */
  action?: string;
  direction?: "sent" | "received";
  /** Expected status for response_status / idtag_info_status. */
  status?: string;
  /**
   * Schema 1.14: response_status and idtag_info_status. Every status that
   * passes, for an answer where the specification allows more than one (a
   * DataTransfer for a vendor id the CSMS does not know; an Authorize of an
   * invalid token, Invalid or Unknown). Give it instead of `status`, not
   * with it.
   */
  statuses?: string[];
  /**
   * Nth (0-indexed) occurrence of `action`. Default 0. `payload_match` also
   * takes `"any"` (schema 1.12): it passes when any CALL of `action` matches.
   * `response_time` takes `"any"` and `"all"` (schema 1.14): it passes when
   * any, or every, CALL of `action` was answered within `maxMs`.
   */
  occurrence?: number | "any" | "all";
  /**
   * Longest accepted time, in milliseconds, between a CALL and its answer
   * (response_time, schema 1.14). The bound itself passes.
   */
  maxMs?: number;
  /** Partial subset match against the matched CALL's payload (payload_match). */
  payload?: Record<string, unknown>;
  /**
   * Schema 1.14: payload_match only. Which frame `payload` is matched
   * against: `"call"` (default) the CALL itself, `"response"` the CALLRESULT
   * that answered it (paired by uniqueId). `direction` and `occurrence` still
   * pick the CALL; with `"response"` a CALLERROR or no answer fails, and a
   * failure names the first field that differs.
   */
  of?: "call" | "response";
  /** Expected connector status for state_transition. */
  targetStatus?: string;
  /**
   * Optional connector scope (ocpp_sent, ocpp_received, ocpp_absent,
   * state_transition): only a CALL whose payload names this connector
   * (`connectorId`, or `evse.connectorId` on 2.x) counts. Absent: every
   * connector of the station counts, as before. Other types refuse it.
   */
  connectorId?: number;
  /**
   * Optional EVSE scope (2.x; same types as `connectorId`): only a CALL whose
   * payload names this EVSE (`evseId` or `evse.id`) counts.
   */
  evseId?: number;
  /** Set of actions that must not appear as a sent CALL (no_unexpected). */
  actions?: string[];
  /** Reference frame matcher for message_order / message_after. */
  before?: { action: string; direction?: "sent" | "received" };
  after?: { action: string; direction?: "sent" | "received" };
  /** How an assertion failure affects the run verdict. Default "failure". */
  severity?: AssertionSeverity;
  /**
   * callerror_code (schema 1.14): id of the `rawFrame` node whose outcome is
   * judged.
   */
  node?: string;
  /**
   * callerror_code: the error codes that pass. The sets are data on purpose:
   * which codes a specification allows for a case is a decision a reviewer
   * can change without touching the evaluator.
   */
  errorCodes?: string[];
  /** callerror_code: error codes that are accepted with a warning. */
  warnCodes?: string[];
  /**
   * callerror_code: what a socket closed by the CSMS instead of an answer
   * counts as. Default "failure" (the specification requires an answer).
   */
  onClosed?: AssertionSeverity;
  /**
   * callerror_code: what silence (no answer, socket still open) counts as.
   * Default "failure".
   */
  onNoAnswer?: AssertionSeverity;
  /** station_state (schema 1.15): the quantity judged. */
  quantity?: StationQuantity;
  /**
   * station_state: the value must be this. A number compares within
   * `tolerance` when one is given, else exactly; a string or `null` (no SoC
   * yet, no schedule limit) compares exactly.
   */
  equals?: number | string | null;
  /** station_state: inclusive bounds; the value must be a number. */
  min?: number;
  max?: number;
  /** station_state: slack around a numeric `equals`; the larger one applies. */
  tolerance?: { abs?: number; pct?: number };
  /**
   * station_state: `"at"` (default) judges the value at one instant,
   * `"holds"` every value over `durationMs`, `"reaches"` the first value
   * that passes within `durationMs`.
   */
  window?: "at" | "holds" | "reaches";
  /** station_state: where the instant or the window starts. */
  anchor?: AssertionAnchor;
  /** station_state: station-clock ms from the anchor to the instant or the
   *  start of the window. Default 0. */
  afterMs?: number;
  /** station_state: the window length in station-clock ms (holds, reaches). */
  durationMs?: number;
  /**
   * message_interval: the shortest accepted spacing; recovery_time: the
   * shortest accepted recovery. Station-clock ms; the bound itself passes.
   * (`maxMs` is the longest, as for response_time.)
   */
  minMs?: number;
  /** message_interval: the fewest CALLs that must be seen. Default 2. */
  minCount?: number;
  /** recovery_time: the station event the time is measured from. */
  event?: StationEventKind;
}

/**
 * What a scenario needs from the CSMS to run its intended path (schema 1.12).
 * Machine-readable twin of the template description: an operator, a CSMS test
 * harness or an MCP client reads it to know which CSMS-initiated calls to send
 * and which answers to give, without opening the scenario graph.
 *
 * Payload examples may hold placeholders written as strings: `<transactionId>`
 * (the id the CSMS gave the running transaction), `<now+Ns>` (an ISO-8601
 * time N seconds from now), `<uploadUrl>` / `<firmwareUrl>` (a URL the CSMS
 * operator hosts). Everything else is literal.
 */
export interface CsmsExpectations {
  /**
   * CSMS-initiated calls the scenario waits for, in the order it waits for
   * them. Empty or absent: the scenario needs no CSMS-initiated call.
   */
  calls?: CsmsExpectedCall[];
  /**
   * Answers the CSMS must give to a call the charge point makes (an
   * Authorize outcome, a DataTransfer status). A call matching none of them
   * is answered the usual way (accepted).
   */
  answers?: CsmsExpectedAnswer[];
  /**
   * Charge-point-side steps outside the CSMS that a status-triggered scenario
   * waits for (plug in, start a transaction, ...), as simulator commands.
   */
  simulatorSteps?: CsmsSimulatorStep[];
  /** Free text: what is optional, what the run does when nothing is sent. */
  note?: string;
  /**
   * The id tokens the scenario uses (`tagId`, `idTag`, `idToken`), each with
   * the role it plays: `valid`, `invalid`, `expired`, `blocked`, or
   * `list_a` / `list_b` / `list_c` (the entries of a local authorization
   * list). A run that has a token for a role (the suite's profile, under
   * `id_tokens`) replaces the scenario's token by it, wherever it stands;
   * without one the scenario's own token stays.
   */
  tokens?: Record<string, string>;
}

export interface CsmsExpectedCall {
  /** OCPP action the CSMS sends (e.g. `RemoteStartTransaction`). */
  action: string;
  /** Id of the scenario node that waits for this call. */
  node?: string;
  /** A payload that takes the intended path (version-specific wire shape). */
  example?: Record<string, unknown>;
  /** The status the charge point answers with when it takes the intended path. */
  expectedStatus?: string;
  /** The scenario does not need this call: without it a timeout edge runs. */
  optional?: boolean;
  note?: string;
}

export interface CsmsExpectedAnswer {
  /** OCPP action the charge point sends (e.g. `Authorize`). */
  action: string;
  /** Partial match on the request payload that selects this rule. */
  when?: Record<string, unknown>;
  /** Payload of the CALLRESULT the CSMS must answer with. */
  respond: Record<string, unknown>;
  note?: string;
}

export interface CsmsSimulatorStep {
  /** Control-plane command (e.g. `ev_plug_in`, `start_transaction`). */
  command: string;
  params?: Record<string, unknown>;
  /** Node the step unblocks, when there is one. */
  node?: string;
  note?: string;
}

/** Outcome of evaluating one {@link AssertionSpec} against a run's transcript. */
export type AssertionStatus = "passed" | "failed" | "skipped" | "blocked";

export interface AssertionResult {
  id: string;
  type: AssertionType;
  status: AssertionStatus;
  description: string;
  /** Explanation of what was/wasn't found; set on failure. */
  detail?: string;
  /** How this assertion failure affects the verdict. */
  severity: AssertionSeverity;
  /**
   * response_time (schema 1.14): the measured CALL-to-answer time in
   * milliseconds, also on a failure. With `occurrence: "any"` the fastest
   * answer, with `"all"` the slowest. Absent when nothing was measured (no
   * such CALL, no answer).
   */
  measuredMs?: number;
  /**
   * station_state, message_interval, recovery_time (schema 1.15): what was
   * measured and against which bound, on a pass and on a failure, e.g.
   * `acceptedW = 6900 at +5.000 s; expected <= 7000`.
   */
  evidence?: string;
  /**
   * #240: transcript frames this result is about — the `seq` (capture-order
   * index) of each frame that satisfied the check (on pass) or triggered the
   * failure (e.g. the unexpected CALL for `ocpp_absent`). Join against
   * {@link ScenarioRunResult.transcript}'s `seq` to point a failed assertion
   * at the relevant messages. Absent when no frame is relevant (e.g. a
   * "never sent" miss, or a malformed spec).
   */
  frameRefs?: number[];
}

/** Overall pass/fail verdict for one scenario run, rolled up from its
 *  {@link AssertionResult}s (see `computeVerdict`). */
export type ScenarioVerdict = "PASS" | "FAIL" | "BLOCKED" | "SKIPPED";

/** Compatibility-only verdict for warning-severity assertions (see `computeVerdictSummary`). */
export type CompatibilityVerdict = "PASS" | "WARNING" | "FAIL" | "SKIPPED";

/**
 * Minimal runtime shape check for a value read from an operator-supplied
 * file (`load_scenario`/`run_scenario_file --file <path>`). The daemon
 * accepts any path the caller names, so without this guard `JSON.parse`
 * output was accepted via a bare `as ScenarioDefinition` cast — any
 * readable JSON file on the host, not just an actual scenario, would be
 * stored and become retrievable through `get_scenario`/`list_scenarios`.
 * This only checks the fields required to identify a scenario; full
 * per-node validation still happens downstream when the scenario runs.
 */
export function isScenarioDefinitionShape(
  value: unknown,
): value is ScenarioDefinition {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    typeof v.name === "string" &&
    (v.targetType === "chargePoint" || v.targetType === "connector") &&
    Array.isArray(v.nodes) &&
    Array.isArray(v.edges)
  );
}
