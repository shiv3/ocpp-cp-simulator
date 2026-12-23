import { MIN_LOG_MAX_ROWS_PER_CP } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/LogRepository";

/** Environment variable form of `--log-db-max-rows-per-cp`; the flag wins. */
export const LOG_DB_MAX_ROWS_ENV = "OCPP_CP_LOG_DB_MAX_ROWS_PER_CP";

/**
 * Parses a `--log-db-max-rows-per-cp` / environment value: a whole number
 * >= 0. Returns `null` for anything else (negative, fractional, empty, text).
 * 0 and values below the minimum are raised to the minimum later, by the
 * repository, because persistence is never switched off.
 */
export function parseLogDbMaxRows(value: string | undefined): number | null {
  if (value === undefined || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

/** The message of a rejected value, shared by the flag and the variable. */
export function logDbMaxRowsProblem(source: string): string {
  return `Error: ${source} requires a whole number >= 0 (0 means the minimum, ${MIN_LOG_MAX_ROWS_PER_CP} rows)\n`;
}
