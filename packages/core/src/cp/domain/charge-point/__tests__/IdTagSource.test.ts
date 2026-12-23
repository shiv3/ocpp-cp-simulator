import { describe, expect, it } from "vitest";
import { DEFAULT_ID_TAG, IdTagPool } from "../../auth/IdTagPool";
import { IdTagSource } from "../IdTagSource";

// IdTagSource (doc comments in IdTagSource.ts, #299 / #314): the charge
// point's pool of idTags. Without a pool nothing is conjured; a replace is
// refused unless there is a pool and a non-empty list, and keeps the draw
// state. The pool's own draw rules are in auth/__tests__/IdTagPool.test.ts.

function source(pool: IdTagPool | null) {
  const asked: Array<readonly string[]> = [];
  const host = {
    chargePoint: {
      // Public members go through the host so a spy on the charge point
      // sees them; here the host forwards to the source itself.
      canReplaceIdTags: (tags: readonly string[]): boolean => {
        asked.push(tags);
        return src.canReplaceIdTags(tags);
      },
      nextIdTag: (connectorId?: number): string | null =>
        src.nextIdTag(connectorId),
    },
  };
  const src: IdTagSource = new IdTagSource(pool, host);
  return { src, asked };
}

describe("IdTagSource without a pool", () => {
  it("draws nothing, and a control-plane call keeps the historical literal", () => {
    const { src } = source(null);
    expect(src.nextIdTag(1)).toBeNull();
    expect(src.idTagPoolInfo()).toBeNull();
    expect(src.resolveIdTag(undefined, 1)).toBe(DEFAULT_ID_TAG);
  });

  it("refuses to replace, and does not create a pool", () => {
    const { src } = source(null);
    expect(src.canReplaceIdTags(["A"])).toBe(false);
    expect(src.replaceIdTags(["A"])).toBe(false);
    expect(src.nextIdTag()).toBeNull();
  });
});

describe("IdTagSource with a pool", () => {
  it("an explicit tag wins; the pool only fills a gap (#299)", () => {
    const { src } = source(new IdTagPool(["P1", "P2"]));
    expect(src.resolveIdTag("MINE", 1)).toBe("MINE");
    expect(src.resolveIdTag(undefined, 1)).toBe("P1");
  });

  it("an empty list is refused without throwing and leaves the pool as it was", () => {
    const { src } = source(new IdTagPool(["P1", "P2"]));
    expect(src.canReplaceIdTags([])).toBe(false);
    expect(src.replaceIdTags([])).toBe(false);
    expect(src.idTagPoolInfo()?.tags).toEqual(["P1", "P2"]);
  });

  it("a replace asks the charge point first, then swaps the list and keeps the round-robin cursor (#314)", () => {
    const { src, asked } = source(new IdTagPool(["A", "B", "C"]));
    expect(src.nextIdTag()).toBe("A");
    expect(src.nextIdTag()).toBe("B");
    expect(src.replaceIdTags(["X", "Y", "Z"])).toBe(true);
    expect(asked).toEqual([["X", "Y", "Z"]]);
    // The cursor is not reset: the third draw takes index 2 of the new list.
    expect(src.nextIdTag()).toBe("Z");
    expect(src.idTagPoolInfo()).toEqual({
      tags: ["X", "Y", "Z"],
      distribution: "round-robin",
    });
  });

  it("canReplaceIdTags asks without changing anything", () => {
    const { src } = source(new IdTagPool(["A"]));
    expect(src.canReplaceIdTags(["N"])).toBe(true);
    expect(src.idTagPoolInfo()?.tags).toEqual(["A"]);
  });
});
