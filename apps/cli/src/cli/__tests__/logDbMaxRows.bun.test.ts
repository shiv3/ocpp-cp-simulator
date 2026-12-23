import { describe, expect, it } from "bun:test";

import {
  LOG_DB_MAX_ROWS_ENV,
  logDbMaxRowsProblem,
  parseLogDbMaxRows,
} from "../logDbMaxRows";

describe("--log-db-max-rows-per-cp value", () => {
  it.each([
    ["10000", 10000],
    ["0", 0],
    ["100", 100],
    ["250000", 250000],
  ])("accepts %s", (text, rows) => {
    expect(parseLogDbMaxRows(text)).toBe(rows);
  });

  it.each([undefined, "", "-1", "1.5", "1e3", "abc", " 5", "--state-db"])(
    "rejects %p",
    (text) => {
      expect(parseLogDbMaxRows(text)).toBeNull();
    },
  );

  it("names the variable the same way the flag is named", () => {
    expect(LOG_DB_MAX_ROWS_ENV).toBe("OCPP_CP_LOG_DB_MAX_ROWS_PER_CP");
    expect(logDbMaxRowsProblem(LOG_DB_MAX_ROWS_ENV)).toContain(
      "OCPP_CP_LOG_DB_MAX_ROWS_PER_CP requires a whole number >= 0",
    );
  });
});
