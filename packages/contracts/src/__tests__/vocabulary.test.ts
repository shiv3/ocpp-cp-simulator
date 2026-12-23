import { describe, expect, it } from "vitest";

import { AUTHORIZATION_STATUSES } from "../authorization";
import { idTokenKey } from "../idTokenKey";
import {
  TIMELINE_DEFAULT_CAPACITY,
  TIMELINE_FORMAT_VERSION,
  TIMELINE_KINDS,
} from "../timeline";

describe("idTokenKey (#452, OCPP IdToken is case insensitive)", () => {
  it("folds ASCII letters to lower case", () => {
    expect(idTokenKey("ABC-def_09")).toBe("abc-def_09");
  });
  it("is idempotent and the empty string stays empty", () => {
    expect(idTokenKey(idTokenKey("MiXeD"))).toBe("mixed");
    expect(idTokenKey("")).toBe("");
  });
  it("folds ASCII only, never by locale or Unicode case rules", () => {
    expect(idTokenKey("\u0130")).toBe("\u0130");
    expect(idTokenKey("\u00C9")).toBe("\u00C9");
    expect(idTokenKey("I")).toBe("i");
  });
  it("treats different spellings of one token as one key", () => {
    expect(idTokenKey("04A1B2")).toBe(idTokenKey("04a1b2"));
  });
});

describe("shared vocabularies", () => {
  it("authorization statuses are unique and include the 1.6 set", () => {
    expect(new Set(AUTHORIZATION_STATUSES).size).toBe(
      AUTHORIZATION_STATUSES.length,
    );
    for (const s of [
      "Accepted",
      "Blocked",
      "Expired",
      "Invalid",
      "ConcurrentTx",
    ]) {
      expect(AUTHORIZATION_STATUSES).toContain(s);
    }
  });
  it("timeline kinds are unique snake_case words and the format version is major.minor", () => {
    expect(new Set(TIMELINE_KINDS).size).toBe(TIMELINE_KINDS.length);
    for (const k of TIMELINE_KINDS) expect(k).toMatch(/^[a-z]+(_[a-z]+)*$/);
    expect(TIMELINE_FORMAT_VERSION).toMatch(/^\d+\.\d+$/);
    expect(TIMELINE_DEFAULT_CAPACITY).toBeGreaterThan(0);
  });
});
