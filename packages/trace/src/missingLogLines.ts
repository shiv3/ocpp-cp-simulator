// An analysis of stored log lines that do not reach back to the beginning: a
// limit removed the oldest ones, or somebody cleared the log. The detector
// reads the first line kept as the beginning of everything, so what it
// concludes from something that is not there may be wrong. Browser-safe: the
// CLI's `analyze --from-daemon` and the console's Session Analysis share it.

/** What `logs.info` says about the lines before the first one kept. */
export interface MissingLogLines {
  /** `null`: not counted. */
  readonly dropped: number | null;
  readonly cleared: boolean;
}

interface EventLike {
  readonly id: string;
  readonly messageType: string;
  readonly action: string | null;
}
interface SessionLike {
  readonly sessionId: string;
  readonly transactionId: number | null;
  readonly events: readonly EventLike[];
}
interface FailureLike {
  readonly code: string;
  readonly description: string;
  readonly eventIds: readonly string[];
}

export const UNCERTAIN_PREFIX = "Uncertain, older log lines are missing: ";

export function linesAreMissing(
  info: MissingLogLines | null | undefined,
): info is MissingLogLines {
  return info != null && (info.cleared || (info.dropped ?? 0) > 0);
}

const isCall = (event: EventLike, action: string): boolean =>
  event.messageType === "Call" && event.action === action;

export interface UncertainFindings<F, S> {
  /** All failures; the description of an uncertain one says so. */
  readonly failures: F[];
  readonly uncertain: number;
  /** Sessions that began before the first line: their duration is too short. */
  readonly cutSessions: S[];
}

/**
 * Marks what rests on lines that are missing. Everything the detector saw in
 * the lines themselves stays as it is, sessions that lie within them included.
 */
export function markUncertainFindings<
  F extends FailureLike,
  S extends SessionLike,
>(
  events: readonly EventLike[],
  sessions: readonly S[],
  failures: readonly F[],
): UncertainFindings<F, S> {
  const cutSessions = sessions.filter(
    (s) =>
      s.transactionId !== null &&
      !s.events.some((e) => isCall(e, "StartTransaction")),
  );
  const cutEvents = new Set(
    cutSessions.flatMap((s) => s.events.map((e) => e.id)),
  );
  const firstBoot = events.findIndex((e) => isCall(e, "BootNotification"));
  const indexOf = new Map(events.map((e, i) => [e.id, i]));
  const beforeFirstBoot = (id: string): boolean =>
    firstBoot === -1 || (indexOf.get(id) ?? 0) < firstBoot;

  const rests = ({ code, eventIds }: F): boolean => {
    switch (code) {
      // No BootNotification or Authorize before it: it may be in what is gone.
      case "UNEXPECTED_START":
        return true;
      // Judged by the interval of a boot that is gone, or by 60 s without one.
      case "HEARTBEAT_INTERVAL_VIOLATION":
        return eventIds.some(beforeFirstBoot);
      case "SUSPICIOUS_SESSION_DURATION":
        // A session without either end in the lines names no event.
        return eventIds.every((id) => cutEvents.has(id));
      default:
        return false;
    }
  };
  let uncertain = 0;
  const marked = failures.map((failure) => {
    if (!rests(failure)) return failure;
    uncertain++;
    return {
      ...failure,
      description: `${UNCERTAIN_PREFIX}${failure.description}`,
    };
  });
  return { failures: marked, uncertain, cutSessions };
}
