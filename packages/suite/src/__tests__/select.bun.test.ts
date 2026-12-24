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

  it("matches =<id> against the whole id only", () => {
    const set = [template("cert16-a"), template("cert16-a-stop")];
    expect(
      ids(
        selectTemplates(set, { version: "OCPP-1.6J", select: ["=cert16-a"] }),
      ),
    ).toEqual(["cert16-a"]);
    expect(
      ids(selectTemplates(set, { version: "OCPP-1.6J", select: ["cert16-a"] })),
    ).toEqual(["cert16-a", "cert16-a-stop"]);
  });

  it("matches * and ? as a glob over the whole id", () => {
    const set = [
      template("cert16-a"),
      template("cert16-a-stop"),
      template("cert16-b"),
      template("cert16.x"),
    ];
    const pick = (s: string): string[] =>
      ids(selectTemplates(set, { version: "OCPP-1.6J", select: [s] }));
    expect(pick("cert16-a*")).toEqual(["cert16-a", "cert16-a-stop"]);
    expect(pick("cert16-?")).toEqual(["cert16-a", "cert16-b"]);
    // Anchored: a glob is not a substring match.
    expect(pick("a*")).toEqual([]);
    // Other regex characters stay literal.
    expect(pick("cert16.*")).toEqual(["cert16.x"]);
    expect(pick("cert16-(a|b)*")).toEqual([]);
  });

  it("reports an exact value or glob that matches nothing", () => {
    expect(
      unmatchedFilters(all, {
        version: "OCPP-1.6J",
        select: ["=cert16", "=cert16-a", "zz*", "cert16-?"],
      }),
    ).toEqual(['--select "=cert16"', '--select "zz*"']);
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

describe("exclude", () => {
  it("drops from the default set", () => {
    expect(
      ids(selectTemplates(all, { version: "OCPP-1.6J", exclude: ["-b"] })),
    ).toEqual(["cert16-a", "cert16-multi"]);
  });

  it("drops from a select / tag result, with the rules of select", () => {
    expect(
      ids(
        selectTemplates(all, {
          version: "OCPP-1.6J",
          select: ["cert16-*"],
          exclude: ["=cert16-a", "multi"],
        }),
      ),
    ).toEqual(["cert16-b"]);
    expect(
      ids(
        selectTemplates(all, {
          version: "OCPP-1.6J",
          tags: ["x"],
          exclude: ["cert16-?"],
        }),
      ),
    ).toEqual(["cert16-multi"]);
  });

  it("can remove everything", () => {
    expect(
      selectTemplates(all, { version: "OCPP-1.6J", exclude: ["cert16"] }),
    ).toEqual([]);
  });

  it("reports an exclude value that matches nothing of the version", () => {
    expect(
      unmatchedFilters(all, {
        version: "OCPP-1.6J",
        exclude: ["cert16-a", "cert201-a", "", "zzz"],
      }),
    ).toEqual(['--exclude "cert201-a"', '--exclude ""', '--exclude "zzz"']);
  });
});
