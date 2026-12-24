/**
 * The log line the OCPP 1.6 serial-CALL watchdog writes when a CALL gets no
 * answer in time (`SerialCallQueueV16`). The daemon's Prometheus recorder
 * counts abandoned CALLs off this exact wording (`CALL_TIMEOUT_LINE` in
 * `apps/cli/src/server/metrics/MetricsRecorder.ts`), so it has one source:
 * this function. The writer uses it, and tests on both sides assert against it.
 */
export function formatCallTimeoutLine(
  messageId: string,
  action: string,
  timeoutMs: number,
): string {
  return `CALL ${messageId} (${action}) timed out after ${timeoutMs}ms — releasing serialization slot`;
}
