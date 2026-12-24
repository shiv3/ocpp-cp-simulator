import { describe, expect, it } from "vitest";
import {
  cacheEntry,
  cacheSize,
  effectiveStatus,
  normalizeCache,
  removeCacheEntry,
  restoreCache,
  upsertCacheEntry,
  type AuthorizationCacheEntry,
  type AuthorizationCacheState,
} from "../authorizationCache";

const T0 = Date.parse("2026-10-29T12:00:00Z");

function fill(
  entries: Array<[string, string, number]>,
  max = 100,
): AuthorizationCacheState | undefined {
  let state: AuthorizationCacheState | undefined;
  for (const [idToken, status, at] of entries) {
    state = upsertCacheEntry(state, { idToken, status }, at, max).next;
  }
  return state;
}

describe("authorization cache slice", () => {
  it("is plain JSON, and absent while empty", () => {
    const state = fill([["A", "Accepted", T0]]);
    expect(JSON.parse(JSON.stringify(state))).toEqual(state);
    expect(normalizeCache({ entries: {} })).toBeUndefined();
    expect(cacheSize(undefined)).toBe(0);
  });

  it("keeps the insertion time of an update and the spelling last received", () => {
    const first = upsertCacheEntry(
      undefined,
      { idToken: "ABC", status: "Accepted", expiresAt: T0 + 1, parentId: "P" },
      T0,
      10,
    );
    expect(first.deleted).toEqual([]);
    const second = upsertCacheEntry(
      first.next,
      { idToken: "abc", status: "Blocked" },
      T0 + 5,
      10,
    );
    expect(second.deleted).toEqual(["ABC"]);
    expect(second.entry).toEqual({
      idToken: "abc",
      status: "Blocked",
      insertedAt: T0,
      updatedAt: T0 + 5,
    });
    expect(cacheSize(second.next)).toBe(1);
    expect(cacheEntry(second.next, "ABC")).toBe(second.entry);
  });

  it("evicts NOT-valid entries first, then the oldest valid one, and names the rows", () => {
    const state = fill(
      [
        ["old-ok", "Accepted", T0],
        ["bad", "Blocked", T0 + 1],
        ["new-ok", "Accepted", T0 + 2],
      ],
      3,
    )!;
    const afterBad = upsertCacheEntry(
      state,
      { idToken: "x", status: "Accepted" },
      T0 + 3,
      3,
    );
    expect(afterBad.deleted).toEqual(["bad"]);
    expect(Object.keys(afterBad.next.entries).sort()).toEqual([
      "~new-ok",
      "~old-ok",
      "~x",
    ]);
    const afterOk = upsertCacheEntry(
      afterBad.next,
      { idToken: "y", status: "Accepted" },
      T0 + 4,
      3,
    );
    expect(afterOk.deleted).toEqual(["old-ok"]);
  });

  it("counts an Accepted entry whose expiry has passed as NOT valid", () => {
    expect(effectiveStatus({ status: "Accepted", expiresAt: T0 }, T0)).toBe(
      "Expired",
    );
    expect(effectiveStatus({ status: "Accepted", expiresAt: T0 }, T0 - 1)).toBe(
      "Accepted",
    );
    expect(effectiveStatus({ status: "Blocked", expiresAt: T0 }, T0 + 1)).toBe(
      "Blocked",
    );
    const state = upsertCacheEntry(
      undefined,
      { idToken: "gone", status: "Accepted", expiresAt: T0 },
      T0 - 10,
      2,
    ).next;
    const full = upsertCacheEntry(
      state,
      { idToken: "fresh", status: "Accepted" },
      T0 - 5,
      2,
    ).next;
    expect(
      upsertCacheEntry(full, { idToken: "n", status: "Accepted" }, T0 + 1, 2)
        .deleted,
    ).toEqual(["gone"]);
  });

  it("removes one entry, and does not change what it was given", () => {
    const state = fill([
      ["a", "Accepted", T0],
      ["b", "Accepted", T0],
    ])!;
    const before = JSON.stringify(state);
    const removed = removeCacheEntry(state, "A");
    expect(removed.removed?.idToken).toBe("a");
    expect(cacheSize(removed.next)).toBe(1);
    expect(removeCacheEntry(removed.next, "b").next).toBeUndefined();
    expect(removeCacheEntry(state, "zz").removed).toBeUndefined();
    expect(JSON.stringify(state)).toBe(before);
  });

  it("restores rows spelt differently as one entry: the newest wins", () => {
    const row = (idToken: string, status: string, at: number) =>
      ({
        idToken,
        status,
        insertedAt: at,
        updatedAt: at,
      }) satisfies AuthorizationCacheEntry;
    const restored = restoreCache([
      row("ABC", "Accepted", T0),
      row("abc", "Blocked", T0 + 1000),
      row("Abc", "Invalid", T0 + 500),
      row("other", "Accepted", T0),
    ]);
    expect(cacheSize(restored.next)).toBe(2);
    expect(cacheEntry(restored.next, "ABC")?.status).toBe("Blocked");
    expect([...restored.shadowed].sort()).toEqual(["ABC", "Abc"]);
    expect(restoreCache([]).next).toBeUndefined();
  });

  it("treats __proto__ as an identifier", () => {
    const state = fill([["__proto__", "Accepted", T0]]);
    expect(cacheEntry(state, "__PROTO__")?.status).toBe("Accepted");
    expect(
      cacheEntry(JSON.parse(JSON.stringify(state)), "__proto__")?.status,
    ).toBe("Accepted");
  });
});
