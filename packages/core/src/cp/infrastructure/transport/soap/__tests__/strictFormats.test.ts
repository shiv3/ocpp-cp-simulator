import { describe, expect, it } from "vitest";

import { payloadViolation } from "@ocpp-cp-simulator/ocpp/validate";

/**
 * #285 — the formats the refusal gate depends on.
 *
 * It lives here, beside the gate, rather than under `packages/ocpp/src/`: the schema
 * generator does `rm -r` on that whole directory, so a hand-written test
 * there survives exactly until the next `bun run gen:ocpp`.
 *
 * The formats are the SDK validator's (open-ocpp-stack/ocpp-ts#111, lot 4),
 * and every path checks them. What it accepts where a request is *refused*
 * is a contract, so each case below is one an OCPP payload can actually
 * carry, in the 1.6 UpdateFirmware request: `location` is a uri and
 * `retrieveDate` a date-time.
 */
const accepts = (value: { d?: string; u?: string }): boolean =>
  payloadViolation("1.6", "UpdateFirmware", "request", {
    location: value.u ?? "https://host/firmware.bin",
    retrieveDate: value.d ?? "2026-01-01T00:00:00Z",
  }) === null;

describe("date-time", () => {
  it.each([
    ["a plain instant", "2026-01-01T00:00:00Z"],
    ["fractional seconds", "2026-01-01T00:00:00.123Z"],
    ["an offset", "2026-01-01T00:00:00+09:00"],
    ["a leap day", "2024-02-29T00:00:00Z"],
    // RFC 3339 allows it and Date.parse does not, which is one reason this
    // check does not defer to Date.parse.
    ["a leap second", "2016-12-31T23:59:60Z"],
    // The same instant written in +09:00, which is 23:59:60 UTC.
    ["a leap second through an offset", "2017-01-01T08:59:60+09:00"],
  ])("accepts %s", (_label, d) => {
    expect(accepts({ d })).toBe(true);
  });

  it.each([
    // Date.parse would NORMALISE this to March 2 and report success — the
    // other reason.
    ["a day that does not exist", "2026-02-30T00:00:00Z"],
    ["Feb 29 in a common year", "2026-02-29T00:00:00Z"],
    ["hour 24", "2026-01-01T24:00:00Z"],
    ["month 13", "2026-13-01T00:00:00Z"],
    ["no offset at all", "2026-01-01T00:00:00"],
    ["an impossible offset", "2026-01-01T00:00:00+24:00"],
    ["offset minutes past 59", "2026-01-01T00:00:00+09:60"],
    // A leap second exists only at 23:59:60 UTC; midday is not one.
    ["a second 60 that is not a leap second", "2026-01-01T12:00:60Z"],
    ["prose", "not-a-date"],
  ])("refuses %s", (_label, d) => {
    expect(accepts({ d })).toBe(false);
  });
});

describe("uri", () => {
  it.each([
    ["an ftp location", "ftp://host/dir/file.zip"],
    ["an https location", "https://host/a/b"],
    ["a percent-encoded space", "https://host/a%20b"],
  ])("accepts %s", (_label, u) => {
    expect(accepts({ u })).toBe(true);
  });

  it.each([
    // `new URL()` accepts the first two by normalising them, which is why the
    // RFC 3986 character rules are checked before it.
    ["a raw space", "ftp://host/a b"],
    ["a dangling percent", "ftp://host/%"],
    ["a bare word", "not a uri"],
    ["a relative path", "/dir/file.zip"],
    // RFC 3986 is ASCII; `new URL()` would percent-encode this for us rather
    // than object, which is not the same as it being valid.
    ["a raw non-ASCII character", "https://host/é"],
  ])("refuses %s", (_label, u) => {
    expect(accepts({ u })).toBe(false);
  });
});
