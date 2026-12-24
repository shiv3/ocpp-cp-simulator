/**
 * The line a 2.x `MessageTimeout` expiry logs. It has the same shape as the
 * 1.6J watchdog's line (`serialCallQueueV16.ts`), because the daemon's
 * `ocppcp_ocpp_call_timeouts_total` counter matches that shape off the log
 * stream (`CALL_TIMEOUT_LINE` in apps/cli/src/server/metrics/MetricsRecorder.ts).
 * Keep the leading `CALL <id> (<action>) timed out after <n>ms` intact.
 */
export function callTimeoutLineV201(
  messageId: string,
  action: string,
  seconds: number,
): string {
  return `CALL ${messageId} (${action}) timed out after ${Math.round(seconds * 1000)}ms (MessageTimeout, v2.0.1) — releasing the slot`;
}
