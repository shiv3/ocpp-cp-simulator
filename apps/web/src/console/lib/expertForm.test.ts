import { describe, expect, it } from "vitest";

import { getOcppCallCatalog } from "@ocpp-cp-simulator/core/cp/infrastructure/transport/codec/ocppCallCatalog";
import { defaultPayloadFromSchema } from "@ocpp-cp-simulator/core/cp/infrastructure/transport/codec/defaultPayload";
import {
  childSchema,
  defaultFor,
  describeField,
  displayPath,
  errorsByPointer,
  getAt,
  hasAt,
  removeAt,
  resolveSchema,
  setAt,
  toPointer,
  undeclaredKeys,
  unrepresentable,
  type JsonSchemaNode,
} from "./expertForm";

const schemaOf = (version: string, action: string): JsonSchemaNode =>
  getOcppCallCatalog(version)!.requestSchema(action) as JsonSchemaNode;

describe("describeField on the vendored request schemas (#1084)", () => {
  it("1.6J StartTransaction: required scalars, bounds, date-time", () => {
    const root = schemaOf("OCPP-1.6J", "StartTransaction");
    const meta = describeField(root, root);
    expect(meta.kind).toBe("object");
    const byName = Object.fromEntries(meta.properties!.map((p) => [p.name, p]));
    expect(byName.idTag).toMatchObject({ required: true });
    expect(byName.reservationId).toMatchObject({ required: false });
    expect(describeField(root, byName.idTag.schema)).toMatchObject({
      kind: "string",
      maxLength: 20,
    });
    expect(describeField(root, byName.connectorId.schema).kind).toBe("integer");
    expect(describeField(root, byName.timestamp.schema).kind).toBe("date-time");
  });

  it("2.0.1 TransactionEvent: $ref enums, nested objects and arrays", () => {
    const root = schemaOf("OCPP-2.0.1", "TransactionEvent");
    const meta = describeField(root, root);
    const prop = (name: string) =>
      describeField(
        root,
        meta.properties!.find((p) => p.name === name)!.schema,
      );
    expect(prop("eventType")).toMatchObject({ kind: "enum" });
    expect(prop("eventType").enumValues).toEqual([
      "Ended",
      "Started",
      "Updated",
    ]);
    expect(prop("offline").kind).toBe("boolean");
    const info = prop("transactionInfo");
    expect(info.kind).toBe("object");
    expect(info.properties!.map((p) => p.name)).toContain("transactionId");
    const meterValue = prop("meterValue");
    expect(meterValue).toMatchObject({ kind: "array", minItems: 1 });
    const meterItem = describeField(root, meterValue.items!);
    expect(meterItem.kind).toBe("object");
    const sampled = meterItem.properties!.find(
      (p) => p.name === "sampledValue",
    )!;
    expect(describeField(root, sampled.schema).kind).toBe("array");
  });

  it("2.1 BatterySwap: nested arrays and objects resolve through the root", () => {
    const root = schemaOf("OCPP-2.1", "BatterySwap");
    const meta = describeField(root, root);
    const batteryData = describeField(
      root,
      meta.properties!.find((p) => p.name === "batteryData")!.schema,
    );
    expect(batteryData.kind).toBe("array");
    expect(describeField(root, batteryData.items!).kind).toBe("object");
    // customData is an object that allows extra keys: its declared part is
    // modelled, the rest is "undeclared".
    const custom = describeField(
      root,
      meta.properties!.find((p) => p.name === "customData")!.schema,
    );
    expect(custom.kind).toBe("object");
    expect(undeclaredKeys(custom, { vendorId: "v", anything: 1 })).toEqual([
      "anything",
    ]);
  });

  it("every request schema of every version is modelled; only 2.x DataTransfer.data (an untyped schema) is not", () => {
    for (const version of ["OCPP-1.6J", "OCPP-2.0.1", "OCPP-2.1"]) {
      const catalog = getOcppCallCatalog(version)!;
      for (const action of catalog.actions) {
        const root = catalog.requestSchema(action) as JsonSchemaNode;
        const meta = describeField(root, root);
        expect(meta.kind, `${version} ${action}`).toBe("object");
        for (const p of meta.properties!) {
          const kind = describeField(root, p.schema).kind;
          if (
            version !== "OCPP-1.6J" &&
            action === "DataTransfer" &&
            p.name === "data"
          ) {
            expect(kind).toBe("unsupported");
          } else {
            expect(kind, `${version} ${action}.${p.name}`).not.toBe(
              "unsupported",
            );
          }
        }
      }
    }
  });

  it("requestSchema is null for an action that is not a CALL of the version", () => {
    expect(getOcppCallCatalog("OCPP-1.6J")!.requestSchema("Reset")).toBeNull();
  });

  it("terminates on a recursive schema and on a ref cycle", () => {
    const root: JsonSchemaNode = {
      type: "object",
      properties: { tree: { $ref: "#/definitions/Node" } },
      definitions: {
        Node: {
          type: "object",
          properties: {
            name: { type: "string" },
            children: { type: "array", items: { $ref: "#/definitions/Node" } },
          },
        },
        A: { $ref: "#/definitions/B" },
        B: { $ref: "#/definitions/A" },
      },
    };
    const tree = describeField(root, { $ref: "#/definitions/Node" });
    const children = describeField(root, childSchema(tree, "children")!);
    expect(children.kind).toBe("array");
    // Two levels down is the same object again, described lazily.
    expect(describeField(root, children.items!).properties).toHaveLength(2);
    expect(resolveSchema(root, { $ref: "#/definitions/A" })).toBeDefined();
    expect(describeField(root, { $ref: "#/definitions/A" }).kind).toBe(
      "unsupported",
    );
  });

  it("marks shapes it does not model as unsupported", () => {
    const root: JsonSchemaNode = {};
    expect(describeField(root, { type: ["string", "null"] }).kind).toBe(
      "unsupported",
    );
    expect(describeField(root, { oneOf: [{ type: "string" }] }).kind).toBe(
      "unsupported",
    );
    expect(describeField(root, {}).kind).toBe("unsupported");
  });
});

