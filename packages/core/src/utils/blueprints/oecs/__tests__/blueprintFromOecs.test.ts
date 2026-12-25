import { describe, expect, it } from "vitest";

import { blueprintSchema } from "@ocpp-cp-simulator/contracts/index";
import {
  blueprintFromOecs,
  OECS_MAPPER_REVISION,
  type OecsImportOptions,
} from "../blueprintFromOecs";
import { acWallbox, dcTwin } from "./handmadeOecs";

const SHA = "a".repeat(64);
const OPTIONS: OecsImportOptions = {
  sha256: SHA,
  uri: "file:charger.json",
  retrievedAt: "2026-12-24",
};

function ok(doc: unknown, options: Partial<OecsImportOptions> = {}) {
  const result = blueprintFromOecs(doc, { ...OPTIONS, ...options });
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result;
}

function errorsOf(doc: unknown, options: Partial<OecsImportOptions> = {}) {
  const result = blueprintFromOecs(doc, { ...OPTIONS, ...options });
  if (result.ok) throw new Error("expected a refusal");
  return result;
}

describe("blueprintFromOecs (#331)", () => {
  it("maps an AC wallbox: identity, OCPP 1.6J, cap in watts, boot fields", () => {
    const { blueprint, warnings } = ok(acWallbox());
    expect(blueprint.id).toBe("testbox-tb-11-1p-ocpp-1.6j");
    expect(blueprint.params).toEqual({
      vendor: "Testbox",
      model: "TB-11",
      ocppVersion: "OCPP-1.6J",
      connectors: 1,
      bootNotification: { firmwareVersion: "3.2.0", meterType: "MeterCo M1" },
      chargerCapabilities: {
        connectors: [{ connectorId: 1, maxDeliveryPowerW: 11000 }],
      },
    });
    expect(warnings).toEqual([]);
    // Valid for blueprint.save, which keeps schemaVersion and source.
    const parsed = blueprintSchema.safeParse(blueprint);
    expect(parsed.success).toBe(true);
    expect(parsed.data?.source).toEqual(blueprint.source);
    expect(parsed.data?.schemaVersion).toBe(1);
  });

  it("records provenance in the blueprint source shape", () => {
    const { blueprint } = ok(acWallbox());
    expect(blueprint.schemaVersion).toBe(1);
    expect(blueprint.source).toMatchObject({
      format: "oecs",
      mapperRevision: OECS_MAPPER_REVISION,
      documents: [
        {
          id: `oecs:${SHA.slice(0, 16)}`,
          publisher: "Test authors",
          uri: "file:charger.json",
          revision: "2026-12-01T00:00:00Z",
          sha256: SHA,
          retrievedAt: "2026-12-24",
        },
      ],
    });
    expect(Object.keys(blueprint.source).sort()).toEqual([
      "documents",
      "format",
      "mapperRevision",
      "unmapped",
    ]);
  });

  it("lists every part it does not carry, and nothing it does", () => {
    const { unmapped, blueprint } = ok(acWallbox());
    expect(unmapped).toEqual([
      "/manufacturer/country",
      "/model/type",
      "/model/level",
      "/hardware/housing",
      "/hardware/electrical",
      "/hardware/connectors/0/label",
      "/hardware/connectors/0/type",
      "/hardware/connectors/0/currentType",
      "/hardware/connectors/0/phases",
      "/hardware/meter/integrated",
      "/software/protocols/0/securityProfile",
      "/software/protocols/0/profiles",
      "/software/protocols/0/configuration",
      "/software/protocols/1",
      "/pricing",
      "/metadata",
    ]);
    expect(blueprint.source.unmapped.map((u) => u.locator)).toEqual(unmapped);
  });

  it("maps a DC twin: deterministic connector order, shared budget", () => {
    const { blueprint } = ok(dcTwin());
    expect(blueprint.params.ocppVersion).toBe("OCPP-2.0.1");
    expect(blueprint.params.connectors).toBe(2);
    expect(blueprint.params.chargerCapabilities).toEqual({
      connectors: [
        { connectorId: 1, maxDeliveryPowerW: 120000 },
        { connectorId: 2, maxDeliveryPowerW: 50000 },
      ],
      powerSharing: { totalPowerW: 120000, strategy: "active" },
    });
    // Reordering the source array changes nothing.
    const swapped = dcTwin();
    const hw = swapped.hardware as { connectors: unknown[] };
    hw.connectors.reverse();
    expect(ok(swapped).blueprint.params).toEqual(blueprint.params);
    expect(blueprintSchema.safeParse(blueprint).success).toBe(true);
  });

  it("keeps per-connector caps and warns when the sum exceeds the station without power sharing", () => {
    const doc = dcTwin();
    const output = (
      doc.hardware as { electrical: { output: Record<string, unknown> } }
    ).electrical.output;
    delete output.dynamicPowerSharing;
    const { blueprint, warnings, unmapped } = ok(doc);
    expect(blueprint.params.chargerCapabilities?.powerSharing).toBeUndefined();
    expect(warnings.map((w) => w.pointer)).toEqual([
      "/hardware/electrical/output/maxPower",
    ]);
    expect(unmapped).toContain("/hardware/electrical/output/maxPower");
  });

  it("refuses several plugs that the document does not say charge at once", () => {
    const doc = dcTwin();
    const output = (
      doc.hardware as { electrical: { output: Record<string, unknown> } }
    ).electrical.output;
    output.simultaneousChargingSupported = false;
    expect(errorsOf(doc).errors[0]).toMatchObject({
      pointer: "/hardware/electrical/output/simultaneousChargingSupported",
      message: expect.stringMatching(/2 plugs \(B, A\)/),
    });
  });

  it("refuses an ambiguous OCPP choice and lists the candidates; an option settles it", () => {
    const doc = acWallbox();
    const software = doc.software as { protocols: unknown[] };
    software.protocols.push({
      name: "OCPP",
      version: "2.0.1",
      transport: ["websocket/json"],
    });
    const refused = errorsOf(doc);
    expect(refused.candidates).toEqual([
      { ocppVersion: "OCPP-1.6J", pointer: "/software/protocols/0" },
      { ocppVersion: "OCPP-2.0.1", pointer: "/software/protocols/2" },
    ]);
    const picked = ok(doc, { ocppVersion: "OCPP-2.0.1" });
    expect(picked.blueprint.params.ocppVersion).toBe("OCPP-2.0.1");
    // The 1.6 entry (with its profiles and keys) is unmapped as a whole.
    expect(picked.unmapped).toContain("/software/protocols/0");
    expect(
      errorsOf(doc, { ocppVersion: "OCPP-2.1" }).errors[0]!.message,
    ).toMatch(/does not declare OCPP-2.1/);
  });

  it("maps SOAP transports to OCPP-1.6S", () => {
    const doc = acWallbox();
    const p = (doc.software as { protocols: Array<Record<string, unknown>> })
      .protocols[0]!;
    p.transport = ["https/soap"];
    expect(ok(doc).blueprint.params.ocppVersion).toBe("OCPP-1.6S");
  });

  it("refuses unsupported versions, a missing OCPP entry, bad power units and a bad hash", () => {
    expect(
      errorsOf({ ...acWallbox(), version: "1.0.0" }).errors[0]!.message,
    ).toMatch(
      /1\.0\.0" is not supported; this importer reads 2\.0\.0, 2\.1\.0/,
    );
    expect(errorsOf({ ...acWallbox(), software: {} }).errors[0]!.pointer).toBe(
      "/software/protocols",
    );
    const mw = acWallbox();
    const connector = (
      mw.hardware as { connectors: Array<Record<string, unknown>> }
    ).connectors[0]!;
    connector.maxPower = { value: 0.011, unit: "MW" };
    expect(errorsOf(mw).errors[0]).toMatchObject({
      pointer: "/hardware/connectors/0/maxPower/unit",
    });
    expect(
      errorsOf({ ...acWallbox(), manufacturer: {} }).errors[0]!.pointer,
    ).toBe("/manufacturer/name");
    expect(blueprintFromOecs(acWallbox(), { ...OPTIONS, sha256: "x" }).ok).toBe(
      false,
    );
    expect(blueprintFromOecs([], OPTIONS).ok).toBe(false);
  });

  it("warns when a name is too long for the BootNotification of the version", () => {
    const doc = acWallbox();
    (doc.manufacturer as Record<string, unknown>).name =
      "A vendor name longer than twenty";
    const { warnings } = ok(doc);
    expect(warnings[0]).toMatchObject({ pointer: "/manufacturer/name" });
    expect(warnings[0]!.message).toMatch(/at most 20/);
  });

  it("caps a single outlet without its own rating at the station rating", () => {
    const doc = acWallbox();
    const connector = (
      doc.hardware as { connectors: Array<Record<string, unknown>> }
    ).connectors[0]!;
    delete connector.maxPower;
    const { blueprint } = ok(doc);
    expect(blueprint.params.chargerCapabilities?.connectors).toEqual([
      { connectorId: 1, maxDeliveryPowerW: 11000 },
    ]);
  });

  it("uses the given id and name, and the import is deterministic", () => {
    const a = ok(acWallbox(), { id: "my-box", name: "My box" });
    expect(a.blueprint.id).toBe("my-box");
    expect(a.blueprint.name).toBe("My box");
    expect(ok(acWallbox()).blueprint).toEqual(ok(acWallbox()).blueprint);
  });
});
