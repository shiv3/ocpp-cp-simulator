import { describe, expect, it } from "vitest";
import { tokenKey } from "../idToken";
import {
  upsertCacheEntry,
  cacheEntries,
  type AuthorizationCacheState,
} from "../authorizationCache";
import { applyDifferentialUpdate, applyFullUpdate } from "../localAuthList";

const LIMITS = { localAuthListMaxLength: 100, sendLocalListMaxLength: 100 };
const item = (idTag: string) => ({
  idTag,
  idTagInfo: { status: "Accepted" as const },
});

describe("tokenKey", () => {
  it("is never an array index and never __proto__, so a record keeps insertion order", () => {
    const record: Record<string, number> = {};
    ["TAG", "200", "100", "__proto__", "0042"].forEach((id, i) => {
      record[tokenKey(id)] = i;
    });
    expect(Object.keys(record)).toEqual(
      ["TAG", "200", "100", "__proto__", "0042"].map(tokenKey),
    );
    expect(Object.getPrototypeOf(record)).toBe(Object.prototype);
  });

  it("folds ASCII case only", () => {
    expect(tokenKey("AbC")).toBe(tokenKey("abc"));
    expect(tokenKey("É")).not.toBe(tokenKey("é"));
  });
});

describe("all-digit identifiers in the slices", () => {
  it("the local list keeps the order a full update sent, through JSON", () => {
    const update = applyFullUpdate(1, ["TAG", "200", "100"].map(item), LIMITS);
    if (update.status !== "Accepted") throw new Error("refused");
    expect(Object.keys(update.next.entries)).toEqual(
      ["TAG", "200", "100"].map(tokenKey),
    );
    const again = JSON.parse(JSON.stringify(update.next));
    expect(Object.keys(again.entries)).toEqual(
      Object.keys(update.next.entries),
    );
  });

  it("a differential update appends new identifiers after the old ones", () => {
    const first = applyFullUpdate(1, ["TAG", "200"].map(item), LIMITS);
    if (first.status !== "Accepted") throw new Error("refused");
    const second = applyDifferentialUpdate(
      first.next,
      2,
      ["100"].map(item),
      LIMITS,
    );
    if (second.status !== "Accepted") throw new Error("refused");
    expect(Object.keys(second.next.entries)).toEqual(
      ["TAG", "200", "100"].map(tokenKey),
    );
  });

  it("the cache lists in insertion order and evicts the first of a tie", () => {
    const NOW = 1_000;
    let state: AuthorizationCacheState | undefined;
    for (const idToken of ["TAG", "200", "100"]) {
      state = upsertCacheEntry(
        state,
        { idToken, status: "Accepted" },
        NOW,
        3,
      ).next;
    }
    expect(cacheEntries(state).map((e) => e.idToken)).toEqual([
      "TAG",
      "200",
      "100",
    ]);
    const change = upsertCacheEntry(
      state,
      { idToken: "NEW", status: "Accepted" },
      NOW,
      3,
    );
    expect(change.deleted).toEqual(["TAG"]);
    expect(cacheEntries(change.next).map((e) => e.idToken)).toEqual([
      "200",
      "100",
      "NEW",
    ]);
    const again = JSON.parse(JSON.stringify(change.next));
    expect(cacheEntries(again).map((e) => e.idToken)).toEqual([
      "200",
      "100",
      "NEW",
    ]);
  });
});
