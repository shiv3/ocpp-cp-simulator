/** One security event as the station logged it. */
export interface SecurityLogEntry {
  /** ISO 8601, the time the event happened. */
  readonly timestamp: string;
  /** The security event type (2.0.1/2.1 Part 2 Appendices "Security Events",
   *  1.6 security whitepaper), a vendor's own included. */
  readonly type: string;
  readonly techInfo?: string;
}

/** The most entries {@link SecurityLog} keeps; the oldest goes first. */
export const MAX_SECURITY_LOG_ENTRIES = 1000;

/**
 * The station's security log: every security event it raises, critical or
 * not ("SHALL store the security event in a security log", 2.0.1 A04.FR.04,
 * "recommended ... in a rolling format"), and the changes of security
 * parameters (A01.FR.11). A secret is never written to it (A01.FR.12): callers
 * name the parameter, never its value. Kept in memory, per station; GetLog
 * with `logType` `SecurityLog` uploads it (N01.FR.02, 1.6 whitepaper GetLog).
 */
export class SecurityLog {
  private readonly _entries: SecurityLogEntry[] = [];

  constructor(private readonly maxEntries = MAX_SECURITY_LOG_ENTRIES) {}

  record(entry: SecurityLogEntry): void {
    this._entries.push(entry);
    if (this._entries.length > this.maxEntries) this._entries.shift();
  }

  /** The entries, oldest first, within `oldestTimestamp`..`latestTimestamp`
   *  when the request names them (2.0.1 LogParametersType). */
  entries(
    window: { oldestTimestamp?: string; latestTimestamp?: string } = {},
  ): SecurityLogEntry[] {
    const oldest = window.oldestTimestamp
      ? Date.parse(window.oldestTimestamp)
      : NaN;
    const latest = window.latestTimestamp
      ? Date.parse(window.latestTimestamp)
      : NaN;
    return this._entries.filter((entry) => {
      const at = Date.parse(entry.timestamp);
      if (Number.isFinite(oldest) && at < oldest) return false;
      if (Number.isFinite(latest) && at > latest) return false;
      return true;
    });
  }

  /** The upload format: one JSON object per line. */
  toJsonLines(
    window: { oldestTimestamp?: string; latestTimestamp?: string } = {},
  ): string {
    return this.entries(window)
      .map((entry) => `${JSON.stringify(entry)}\n`)
      .join("");
  }
}
