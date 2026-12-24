import { describe, expect, it } from "bun:test";
import { replaceTokens, tokenReplacements } from "../tokens";

describe("tokenReplacements", () => {
  it("maps the template token to the profile token of its role", () => {
    const map = tokenReplacements(
      { CERT010: "valid", "CERT023-INV": "invalid" },
      { valid: "REAL-1", invalid: "REAL-2" },
    );
    expect([...map]).toEqual([
      ["CERT010", "REAL-1"],
      ["CERT023-INV", "REAL-2"],
    ]);
  });
  it("is empty without roles or without profile tokens", () => {
    expect(tokenReplacements(undefined, { valid: "x" }).size).toBe(0);
    expect(tokenReplacements({ A: "valid" }, undefined).size).toBe(0);
  });
  it("leaves a token alone when the profile has no such role, an empty value or the same token", () => {
    const map = tokenReplacements(
      { A: "valid", B: "blocked", C: "other" },
      { valid: "", blocked: "B" },
    );
    expect(map.size).toBe(0);
  });
  it("does not read inherited object keys as roles", () => {
    const map = tokenReplacements({ A: "toString" }, {});
    expect(map.size).toBe(0);
  });
});

describe("replaceTokens", () => {
  const map = new Map([["CERT010", "REAL-1"]]);
  it("returns the value untouched when there is nothing to replace", () => {
    const v = { a: "CERT010" };
    expect(replaceTokens(v, new Map())).toBe(v);
  });
  it("replaces a whole token in strings, arrays and nested objects", () => {
    expect(
      replaceTokens(
        { idTag: "CERT010", list: ["CERT010", "x"], deep: { t: "CERT010" } },
        map,
      ),
    ).toEqual({
      idTag: "REAL-1",
      list: ["REAL-1", "x"],
      deep: { t: "REAL-1" },
    });
  });
  it("replaces inside a description but not inside a longer word", () => {
    expect(replaceTokens("send CERT010, then CERT010.", map)).toBe(
      "send REAL-1, then REAL-1.",
    );
    expect(replaceTokens("CERT0101 XCERT010 CERT010-2 CERT010_x", map)).toBe(
      "CERT0101 XCERT010 CERT010-2 CERT010_x",
    );
  });
  it("does not touch keys or non-string values", () => {
    expect(replaceTokens({ CERT010: 5, ok: true, n: null }, map)).toEqual({
      CERT010: 5,
      ok: true,
      n: null,
    });
  });
  it("prefers the longest token and treats regex characters literally", () => {
    const m = new Map([
      ["A.B", "dot"],
      ["A.B-INV", "long"],
    ]);
    expect(replaceTokens(["A.B-INV", "A.B", "AxB"], m)).toEqual([
      "long",
      "dot",
      "AxB",
    ]);
  });
  it("does not mutate its input", () => {
    const v = { a: ["CERT010"] };
    replaceTokens(v, map);
    expect(v).toEqual({ a: ["CERT010"] });
  });
});
