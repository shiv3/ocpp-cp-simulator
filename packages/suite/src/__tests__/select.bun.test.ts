import { describe, expect, it } from "bun:test";
import { selectTemplates, unmatchedFilters } from "../select";
import { template } from "./fakeDriver";

const all = [
  template("cert16-a"),
  template("cert16-b", { tags: ["x"] }),
  template("cert201-a", { ocppVersions: ["2.0.1"] }),
  template("rpc-one", { tags: ["rpc"] }),
  template("cert16-multi", {
    ocppVersions: ["1.6", "2.0.1"],
    tags: ["x", "y"],
  }),
];
const ids = (r: { id: string }[]): string[] => r.map((t) => t.id);

describe("selectTemplates", () => {
  it("defaults to the cert set of the version", () => {
    expect(ids(selectTemplates(all, { version: "OCPP-1.6J" }))).toEqual([
      "cert16-a",
      "cert16-b",
      "cert16-multi",
    ]);
    expect(ids(selectTemplates(all, { version: "OCPP-2.0.1" }))).toEqual([
      "cert201-a",
    ]);
  });

  it("selects nothing by default for 2.1", () => {
    expect(selectTemplates(all, { version: "OCPP-2.1" })).toEqual([]);
  });

  it("matches --select by substring, any of them", () => {
    expect(
      ids(
        selectTemplates(all, { version: "OCPP-1.6J", select: ["-b", "rpc"] }),
      ),
    ).toEqual(["cert16-b", "rpc-one"]);
  });

  it("keeps templates carrying every tag, beyond the default prefix", () => {
    expect(
      ids(selectTemplates(all, { version: "OCPP-1.6J", tags: ["rpc"] })),
    ).toEqual(["rpc-one"]);
    expect(
      ids(selectTemplates(all, { version: "OCPP-1.6J", tags: ["x", "y"] })),
    ).toEqual(["cert16-multi"]);
  });

  it("names the filter values that match nothing of the version", () => {
    expect(
      unmatchedFilters(all, {
        version: "OCPP-1.6J",
        select: ["cert16-a", "nope", ""],
        tags: ["rpc", "ghost"],
      }),
    ).toEqual(['--select "nope"', '--select ""', '--tag "ghost"']);
    // A template of another version does not count as a match.
    expect(
      unmatchedFilters(all, { version: "OCPP-1.6J", select: ["cert201-a"] }),
    ).toEqual(['--select "cert201-a"']);
  });
});
