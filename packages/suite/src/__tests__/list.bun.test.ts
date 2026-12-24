import { describe, expect, it } from "bun:test";
import { listTemplateInfos } from "../list";
import { template } from "./fakeDriver";

const all = [
  template("cert16-a", { tags: ["x"], specRefs: ["R1"] }),
  template("cert201-a", {
    ocppVersions: ["2.0.1"],
    needs: { hooks: ["h"], profileKeys: ["id_tokens.valid"] },
  }),
  template("rpc-one", { tags: ["rpc"], ocppVersions: ["1.6", "2.1"] }),
  template("v21-only", { ocppVersions: ["2.1"] }),
];
const ids = (r: ReturnType<typeof listTemplateInfos>): string[] =>
  r.ok ? r.templates.map((t) => t.id) : [];

describe("listTemplateInfos", () => {
  it("lists every template of every version without filters", () => {
    expect(ids(listTemplateInfos(all))).toEqual([
      "cert16-a",
      "cert201-a",
      "rpc-one",
      "v21-only",
    ]);
  });

  it("lists every template of one version, not only the default set", () => {
    expect(ids(listTemplateInfos(all, { version: "OCPP-2.1" }))).toEqual([
      "rpc-one",
      "v21-only",
    ]);
  });

  it("reports needs, tags, specRefs and the default set", () => {
    const r = listTemplateInfos(all);
    if (!r.ok) throw new Error(r.message);
    const [a, b, c] = r.templates;
    expect(a).toMatchObject({
      tags: ["x"],
      specRefs: ["R1"],
      hooks: null,
      profileKeys: null,
      defaultSetOf: ["1.6"],
    });
    expect(b).toMatchObject({
      hooks: ["h"],
      profileKeys: ["id_tokens.valid"],
      defaultSetOf: ["2.0.1"],
    });
    expect(c.defaultSetOf).toEqual([]);
  });

  it("selects as suite run does: filters apply to the version's templates", () => {
    expect(
      ids(listTemplateInfos(all, { version: "OCPP-1.6J", tags: ["rpc"] })),
    ).toEqual(["rpc-one"]);
    expect(ids(listTemplateInfos(all, { select: ["cert"] }))).toEqual([
      "cert16-a",
      "cert201-a",
    ]);
  });

  it("refuses a value that matches nothing, per version or overall", () => {
    const one = listTemplateInfos(all, {
      version: "OCPP-1.6J",
      select: ["cert201"],
    });
    expect(one.ok).toBe(false);
    // matches a 2.0.1 template, so it is fine without --ocpp
    expect(listTemplateInfos(all, { select: ["cert201"] }).ok).toBe(true);
    const none = listTemplateInfos(all, { tags: ["nope"] });
    expect(none).toEqual({
      ok: false,
      message: '--tag "nope" matches no template',
    });
  });
});
