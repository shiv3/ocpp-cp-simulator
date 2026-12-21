import { SetupError, type Station } from "./driver";

export interface GateOptions {
  /** Pending answers retried before giving up. Default 3. */
  readonly maxPendingRetries?: number;
  /**
   * The wait after a Pending answer that gave no interval, seconds. Default
   * 10: OCPP leaves the interval to the CSMS, and a station that is not told
   * one asks again at a modest pace.
   */
  readonly defaultIntervalSeconds?: number;
  /** Bounds of the wait between two BootNotifications, seconds. Default 1-30. */
  readonly minIntervalSeconds?: number;
  readonly maxIntervalSeconds?: number;
  /** How long to wait for one answer, milliseconds. Default 30 000. */
  readonly bootTimeoutMs?: number;
  /** Replaceable for tests. */
  readonly sleep?: (ms: number) => Promise<void>;
}

/** The wait after a Pending answer without an interval (seconds). */
export const DEFAULT_PENDING_INTERVAL_SECONDS = 10;

const realSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** The wait before the next BootNotification: the CSMS's interval, clamped. */
export function pendingWaitSeconds(
  intervalSeconds: number,
  min: number,
  max: number,
  fallback = DEFAULT_PENDING_INTERVAL_SECONDS,
): number {
  const given =
    Number.isFinite(intervalSeconds) && intervalSeconds > 0
      ? intervalSeconds
      : fallback;
  return Math.min(max, Math.max(min, given));
}

/**
 * Registration is a setup step (OCPP 1.6 section 4.2, 2.0.1 B01-B03): Accepted
 * continues; Pending is retried after the CSMS's interval (clamped to 1-30 s)
 * up to three times; Rejected, no answer, or Pending after the last retry stop
 * the run with a SetupError.
 */
export async function awaitRegistration(
  station: Station,
  options: GateOptions = {},
): Promise<void> {
  const maxRetries = options.maxPendingRetries ?? 3;
  const min = options.minIntervalSeconds ?? 1;
  const max = options.maxIntervalSeconds ?? 30;
  const bootTimeoutMs = options.bootTimeoutMs ?? 30_000;
  const sleep = options.sleep ?? realSleep;
  let retries = 0;
  for (;;) {
    const answer = await station.nextBootAnswer(bootTimeoutMs);
    if (!answer) {
      throw new SetupError(
        `no BootNotification answer from the CSMS within ${Math.round(bootTimeoutMs / 1000)} s`,
      );
    }
    if (answer.status === "Accepted") return;
    if (answer.status === "Error") {
      throw new SetupError(
        `the CSMS answered BootNotification with the error ${answer.errorCode ?? "(no code)"}`,
      );
    }
    if (answer.status === "Rejected") {
      throw new SetupError(
        "the CSMS rejected the station (BootNotification Rejected)",
      );
    }
    if (retries >= maxRetries) {
      throw new SetupError(
        `the CSMS still answered BootNotification Pending after ${maxRetries} retries`,
      );
    }
    retries++;
    await sleep(
      pendingWaitSeconds(
        answer.intervalSeconds,
        min,
        max,
        options.defaultIntervalSeconds,
      ) * 1000,
    );
    await station.resendBoot();
  }
}
