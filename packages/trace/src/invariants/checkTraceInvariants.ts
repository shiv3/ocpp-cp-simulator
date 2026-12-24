/**
 * Physical and protocol invariants of a recorded session (#1227,
 * docs/entities/trace-check.md): a pure function over trace v1.1 records that
 * returns every violation with the offending records and the numbers.
 */
import {
  checkEnergyIntegral,
  checkEnergyMonotonic,
  checkSoc,
} from "./checks/energy";
import { checkLimits, checkPhases } from "./checks/electrical";
import {
  checkStatusTransitions,
  checkTimestamps,
  checkTransactions,
} from "./checks/protocol";
import { Report } from "./report";
import { transactionSequences } from "./sequences";
import { buildSession, splitByChargePoint } from "./session";
import type {
  CheckOptions,
  CheckResult,
  InvariantId,
  InvariantRecord,
} from "./types";

export function checkTraceInvariants(
  records: readonly InvariantRecord[],
  options: CheckOptions = {},
): CheckResult {
  const report = new Report();
  const on = (id: InvariantId) =>
    options.only === undefined || options.only.includes(id);
  for (const [cpId, refs] of splitByChargePoint(records)) {
    const session = buildSession(cpId, refs, options.ocppVersion);
    const seqs = transactionSequences(session);
    if (on("energy.monotonic")) checkEnergyMonotonic(session, seqs, report);
    if (on("energy.integral"))
      checkEnergyIntegral(session, seqs, options, report);
    if (on("soc.consistent")) checkSoc(session, seqs, options, report);
    if (on("limit.power")) checkLimits(session, options, report);
    if (on("electrical.phases")) checkPhases(session, options, report);
    if (on("meter.timestamps")) checkTimestamps(session, options, report);
    if (on("transaction.order")) checkTransactions(session, report);
    if (on("status.transition")) checkStatusTransitions(session, report);
  }
  return {
    ok: report.violations.length === 0,
    records: records.length,
    violations: report.violations,
    summary: report.summary,
  };
}
