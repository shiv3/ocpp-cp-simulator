import { describe, expect, it } from "vitest";
import { idTokenKey } from "@ocpp-cp-simulator/contracts/idTokenKey";
import { foldIdToken } from "../idToken";
import {
  applyDifferentialUpdate,
  applyFullUpdate,
  localListEntry,
  localListSize,
  localListVersion,
  normalizeLocalList,
  type LocalAuthListState,
} from "../localAuthList";

const LIMITS = { localAuthListMaxLength: 3, sendLocalListMaxLength: 2 };
const accepted = { status: "Accepted" as const };

function next(update: ReturnType<typeof applyFullUpdate>): LocalAuthListState {
  if (update.status !== "Accepted") throw new Error(update.reason);
  return update.next;
}

describe("local authorization list slice", () => {
  it("folds identifiers as the contracts key does", () => {
    for (const id of ["ABC", "aBc", "Tag-1", "ÄÖ", "__proto__", ""]) {
      expect(foldIdToken(id)).toBe(idTokenKey(id));
    }
  });

  it("is plain JSON after every change", () => {
    const full = next(
      applyFullUpdate(
        4,
        [
          { idTag: "A", idTagInfo: { ...accepted, parentIdTag: "P" } },
          { idTag: "B", idTagInfo: { status: "Blocked", expiryDate: "x" } },
        ],
        LIMITS,
      ),
    );
    expect(JSON.parse(JSON.stringify(full))).toEqual(full);
    const diff = next(
      applyDifferentialUpdate(
        full,
        5,
        [{ idTag: "C", idTagInfo: accepted }],
        LIMITS,
      ),
    );
    expect(JSON.parse(JSON.stringify(diff))).toEqual(diff);
  });

  it("looks identifiers up without regard to case, and keeps the spelling out of the key", () => {
    const state = next(
      applyFullUpdate(1, [{ idTag: "AbC", idTagInfo: accepted }], LIMITS),
    );
    expect(Object.keys(state.entries)).toEqual(["~abc"]);
    expect(localListEntry(state, "ABC")?.status).toBe("Accepted");
    expect(localListEntry(state, "abd")).toBeUndefined();
    expect(localListEntry(undefined, "abc")).toBeUndefined();
  });

  it("treats __proto__ as an identifier, not as the prototype", () => {
    const state = next(
      applyFullUpdate(1, [{ idTag: "__proto__", idTagInfo: accepted }], LIMITS),
    );
    expect(Object.keys(state.entries)).toEqual(["~__proto__"]);
    expect(localListEntry(state, "__PROTO__")?.status).toBe("Accepted");
    expect(localListEntry(state, "constructor")).toBeUndefined();
    const parsed = JSON.parse(JSON.stringify(state)) as LocalAuthListState;
    expect(localListEntry(parsed, "__proto__")?.status).toBe("Accepted");
  });

  it("does not change its input", () => {
    const base = next(
      applyFullUpdate(2, [{ idTag: "A", idTagInfo: accepted }], LIMITS),
    );
    const frozen = JSON.parse(JSON.stringify(base)) as LocalAuthListState;
    applyDifferentialUpdate(
      base,
      3,
      [{ idTag: "A" }, { idTag: "B", idTagInfo: accepted }],
      LIMITS,
    );
    expect(base).toEqual(frozen);
  });

  it("refuses a Full update that GetLocalListVersion could not report", () => {
    const one = [{ idTag: "A", idTagInfo: accepted }];
    const v2 = { ...LIMITS, lowestFullVersion: 1 } as const;
    expect(applyFullUpdate(-1, [], LIMITS).status).toBe("Failed");
    expect(applyFullUpdate(0, one, LIMITS).status).toBe("Failed");
    // 1.6: version 0 is the empty list. An entry without idTagInfo is none.
    expect(applyFullUpdate(0, [{ idTag: "A" }], LIMITS).status).toBe(
      "Accepted",
    );
    // 2.x: version 0 says that no list is installed.
    expect(applyFullUpdate(0, [], v2).status).toBe("Failed");
    expect(applyFullUpdate(1, [], v2).status).toBe("Accepted");
  });

  it("refuses an update past its limits or version and says why", () => {
    const base = next(
      applyFullUpdate(
        2,
        [
          { idTag: "A", idTagInfo: accepted },
          { idTag: "B", idTagInfo: accepted },
        ],
        LIMITS,
      ),
    );
    const tooMany = [
      { idTag: "1", idTagInfo: accepted },
      { idTag: "2", idTagInfo: accepted },
      { idTag: "3", idTagInfo: accepted },
    ];
    expect(applyFullUpdate(1, tooMany, LIMITS)).toMatchObject({
      status: "Failed",
      reason: expect.stringContaining("SendLocalListMaxLength"),
    });
    expect(
      applyFullUpdate(1, tooMany, {
        localAuthListMaxLength: 2,
        sendLocalListMaxLength: 5,
      }),
    ).toMatchObject({
      status: "Failed",
      reason: expect.stringContaining("LocalAuthListMaxLength"),
    });
    expect(applyDifferentialUpdate(base, 2, [], LIMITS)).toMatchObject({
      status: "VersionMismatch",
    });
    expect(
      applyDifferentialUpdate(
        base,
        3,
        [
          { idTag: "C", idTagInfo: accepted },
          { idTag: "D", idTagInfo: accepted },
        ],
        LIMITS,
      ),
    ).toMatchObject({
      status: "Failed",
      reason: expect.stringContaining("post-merge size 4"),
    });
  });

  it("is absent while it holds nothing at version 0, and present with a version alone", () => {
    expect(
      normalizeLocalList(next(applyFullUpdate(0, [], LIMITS))),
    ).toBeUndefined();
    const empty = normalizeLocalList(next(applyFullUpdate(7, [], LIMITS)));
    expect(empty).toEqual({ version: 7, entries: {} });
    expect(localListVersion(empty)).toBe(7);
    expect(localListSize(empty)).toBe(0);
    expect(localListVersion(undefined)).toBe(0);
  });
});
