import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  MEASURANDS_V16,
  measurandEnumFor,
} from "../../domain/connector/measurandEnum";
import { getInboundAnswerCatalog } from "../../infrastructure/transport/codec/inboundAnswerCatalog";
import { getOcppCallCatalog } from "../../infrastructure/transport/codec/ocppCallCatalog";
import { SCHEMA_SETS, schemaOf, type SchemaSet } from "../ocppSchemaSets";

/**
 * Lot 9d (#1750) reads the OCA schemas from the SDK's sets where it read the
 * records `packages/ocpp` generated from the vendored files. These rows hold
 * the sets to the schema files the SDK ships verbatim (`schemas/`, the files
 * the simulator vendored until lot 9d, byte for byte), and the values derived
 * from them to the ones the generated records gave (measured on the lot 9c
 * branch: identical).
 */
const VENDOR = dirname(
  createRequire(import.meta.url).resolve(
    "@open-ocpp-stack/ocpp-ts/schemas/manifest.json",
  ),
);

const SETS: Array<[keyof typeof SCHEMA_SETS, string, string]> = [
  ["V16", "v16", "OCPP-1.6J"],
  ["V201", "v201", "OCPP-2.0.1"],
  ["V21", "v21", "OCPP-2.1"],
];

/** The shipped file of `action`'s `kind` payload, by the OCA's names. */
function shipped(dir: string, kind: keyof SchemaSet, action: string): string {
  if (dir === "v16") {
    return kind === "request" ? `${action}.json` : `${action}Response.json`;
  }
  if (kind === "send") return `${action}.json`;
  return `${action}${kind === "request" ? "Request" : "Response"}.json`;
}

describe("the SDK's schema sets", () => {
  for (const [key, dir] of SETS) {
    it(`hold every shipped ${dir} schema, and only those, as parsed`, () => {
      const set = SCHEMA_SETS[key];
      const files = new Set(
        readdirSync(join(VENDOR, dir)).filter((f) => f.endsWith(".json")),
      );
      const seen = new Set<string>();
      for (const kind of ["request", "response", "send"] as const) {
        for (const action of Object.keys(set[kind])) {
          const file = shipped(dir, kind, action);
          seen.add(file);
          expect(
            schemaOf(set, kind, action),
            `${dir} ${kind} ${action}`,
          ).toEqual(JSON.parse(readFileSync(join(VENDOR, dir, file), "utf8")));
        }
      }
      expect([...files].filter((f) => !seen.has(f))).toEqual([]);
    });
  }

  it("are frozen all the way down, this record included", () => {
    const thawed: string[] = [];
    const walk = (value: unknown, path: string) => {
      if (value === null || typeof value !== "object") return;
      if (!Object.isFrozen(value)) thawed.push(path);
      for (const [k, v] of Object.entries(value)) walk(v, `${path}.${k}`);
    };
    walk(SCHEMA_SETS, "SCHEMA_SETS");
    expect(thawed).toEqual([]);
  });

  it("read no inherited key as an action", () => {
    expect(schemaOf(SCHEMA_SETS.V16, "request", "constructor")).toBeNull();
    expect(schemaOf(SCHEMA_SETS.V16, "request", "__proto__")).toBeNull();
  });
});

describe("the values derived from them", () => {
  it("give each version's measurands, in the schema's order", () => {
    expect([...MEASURANDS_V16]).toEqual([
      "Energy.Active.Export.Register",
      "Energy.Active.Import.Register",
      "Energy.Reactive.Export.Register",
      "Energy.Reactive.Import.Register",
      "Energy.Active.Export.Interval",
      "Energy.Active.Import.Interval",
      "Energy.Reactive.Export.Interval",
      "Energy.Reactive.Import.Interval",
      "Power.Active.Export",
      "Power.Active.Import",
      "Power.Offered",
      "Power.Reactive.Export",
      "Power.Reactive.Import",
      "Power.Factor",
      "Current.Import",
      "Current.Export",
      "Current.Offered",
      "Voltage",
      "Frequency",
      "Temperature",
      "SoC",
      "RPM",
    ]);
    expect([...measurandEnumFor("OCPP-2.0.1")]).toEqual([
      "Current.Export",
      "Current.Import",
      "Current.Offered",
      "Energy.Active.Export.Register",
      "Energy.Active.Import.Register",
      "Energy.Reactive.Export.Register",
      "Energy.Reactive.Import.Register",
      "Energy.Active.Export.Interval",
      "Energy.Active.Import.Interval",
      "Energy.Active.Net",
      "Energy.Reactive.Export.Interval",
      "Energy.Reactive.Import.Interval",
      "Energy.Reactive.Net",
      "Energy.Apparent.Net",
      "Energy.Apparent.Import",
      "Energy.Apparent.Export",
      "Frequency",
      "Power.Active.Export",
      "Power.Active.Import",
      "Power.Factor",
      "Power.Offered",
      "Power.Reactive.Export",
      "Power.Reactive.Import",
      "SoC",
      "Voltage",
    ]);
    const v21 = [...measurandEnumFor("OCPP-2.1")];
    expect(v21).toHaveLength(56);
    // 2.1 adds to 2.0.1's list, and drops none of it.
    expect(
      [...measurandEnumFor("OCPP-2.0.1")].filter((m) => !v21.includes(m)),
    ).toEqual([]);
    expect(v21).toEqual(
      expect.arrayContaining([
        "Display.PresentSOC",
        "EnergyRequest.Maximum.V2X",
        "Voltage.Maximum",
      ]),
    );
  });

  for (const [, dir, version] of SETS) {
    it(`give ${dir} default CALL payloads and answers their own schemas accept`, () => {
      const calls = getOcppCallCatalog(version)!;
      const invalid = calls.actions.filter(
        (action) =>
          calls.validate(action, calls.defaultPayload(action)) !== null,
      );
      expect(invalid).toEqual([]);
      const inbound = getInboundAnswerCatalog(version)!;
      for (const action of inbound.actions) {
        expect(inbound.responseSchema(action), action).not.toBeNull();
      }
    });
  }
});
