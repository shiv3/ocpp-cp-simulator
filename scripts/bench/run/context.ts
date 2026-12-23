import {
  redactUrlsInText,
  redactUrlUserinfo,
  parseTestTimingOverrides,
  DEFAULT_BENCH_TIMINGS,
} from "../lib.ts";

export const CALL_DURATION_METRIC = "ocppcp_ocpp_call_duration_seconds";
export const CALL_TIMEOUTS_METRIC = "ocppcp_ocpp_call_timeouts_total";
export const PENDING_EVICTIONS_METRIC =
  "ocppcp_ocpp_pending_calls_evicted_total";

// Per-socket concurrency, kept under the daemon's `INFLIGHT_CAP` (64). The
// matching rate budget, the socket count and the fleet ceiling they imply
// live in lib.ts, where `validateOptions` can refuse a run the pool cannot
// sustain (see the README's "Why a socket pool" section).
export const INFLIGHT_PER_SOCKET = 48;

/** The defaults in lib.ts, unless a test-only `FLEET_BENCH_TEST_*` variable
 *  shortens one (#330). Read once, at load, because module constants below
 *  derive from it. An invalid value is kept in {@link TEST_TIMINGS_ERROR} and
 *  thrown as the first thing `main()` does, so it is refused like a bad flag
 *  (`Error: …`, usage, exit 1) before anything is created — and a slow-path
 *  test can never run silently at the real deadlines. */
export let TEST_TIMINGS_ERROR: unknown = null;
export const TEST_TIMINGS = ((): ReturnType<
  typeof parseTestTimingOverrides
> => {
  try {
    return parseTestTimingOverrides(process.env);
  } catch (err) {
    TEST_TIMINGS_ERROR = err;
    return { timings: { ...DEFAULT_BENCH_TIMINGS }, overridden: [] };
  }
})();
export const RPC_TIMEOUT_MS = TEST_TIMINGS.timings.rpcDeadlineMs;

/** Deadline for every HTTP request this script makes (health, `/metrics`).
 *
 *  `fetch` has no timeout of its own, so a daemon that accepts the connection
 *  and then stalls while serving `/metrics` — precisely the condition at the
 *  top of a sweep, which is what this tool exists to reach — used to hang the
 *  run forever: `--settle-timeout` never fired, the measurement never
 *  finished, and the `finally` that deletes the fleet never ran. Generous
 *  relative to a healthy scrape and in the same range as
 *  {@link RPC_TIMEOUT_MS}, so it bounds a hang without failing a slow but
 *  working daemon. */
const HTTP_TIMEOUT_MS = 30_000;

/** `fetch` with a deadline, and with the URL redacted out of any error it
 *  raises — `--daemon-url` may carry userinfo and these messages reach
 *  stderr, which commonly reaches a CI log. */
export async function fetchWithDeadline(
  url: string,
  init: RequestInit,
  what: string,
): Promise<Response> {
  try {
    return await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    throw new Error(
      timedOut
        ? `${what} did not answer within ${HTTP_TIMEOUT_MS / 1000}s (${redactUrlUserinfo(url)}). ` +
            `A daemon that accepts the connection and then stalls under load would ` +
            `otherwise hang this run forever.`
        : // The caught error is redacted too, not just the URL beside it: a
          // failed fetch commonly quotes the original URL verbatim, so
          // redacting one and appending the other put the plaintext password
          // straight back on the line.
          `${what} failed (${redactUrlUserinfo(url)}): ${redactUrlsInText(String(err))}`,
      { cause: err },
    );
  }
}

/** Overall budget for the best-effort `cp.delete` sweep at the end of a run
 *  (and on Ctrl-C). Cleanup used to delete sequentially with the full
 *  {@link RPC_TIMEOUT_MS} per charge point, so a dead daemon turned a 2000-CP
 *  run's teardown into ~19 hours of blocked failure handling and an
 *  unresponsive Ctrl-C. Anything still registered when this elapses is
 *  reported and abandoned. */
export const CLEANUP_BUDGET_MS = 60_000;
/** Concurrent `cp.delete` calls during cleanup. Well under the pool's
 *  per-socket `INFLIGHT_PER_SOCKET`, and the token buckets still pace them. */
export const CLEANUP_CONCURRENCY = 32;