describe("unrepresentable", () => {
  const root: JsonSchemaNode = {};
  const enumMeta = describeField(root, { enum: ["A", "B"] });
  it("accepts schema-invalid values of the right shape", () => {
    const str = describeField(root, { type: "string", maxLength: 2 });
    expect(unrepresentable(str, "far too long")).toBeNull();
    const int = describeField(root, { type: "integer", minimum: 0 });
    expect(unrepresentable(int, -5)).toBeNull();
    expect(unrepresentable(int, 1.5)).toBeNull();
    expect(
      unrepresentable(
        describeField(root, { type: "string", format: "date-time" }),
        "not a date",
      ),
    ).toBeNull();
  });
  it("explains a wrong type or a value outside the enum", () => {
    const int = describeField(root, { type: "integer" });
    expect(unrepresentable(int, "5")).toEqual({
      reason: "wrongType",
      expected: "number",
      actual: "string",
    });
    expect(unrepresentable(int, null)).toMatchObject({ actual: "null" });
    expect(unrepresentable(enumMeta, "C")).toEqual({ reason: "notInEnum" });
    expect(unrepresentable(enumMeta, 3)).toMatchObject({ reason: "wrongType" });
    expect(unrepresentable(enumMeta, "A")).toBeNull();
    const obj = describeField(root, { type: "object" });
    expect(unrepresentable(obj, [])).toMatchObject({
      expected: "object",
      actual: "array",
    });
    const arr = describeField(root, { type: "array" });
    expect(unrepresentable(arr, {})).toMatchObject({ expected: "array" });
    expect(unrepresentable(describeField(root, {}), 1)).toEqual({
      reason: "unsupported",
    });
  });
});

