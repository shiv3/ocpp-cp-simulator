import { describe, expect, it } from "vitest";
import { violationKind } from "../violationKind";

describe("violationKind", () => {
  it("an empty issue list is a format violation", () => {
    expect(violationKind([])).toBe("format");
  });

  it.each([
    ["structure", "format"],
    ["occurrence", "occurrence"],
    ["type", "type"],
    ["value", "property"],
    ["limit", "format"],
    ["unknown-action", "format"],
  ] as const)("category %s is a %s violation", (category, kind) => {
    expect(violationKind([{ category }])).toBe(kind);
  });

  it("the first issue decides, as it decides the SDK's error code", () => {
    expect(
      violationKind([{ category: "value" }, { category: "structure" }]),
    ).toBe("property");
  });
});
