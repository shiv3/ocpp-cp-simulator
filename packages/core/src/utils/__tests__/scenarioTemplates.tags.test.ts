import { describe, expect, it } from "vitest";
import { scenarioTemplates, summarizeTemplate } from "../scenarioTemplates";

describe("template tags (schema 1.14)", () => {
  it("reports no tags for a template that declares none", () => {
    expect(summarizeTemplate(scenarioTemplates[0]!)).not.toHaveProperty("tags");
  });

  it("reports the tags a template declares", () => {
    const base = scenarioTemplates[0]!;
    expect(
      summarizeTemplate({ ...base, tags: ["core", "smoke"] }).tags,
    ).toEqual(["core", "smoke"]);
  });
});
