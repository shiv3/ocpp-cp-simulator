import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { CONTROL_PLANE_CONTRACT_VERSION } from "../contractVersion";
import {
  buildControlPlaneSchema,
  renderControlPlaneSchema,
  type ControlPlaneMethodEntry,
} from "../controlPlaneSchema";
import { METHODS } from "../methods";
import { serverInfoSchema } from "../schemas/fleet";

const SCHEMA_FILE = fileURLToPath(
  new URL("../../schema/control-plane.schema.json", import.meta.url),
);

// #111 / #1162: the checked-in export is what outside harnesses read, so it
// must not drift from the zod contracts it is generated from.
describe("control-plane JSON Schema export", () => {
  it("is up to date (bun run scripts/control-plane-schema.ts --write)", () => {
    expect(readFileSync(SCHEMA_FILE, "utf8")).toBe(renderControlPlaneSchema());
  });

  it("is deterministic", () => {
    expect(renderControlPlaneSchema()).toBe(renderControlPlaneSchema());
  });

  it("lists every method in contract order, each resolving to a definition", () => {
    const doc = buildControlPlaneSchema();
    const methods = doc["x-methods"] as ControlPlaneMethodEntry[];
    const definitions = doc.definitions as Record<string, unknown>;
    expect(methods.map((m) => m.method)).toEqual(Object.keys(METHODS));
    const target = (ref: string) => ref.replace("#/definitions/", "");
    for (const entry of methods) {
      expect(
        definitions[target(entry.params.$ref)],
        entry.method,
      ).toBeDefined();
      expect(
        definitions[target(entry.result.$ref)],
        entry.method,
      ).toBeDefined();
    }
    expect(definitions["rpc.request"]).toBeDefined();
    expect(definitions["rpc.ack"]).toBeDefined();
    expect(definitions["event.envelope"]).toBeDefined();
  });

  it("only references definitions it contains", () => {
    const text = renderControlPlaneSchema();
    const definitions = buildControlPlaneSchema().definitions as Record<
      string,
      unknown
    >;
    const refs = [...text.matchAll(/"\$ref": "([^"]+)"/g)].map((m) => m[1]);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(ref.startsWith("#/definitions/"), ref).toBe(true);
      expect(
        definitions[ref.slice("#/definitions/".length)],
        ref,
      ).toBeDefined();
    }
  });

  it("carries the contract version server.info reports", () => {
    expect(buildControlPlaneSchema()["x-contractVersion"]).toBe(
      CONTROL_PLANE_CONTRACT_VERSION,
    );
    expect(CONTROL_PLANE_CONTRACT_VERSION).toMatch(/^\d+\.\d+$/);
    const info = {
      version: "1.2.3",
      soap: { publicBaseUrl: null, path: "/ocpp/soap", tunnel: null },
    };
    // Optional, so a client still reads an older daemon's answer.
    expect(serverInfoSchema.safeParse(info).success).toBe(true);
    expect(
      serverInfoSchema.safeParse({
        ...info,
        contractVersion: CONTROL_PLANE_CONTRACT_VERSION,
      }).success,
    ).toBe(true);
  });
});
