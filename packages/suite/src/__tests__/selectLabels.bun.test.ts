import { describe, expect, it } from "bun:test";
import {
  defaultPrefix,
  selectTemplates,
  unmatchedFilters,
  versionLabel,
} from "../select";
import { template } from "./fakeDriver";

describe("versionLabel", () => {
  it("maps the suite versions to the label templates carry", () => {
    expect(versionLabel("OCPP-1.6J")).toBe("1.6");
    expect(versionLabel("OCPP-2.0.1")).toBe("2.0.1");
    expect(versionLabel("OCPP-2.1")).toBe("2.1");
  });
  it("strips the OCPP- prefix of any other wire name and leaves the rest", () => {
    expect(versionLabel("OCPP-1.5")).toBe("1.5");
    expect(versionLabel("custom")).toBe("custom");
  });
});

describe("defaultPrefix", () => {
  it("is the bundled self-test prefix, none for 2.1", () => {
    expect(defaultPrefix("OCPP-1.6J")).toBe("cert16-");
    expect(defaultPrefix("OCPP-2.0.1")).toBe("cert201-");
    expect(defaultPrefix("OCPP-2.1")).toBeNull();
  });
});

describe("selectTemplates edge cases", () => {
  const all = [
    template("cert16-a", { tags: ["rpc"] }),
    template("cert16-b"),
    template("other-c", { tags: ["rpc", "slow"] }),
    template("cert201-a", { ocppVersions: ["2.0.1"] }),
    template("multi", { ocppVersions: ["1.6", "2.0.1"], tags: ["rpc"] }),
  ];
  const ids = (o: Parameters<typeof selectTemplates>[1]): string[] =>
    selectTemplates(all, o).map((t) => t.id);

  it("never returns a template written for another version, even when selected", () => {
    expect(ids({ version: "OCPP-1.6J", select: ["cert201"] })).toEqual([]);
  });
  it("keeps catalogue order and accepts a template written for several versions", () => {
    expect(ids({ version: "OCPP-2.0.1", select: ["a", "multi"] })).toEqual([
      "cert201-a",
      "multi",
    ]);
  });
  it("combines --select and --tag as an intersection", () => {
    expect(
      ids({ version: "OCPP-1.6J", select: ["other", "multi"], tags: ["slow"] }),
    ).toEqual(["other-c"]);
  });
  it("requires every tag, and a template without tags never matches", () => {
    expect(ids({ version: "OCPP-1.6J", tags: ["rpc", "slow"] })).toEqual([
      "other-c",
    ]);
    expect(ids({ version: "OCPP-1.6J", tags: ["nope"] })).toEqual([]);
  });
  it("empty filter arrays mean the default set", () => {
    expect(ids({ version: "OCPP-1.6J", select: [], tags: [] })).toEqual([
      "cert16-a",
      "cert16-b",
    ]);
  });
});

describe("unmatchedFilters edge cases", () => {
  const all = [template("cert16-a", { tags: ["rpc"] })];
  it("is empty when every value matches", () => {
    expect(
      unmatchedFilters(all, {
        version: "OCPP-1.6J",
        select: ["cert16"],
        tags: ["rpc"],
      }),
    ).toEqual([]);
  });
  it("reports an empty string as unmatched (it would select everything)", () => {
    expect(
      unmatchedFilters(all, { version: "OCPP-1.6J", select: [""], tags: [""] }),
    ).toEqual(['--select ""', '--tag ""']);
  });
  it("only looks at templates of the version", () => {
    expect(
      unmatchedFilters(all, { version: "OCPP-2.0.1", select: ["cert16"] }),
    ).toEqual(['--select "cert16"']);
  });
  it("quotes values safely", () => {
    expect(
      unmatchedFilters(all, { version: "OCPP-1.6J", tags: ['a"b\n'] }),
    ).toEqual(['--tag "a\\"b\\n"']);
  });
});
