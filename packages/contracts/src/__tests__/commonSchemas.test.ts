import { describe, expect, it } from "vitest";
import {
  BASE64_STR,
  BEHAVIOR_PARAMS_MAX_BYTES,
  CONN_NONNEG,
  CONN_POS,
  ID_TOKEN,
  ISO_INSTANT,
  LOADABLE_SCENARIO_OBJ,
  NON_EMPTY_STR,
  behaviorParamsSchema,
  ocppCallOutcomeSchema,
  scenarioWaitExtensionSecondsSchema,
} from "../schemas/common";

const ok = (
  schema: { safeParse: (v: unknown) => { success: boolean } },
  v: unknown,
) => schema.safeParse(v).success;

describe("connector position schemas", () => {
  it("CONN_POS wants a whole number of at least 1", () => {
    expect(ok(CONN_POS, 1)).toBe(true);
    expect(ok(CONN_POS, 0)).toBe(false);
    expect(ok(CONN_POS, 1.5)).toBe(false);
    expect(ok(CONN_POS, "1")).toBe(false);
  });
  it("CONN_NONNEG also takes 0 (the charge point itself)", () => {
    expect(ok(CONN_NONNEG, 0)).toBe(true);
    expect(ok(CONN_NONNEG, -1)).toBe(false);
  });
});

describe("NON_EMPTY_STR and ID_TOKEN", () => {
  it("refuse an empty string", () => {
    expect(ok(NON_EMPTY_STR, "")).toBe(false);
    expect(ok(NON_EMPTY_STR, "a")).toBe(true);
    expect(ok(ID_TOKEN, "")).toBe(false);
  });
  it("ID_TOKEN caps at 255 characters", () => {
    expect(ok(ID_TOKEN, "x".repeat(255))).toBe(true);
    expect(ok(ID_TOKEN, "x".repeat(256))).toBe(false);
  });
});

describe("ISO_INSTANT", () => {
  it.each([
    "2026-11-08T00:00:00Z",
    "2026-11-08T09:00:00+09:00",
    "2026-11-08T00:00:00.123Z",
  ])("accepts %s", (v) => expect(ok(ISO_INSTANT, v)).toBe(true));
  it.each(["2026", "2026-11-08", "2026-11-08T00:00:00", "soon", "", 5])(
    "refuses %s",
    (v) => expect(ok(ISO_INSTANT, v)).toBe(false),
  );
});

describe("BASE64_STR", () => {
  it.each(["AAAA", "QUJD", "QUI=", "ab+/"])("accepts %s", (v) =>
    expect(ok(BASE64_STR, v)).toBe(true),
  );
  it("refuses an empty value", () => {
    expect(ok(BASE64_STR, "")).toBe(false);
  });
  it("refuses a length that is not a multiple of 4", () => {
    expect(ok(BASE64_STR, "QUJ")).toBe(false);
  });
  it("refuses characters outside the alphabet and whitespace", () => {
    expect(ok(BASE64_STR, "QU-_")).toBe(false);
    expect(ok(BASE64_STR, "QU J")).toBe(false);
    expect(ok(BASE64_STR, "QUJD\n")).toBe(false);
  });
  it("refuses padding in the middle", () => {
    expect(ok(BASE64_STR, "Q=JD")).toBe(false);
  });
  it("names the problem", () => {
    const r = BASE64_STR.safeParse("QUJ");
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues[0].message).toContain("multiple of 4");
    }
  });
});

describe("scenarioWaitExtensionSecondsSchema", () => {
  it("takes whole seconds 1..3600", () => {
    expect(ok(scenarioWaitExtensionSecondsSchema, 1)).toBe(true);
    expect(ok(scenarioWaitExtensionSecondsSchema, 3600)).toBe(true);
    expect(ok(scenarioWaitExtensionSecondsSchema, 0)).toBe(false);
    expect(ok(scenarioWaitExtensionSecondsSchema, 3601)).toBe(false);
    expect(ok(scenarioWaitExtensionSecondsSchema, 1.5)).toBe(false);
    expect(ok(scenarioWaitExtensionSecondsSchema, "10")).toBe(false);
  });
});

describe("behaviorParamsSchema", () => {
  it("takes a map of behavior id to a JSON object", () => {
    expect(
      ok(behaviorParamsSchema, { "default.firmware": { stepMs: 500 } }),
    ).toBe(true);
    expect(ok(behaviorParamsSchema, {})).toBe(true);
  });
  it("refuses an empty behavior id", () => {
    expect(ok(behaviorParamsSchema, { "": {} })).toBe(false);
  });
  it("refuses a non-object value", () => {
    expect(ok(behaviorParamsSchema, { a: 1 })).toBe(false);
    expect(ok(behaviorParamsSchema, { a: "x" })).toBe(false);
  });
  it("refuses more than 1000 behaviors", () => {
    const many = Object.fromEntries(
      Array.from({ length: 1001 }, (_, i) => [`b${i}`, {}]),
    );
    expect(ok(behaviorParamsSchema, many)).toBe(false);
    const edge = Object.fromEntries(
      Array.from({ length: 1000 }, (_, i) => [`b${i}`, {}]),
    );
    expect(ok(behaviorParamsSchema, edge)).toBe(true);
  });
  it("bounds one behavior's params by bytes", () => {
    const big = { text: "x".repeat(BEHAVIOR_PARAMS_MAX_BYTES) };
    expect(ok(behaviorParamsSchema, { a: big })).toBe(false);
    expect(ok(behaviorParamsSchema, { a: { text: "x".repeat(100) } })).toBe(
      true,
    );
  });
});

describe("ocppCallOutcomeSchema", () => {
  it("accepts a callResult", () => {
    expect(
      ok(ocppCallOutcomeSchema, {
        kind: "callResult",
        messageId: "m1",
        sentFrame: "[2,...]",
        payload: { status: "Accepted" },
      }),
    ).toBe(true);
  });
  it("accepts a callError", () => {
    expect(
      ok(ocppCallOutcomeSchema, {
        kind: "callError",
        messageId: "m1",
        sentFrame: "[2,...]",
        errorCode: "NotImplemented",
        errorDescription: "",
        errorDetails: {},
      }),
    ).toBe(true);
  });
  it("refuses a callError without its error code, and an unknown kind", () => {
    expect(
      ok(ocppCallOutcomeSchema, {
        kind: "callError",
        messageId: "m1",
        sentFrame: "x",
        errorDescription: "",
        errorDetails: null,
      }),
    ).toBe(false);
    expect(ok(ocppCallOutcomeSchema, { kind: "other" })).toBe(false);
  });
});

describe("LOADABLE_SCENARIO_OBJ", () => {
  const base = {
    id: "s1",
    name: "S",
    targetType: "chargePoint",
    nodes: [],
    edges: [],
  };
  it("accepts a loadable scenario and keeps unknown keys", () => {
    const r = LOADABLE_SCENARIO_OBJ().safeParse({
      ...base,
      viewport: { x: 1 },
    });
    expect(r.success).toBe(true);
  });
  it.each(["id", "name", "targetType", "nodes", "edges"])(
    "refuses a scenario with no %s",
    (key) => {
      const copy: Record<string, unknown> = { ...base };
      delete copy[key];
      expect(ok(LOADABLE_SCENARIO_OBJ(), copy)).toBe(false);
    },
  );
  it("refuses an empty id and an unknown target type", () => {
    expect(ok(LOADABLE_SCENARIO_OBJ(), { ...base, id: "" })).toBe(false);
    expect(ok(LOADABLE_SCENARIO_OBJ(), { ...base, targetType: "evse" })).toBe(
      false,
    );
  });
});
