/**
 * Pairs every CALL of a trace with its reply, the one rule the replay planner
 * and the scenario converter share.
 *
 * A real station restarts its message id counter after a reboot, and some use
 * one constant id, so an id alone does not identify an exchange. A CALL is
 * paired with the first reply of its id, in the opposite direction, that comes
 * after it and before the same id is used by another CALL in the same
 * direction. A reply that no open CALL of its id waits for belongs to no CALL
 * and is left out.
 */
interface PairRecord {
  readonly direction: string;
  readonly messageType: string;
  readonly messageId?: string;
}

/** Record index of a CALL -> record index of its reply. CALLs without one are absent. */
export function pairReplies(
  records: readonly PairRecord[],
): Map<number, number> {
  const replyOf = new Map<number, number>();
  /** Open CALLs by "direction of the CALL|id". */
  const open = new Map<string, number>();
  records.forEach((r, i) => {
    if (r.messageId === undefined) return;
    if (r.messageType === "CALL") {
      open.set(`${r.direction}|${r.messageId}`, i);
    } else if (
      r.messageType === "CALLRESULT" ||
      r.messageType === "CALLERROR"
    ) {
      const callDirection =
        r.direction === "csms-to-cp" ? "cp-to-csms" : "csms-to-cp";
      const key = `${callDirection}|${r.messageId}`;
      const call = open.get(key);
      if (call !== undefined) {
        replyOf.set(call, i);
        open.delete(key);
      }
    }
  });
  return replyOf;
}
