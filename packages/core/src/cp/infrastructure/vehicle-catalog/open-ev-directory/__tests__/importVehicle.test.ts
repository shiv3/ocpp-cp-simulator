import { describe, expect, it } from "vitest";

import { vehicleProfileSchema } from "@ocpp-cp-simulator/contracts/vehicle";
import {
  defaultProfileId,
  importOpenEvDirectoryVehicle,
} from "../importVehicle";
import { handmadeCurves, handmadeVariant } from "./handmadeResponses";

const NOW = "2026-12-24T00:00:00.000Z";
const ALPHA = "alpha:demo-ev-lr";

function run(
  selection?: { sourceRecordKey?: string; curveId?: string | null },
  responses: { variant: unknown; curves: unknown } = {
    variant: handmadeVariant(),
    curves: handmadeCurves(),
  },
) {
  return importOpenEvDirectoryVehicle({
    responses,
    where: "test",
    selection,
    now: NOW,
  });
}

describe("importOpenEvDirectoryVehicle (#458)", () => {
  it("lists the candidates and imports nothing without an explicit pick", () => {
    for (const selection of [
      undefined,
      { sourceRecordKey: ALPHA },
      { curveId: null },
    ]) {
      const result = run(selection);
      expect(result.status).toBe("choose");
      if (result.status !== "choose") continue;
      expect(result.candidates.sourceRecords.map((r) => r.key)).toEqual([
        ALPHA,
        "beta:42",
      ]);
      expect(
        result.candidates.curves.map((c) => [c.id, c.quality, c.pointCount]),
      ).toEqual([
        ["crv_alpha01", "ESTIMATED", 3],
        ["crv_beta01", "MEASURED", 2],
      ]);
    }
  });

  it("imports the picked record and curve into a profile the RPC accepts", () => {
    const result = run({ sourceRecordKey: ALPHA, curveId: "crv_alpha01" });
    expect(result.status).toBe("imported");
    if (result.status !== "imported") return;
    const { profile, report } = result;
    expect(vehicleProfileSchema.parse(profile)).toEqual(profile);
    expect(profile.id).toBe(defaultProfileId("var_demo0001", ALPHA));
    expect(profile.id).toBe("oed-var_demo0001-alpha-demo-ev-lr");
    expect(profile.name).toBe("Example Motors Demo EV Long Range");
    expect(profile.specs).toEqual({
      usableBatteryKwh: 60,
      acMaxKw: 11,
      acPhases: 3,
      dcMaxKw: 120,
      acConnectors: ["IEC_62196_T2"],
      dcConnectors: ["IEC_62196_T2_COMBO"],
    });
    expect(profile.dcCurve).toHaveLength(3);
    expect(profile.origin).toMatchObject({
      provider: "open-ev-directory",
      variantId: "var_demo0001",
      sourceRecordKey: ALPHA,
      curveId: "crv_alpha01",
      curveQuality: "ESTIMATED",
      datasetVersion: "sha256:0000000000000001",
      importedAt: NOW,
    });
    expect(report.missingSpecs).toEqual([]);
    expect(report.ac).toEqual({ usable: true, missing: [], warnings: [] });
    expect(report.dc.usable).toBe(true);
    expect(report.notes.join("\n")).toMatch(/ESTIMATED, not measured/);
    expect(report.notes.join("\n")).toMatch(/ShareAlike/);
  });

  it("reports every present source field the profile does not carry", () => {
    const result = run({ sourceRecordKey: ALPHA, curveId: "crv_alpha01" });
    if (result.status !== "imported") throw new Error(result.status);
    expect(
      result.report.unmapped.map((u) => `${u.document}:${u.pointer}`),
    ).toEqual([
      "variant:/sourceRecords/0/externalId",
      "variant:/sourceRecords/0/year",
      "variant:/sourceRecords/0/yearKind",
      "variant:/sourceRecords/0/markets",
      "variant:/sourceRecords/0/specifications/grossBatteryKwh",
      "variant:/sourceRecords/0/license/copyrightNotice",
      "curves:/items/0/sourceRecord/externalId",
      "curves:/items/0/chargingType",
      "curves:/items/0/originalQuality",
      "curves:/items/0/provenance",
      "curves:/items/0/license/copyrightNotice",
    ]);
  });

  it("keeps missing values missing and says what each current type lacks", () => {
    const result = run({ sourceRecordKey: "beta:42", curveId: null });
    if (result.status !== "imported") throw new Error(result.status);
    expect(result.profile.specs.usableBatteryKwh).toBeNull();
    expect(result.profile.dcCurve).toBeNull();
    expect(result.report.missingSpecs).toEqual(["usableBatteryKwh", "dcMaxKw"]);
    expect(result.report.ac).toMatchObject({
      usable: false,
      missing: ["usableBatteryKwh"],
    });
    expect(result.report.dc).toMatchObject({
      usable: false,
      missing: ["usableBatteryKwh", "dcMaxKw"],
    });
    expect(result.report.notes[0]).toMatch(/No curve imported/);
  });

  it("imports without a curves answer when no curve is picked", () => {
    const result = run(
      { sourceRecordKey: ALPHA, curveId: null },
      { variant: handmadeVariant(), curves: null },
    );
    expect(result.status).toBe("imported");
  });

  it("refuses an unknown record or curve, a wrong shape and other curve units", () => {
    expect(run({ sourceRecordKey: "nope", curveId: null })).toMatchObject({
      status: "error",
      message: expect.stringMatching(/no source record "nope"/),
    });
    expect(run({ sourceRecordKey: ALPHA, curveId: "crv_x" })).toMatchObject({
      status: "error",
      message: expect.stringMatching(/no curve "crv_x"/),
    });
    const broken = handmadeVariant() as Record<string, unknown>;
    delete broken.sourceRecords;
    expect(
      run(
        { sourceRecordKey: ALPHA, curveId: null },
        {
          variant: broken,
          curves: null,
        },
      ),
    ).toMatchObject({
      status: "error",
      message: expect.stringMatching(/unexpected shape \(sourceRecords/),
    });
    const watts = handmadeCurves();
    watts.items[0]!.units = { soc: "percent", power: "W" };
    expect(
      run(
        { sourceRecordKey: ALPHA, curveId: "crv_alpha01" },
        {
          variant: handmadeVariant(),
          curves: watts,
        },
      ),
    ).toMatchObject({
      status: "error",
      message: expect.stringMatching(/only soc "percent" and power "kW"/),
    });
  });

  it("uses the given id and name", () => {
    const result = importOpenEvDirectoryVehicle({
      responses: { variant: handmadeVariant(), curves: handmadeCurves() },
      where: "test",
      selection: { sourceRecordKey: ALPHA, curveId: null },
      id: "my-demo",
      name: "My demo",
      now: NOW,
    });
    expect(result).toMatchObject({
      status: "imported",
      profile: { id: "my-demo", name: "My demo" },
    });
  });
});