describe("path edits keep everything else", () => {
  const payload = {
    a: 1,
    customData: { vendorId: "v", extra: [1, { deep: true }] },
    list: [{ x: 1 }, { x: 2 }],
    unknown: "kept",
  };
  it("setAt changes one path, shares the rest and keeps key order", () => {
    const next = setAt(payload, ["list", 1, "x"], 9) as typeof payload;
    expect(next.list).toEqual([{ x: 1 }, { x: 9 }]);
    expect(Object.keys(next)).toEqual(Object.keys(payload));
    expect(next.customData).toBe(payload.customData);
    expect(payload.list[1].x).toBe(2);
    expect(Object.keys(setAt(payload, ["b"], 0) as object).pop()).toBe("b");
    expect(setAt({}, ["a", "b", 0], 1)).toEqual({ a: { b: [1] } });
    expect(setAt(payload, [], 5)).toBe(5);
  });
  it("removeAt drops exactly one property or item", () => {
    expect(removeAt(payload, ["unknown"])).not.toHaveProperty("unknown");
    expect(removeAt(payload, ["list", 0])).toMatchObject({ list: [{ x: 2 }] });
    expect(removeAt(payload, ["customData", "extra"])).toMatchObject({
      customData: { vendorId: "v" },
    });
    expect(removeAt(payload, ["nope", "deeper"])).toEqual(payload);
  });
  it("distinguishes absent from null, empty string and empty array", () => {
    const v = { n: null, s: "", l: [] };
    expect(hasAt(v, ["n"])).toBe(true);
    expect(hasAt(v, ["s"])).toBe(true);
    expect(hasAt(v, ["l"])).toBe(true);
    expect(hasAt(v, ["missing"])).toBe(false);
    expect(hasAt(v, ["l", 0])).toBe(false);
    expect(getAt(v, ["s"])).toBe("");
  });
  it("renders paths for people and pointers for the validator", () => {
    expect(displayPath(["meterValue", 0, "sampledValue", 1, "value"])).toBe(
      "meterValue[0].sampledValue[1].value",
    );
    expect(toPointer(["a/b", 0, "c~d"])).toBe("/a~1b/0/c~0d");
    expect(toPointer([])).toBe("");
  });
});

describe("defaultFor", () => {
  it("uses the codec's own smallest-valid builder, with the root's definitions", () => {
    const root = schemaOf("OCPP-2.0.1", "TransactionEvent");
    const meta = describeField(root, root);
    const info = meta.properties!.find((p) => p.name === "transactionInfo")!;
    expect(defaultFor(root, info.schema, defaultPayloadFromSchema)).toEqual({
      transactionId: "",
    });
  });
  it("falls back to {} where no finite smallest value exists", () => {
    const root: JsonSchemaNode = {
      definitions: {
        N: {
          type: "object",
          required: ["n"],
          properties: { n: { $ref: "#/definitions/N" } },
        },
      },
    };
    expect(
      defaultFor(root, { $ref: "#/definitions/N" }, defaultPayloadFromSchema),
    ).toEqual({});
  });
});

describe("errorsByPointer re-reads the validator's own text", () => {
  it("files each message under its JSON pointer", () => {
    const catalog = getOcppCallCatalog("OCPP-2.0.1")!;
    const warning = catalog.validate("TransactionEvent", {
      eventType: "Nope",
      timestamp: "2026-01-01T00:00:00Z",
      triggerReason: "Authorized",
      seqNo: "x",
      transactionInfo: {},
    });
    const errors = errorsByPointer(warning);
    expect(errors.get("/eventType")?.join()).toContain("allowed values");
    expect(errors.get("/seqNo")?.join()).toContain("wrong type");
    expect(errors.get("/transactionInfo")?.join()).toContain("transactionId");
  });
  it("is empty for a valid payload and keeps unparsable text at the root", () => {
    expect(errorsByPointer(null).size).toBe(0);
    expect([...errorsByPointer("something odd").entries()]).toEqual([
      ["", ["something odd"]],
    ]);
  });
});
