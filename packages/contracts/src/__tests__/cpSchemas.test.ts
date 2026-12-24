import { describe, expect, it } from "vitest";
import { CP_CREATE_MANY_MAX } from "../limits";
import {
  CP_BULK_ACTIONS,
  MAX_GENERATED_CP_ID_LENGTH,
  cpBehaviorsSetParamsSchema,
  cpBulkParamsSchema,
  cpLabelsSetParamsSchema,
  cpListParamsSchema,
  cpNetworkSimSaveParamsSchema,
  cpProbeParamsSchema,
  cpScenarioRunParamsSchema,
  createManyParamsSchema,
  createParamsSchema,
  expandIdPattern,
  hasIdPatternPlaceholder,
  updateParamsSchema,
} from "../schemas/cp";

const ok = (
  schema: { safeParse: (v: unknown) => { success: boolean } },
  v: unknown,
) => schema.safeParse(v).success;

const base = { cpId: "CP1", wsUrl: "ws://csms/ocpp" };

describe("createParamsSchema", () => {
  it("needs a cp id and a URL only", () => {
    expect(ok(createParamsSchema, base)).toBe(true);
    expect(ok(createParamsSchema, { wsUrl: base.wsUrl })).toBe(false);
    expect(ok(createParamsSchema, { cpId: "CP1" })).toBe(false);
    expect(ok(createParamsSchema, { ...base, cpId: "" })).toBe(false);
  });

  it("takes one URL or a non-empty list of URLs", () => {
    expect(
      ok(createParamsSchema, { ...base, wsUrl: ["ws://a", "ws://b"] }),
    ).toBe(true);
    expect(ok(createParamsSchema, { ...base, wsUrl: [] })).toBe(false);
    expect(ok(createParamsSchema, { ...base, wsUrl: 5 })).toBe(false);
  });

  it("connectors is a whole number of at least 1", () => {
    expect(ok(createParamsSchema, { ...base, connectors: 1 })).toBe(true);
    expect(ok(createParamsSchema, { ...base, connectors: 0 })).toBe(false);
    expect(ok(createParamsSchema, { ...base, connectors: 2.5 })).toBe(false);
  });

  it("the security profile is 0 to 3", () => {
    for (const securityProfile of [0, 1, 2, 3]) {
      expect(ok(createParamsSchema, { ...base, securityProfile })).toBe(true);
    }
    expect(ok(createParamsSchema, { ...base, securityProfile: 4 })).toBe(false);
    expect(ok(createParamsSchema, { ...base, securityProfile: "1" })).toBe(
      false,
    );
  });

  it("basic auth takes both parts or null", () => {
    expect(
      ok(createParamsSchema, {
        ...base,
        basicAuth: { username: "u", password: "p" },
      }),
    ).toBe(true);
    expect(ok(createParamsSchema, { ...base, basicAuth: null })).toBe(true);
    expect(
      ok(createParamsSchema, { ...base, basicAuth: { username: "u" } }),
    ).toBe(false);
  });

  it("inbound validation is off, warn or enforce", () => {
    for (const inboundValidation of ["off", "warn", "enforce"]) {
      expect(ok(createParamsSchema, { ...base, inboundValidation })).toBe(true);
    }
    expect(
      ok(createParamsSchema, { ...base, inboundValidation: "strict" }),
    ).toBe(false);
  });

  it("the meter value decimal separator is a dot or a comma", () => {
    expect(
      ok(createParamsSchema, { ...base, meterValueDecimalSeparator: "," }),
    ).toBe(true);
    expect(
      ok(createParamsSchema, { ...base, meterValueDecimalSeparator: ";" }),
    ).toBe(false);
  });

  it("url distribution is round-robin, random or cp-affinity", () => {
    expect(
      ok(createParamsSchema, { ...base, urlDistribution: "cp-affinity" }),
    ).toBe(true);
    expect(
      ok(createParamsSchema, {
        ...base,
        urlDistribution: "connector-affinity",
      }),
    ).toBe(false);
  });

  describe("idTagPool", () => {
    it("needs exactly one of tags or file", () => {
      expect(
        ok(createParamsSchema, { ...base, idTagPool: { tags: ["A"] } }),
      ).toBe(true);
      expect(
        ok(createParamsSchema, { ...base, idTagPool: { file: "tags.json" } }),
      ).toBe(true);
      expect(ok(createParamsSchema, { ...base, idTagPool: {} })).toBe(false);
      expect(
        ok(createParamsSchema, {
          ...base,
          idTagPool: { tags: ["A"], file: "f" },
        }),
      ).toBe(false);
    });
    it("tags are non-empty strings and at least one", () => {
      expect(ok(createParamsSchema, { ...base, idTagPool: { tags: [] } })).toBe(
        false,
      );
      expect(
        ok(createParamsSchema, { ...base, idTagPool: { tags: [""] } }),
      ).toBe(false);
    });
    it("the distribution is one of three", () => {
      for (const distribution of [
        "round-robin",
        "random",
        "connector-affinity",
      ]) {
        expect(
          ok(createParamsSchema, {
            ...base,
            idTagPool: { tags: ["A"], distribution },
          }),
        ).toBe(true);
      }
      expect(
        ok(createParamsSchema, {
          ...base,
          idTagPool: { tags: ["A"], distribution: "x" },
        }),
      ).toBe(false);
    });
  });

  describe("capabilityProfile", () => {
    it("is strict", () => {
      expect(
        ok(createParamsSchema, { ...base, capabilityProfile: { extra: 1 } }),
      ).toBe(false);
    });
    it("takes the documented fields", () => {
      expect(
        ok(createParamsSchema, {
          ...base,
          capabilityProfile: {
            disabledActions: ["ReserveNow"],
            triggerMessageTargets: [],
            disabledActionErrorCode: "NotSupported",
            statusTransitions: "enforce",
          },
        }),
      ).toBe(true);
    });
    it("the error code and the transition mode come from short lists", () => {
      expect(
        ok(createParamsSchema, {
          ...base,
          capabilityProfile: { disabledActionErrorCode: "Nope" },
        }),
      ).toBe(false);
      expect(
        ok(createParamsSchema, {
          ...base,
          capabilityProfile: { statusTransitions: "off" },
        }),
      ).toBe(false);
    });
  });

  it("a nested transport is validated", () => {
    expect(
      ok(createParamsSchema, {
        ...base,
        transport: { reconnect: { maxAttempts: 3 } },
      }),
    ).toBe(true);
    expect(
      ok(createParamsSchema, {
        ...base,
        transport: { reconnect: { maxAttempts: -9 } },
      }),
    ).toBe(false);
  });
});

describe("updateParamsSchema", () => {
  it("lets the password stay out, so the server keeps the stored one", () => {
    expect(
      ok(updateParamsSchema, { ...base, basicAuth: { username: "u" } }),
    ).toBe(true);
    expect(
      ok(createParamsSchema, { ...base, basicAuth: { username: "u" } }),
    ).toBe(false);
  });
});

describe("cpProbeParamsSchema", () => {
  it("accepts everything create accepts, plus a bounded timeout", () => {
    expect(ok(cpProbeParamsSchema, base)).toBe(true);
    expect(ok(cpProbeParamsSchema, { ...base, timeoutMs: 100 })).toBe(true);
    expect(ok(cpProbeParamsSchema, { ...base, timeoutMs: 99 })).toBe(false);
    expect(ok(cpProbeParamsSchema, { ...base, timeoutMs: 1.5 })).toBe(false);
  });
});

describe("createManyParamsSchema", () => {
  const many = { wsUrl: "ws://csms", count: 3, idPattern: "CP{n:03}" };

  it("needs a count and an id pattern, and takes no cp id", () => {
    expect(ok(createManyParamsSchema, many)).toBe(true);
    expect(ok(createManyParamsSchema, { wsUrl: "ws://x", count: 3 })).toBe(
      false,
    );
    expect(
      ok(createManyParamsSchema, { wsUrl: "ws://x", idPattern: "CP{n}" }),
    ).toBe(false);
  });

  it(`count is 1..${CP_CREATE_MANY_MAX}`, () => {
    expect(ok(createManyParamsSchema, { ...many, count: 1 })).toBe(true);
    expect(
      ok(createManyParamsSchema, { ...many, count: CP_CREATE_MANY_MAX }),
    ).toBe(true);
    expect(ok(createManyParamsSchema, { ...many, count: 0 })).toBe(false);
    expect(
      ok(createManyParamsSchema, { ...many, count: CP_CREATE_MANY_MAX + 1 }),
    ).toBe(false);
  });

  it("the pattern needs {n} or a zero pad of at most two digits", () => {
    for (const idPattern of [
      "CP{n}",
      "CP{n:03}",
      "{n:02}-x",
      "a{n:099}",
      "CP{n:003}",
    ]) {
      expect(ok(createManyParamsSchema, { ...many, idPattern })).toBe(true);
    }
    for (const idPattern of [
      "CP",
      "CP{n:3}",
      "CP{n:0123}",
      "CP{N}",
      "CP{n:0}",
      "CP{index}",
    ]) {
      expect(ok(createManyParamsSchema, { ...many, idPattern })).toBe(false);
    }
  });

  it("startIndex is a whole number from 0", () => {
    expect(ok(createManyParamsSchema, { ...many, startIndex: 0 })).toBe(true);
    expect(ok(createManyParamsSchema, { ...many, startIndex: -1 })).toBe(false);
  });
});

describe("expandIdPattern and hasIdPatternPlaceholder", () => {
  it("substitutes the index and zero-pads", () => {
    expect(expandIdPattern("CP{n}", 7)).toBe("CP7");
    expect(expandIdPattern("CP{n:03}", 7)).toBe("CP007");
    expect(expandIdPattern("CP{n:03}", 1234)).toBe("CP1234");
    expect(expandIdPattern("{n:02}-{n}", 5)).toBe("05-5");
  });
  it("leaves a pattern without a placeholder unchanged", () => {
    expect(expandIdPattern("CP", 3)).toBe("CP");
    expect(expandIdPattern("CP{n:3}", 3)).toBe("CP{n:3}");
  });
  it("a zero index is padded too", () => {
    expect(expandIdPattern("CP{n:03}", 0)).toBe("CP000");
  });
  it("the widest pad is 99 characters", () => {
    expect(expandIdPattern("{n:099}", 1)).toHaveLength(99);
  });
  it("hasIdPatternPlaceholder follows the same rule", () => {
    expect(hasIdPatternPlaceholder("x{n}")).toBe(true);
    expect(hasIdPatternPlaceholder("x{n:03}")).toBe(true);
    expect(hasIdPatternPlaceholder("x{n:3}")).toBe(false);
    expect(hasIdPatternPlaceholder("x")).toBe(false);
  });
  it("the longest generated id is the cp id cap", () => {
    expect(MAX_GENERATED_CP_ID_LENGTH).toBe(256);
  });
});

describe("cpListParamsSchema", () => {
  it("takes no params or a label selector", () => {
    expect(ok(cpListParamsSchema, {})).toBe(true);
    expect(ok(cpListParamsSchema, { labels: { site: "a" } })).toBe(true);
  });
  it("is strict", () => {
    expect(ok(cpListParamsSchema, { label: { site: "a" } })).toBe(false);
  });
  it("label values are strings", () => {
    expect(ok(cpListParamsSchema, { labels: { site: 1 } })).toBe(false);
  });
});

describe("cpLabelsSetParamsSchema", () => {
  it("needs the whole label map, {} included", () => {
    expect(ok(cpLabelsSetParamsSchema, { cpId: "CP1", labels: {} })).toBe(true);
    expect(ok(cpLabelsSetParamsSchema, { cpId: "CP1" })).toBe(false);
    expect(ok(cpLabelsSetParamsSchema, { cpId: "", labels: {} })).toBe(false);
  });
});

describe("cpBehaviorsSetParamsSchema", () => {
  it("takes ids, an empty list or null", () => {
    expect(
      ok(cpBehaviorsSetParamsSchema, { cpId: "CP1", behaviors: ["a"] }),
    ).toBe(true);
    expect(ok(cpBehaviorsSetParamsSchema, { cpId: "CP1", behaviors: [] })).toBe(
      true,
    );
    expect(
      ok(cpBehaviorsSetParamsSchema, { cpId: "CP1", behaviors: null }),
    ).toBe(true);
    expect(ok(cpBehaviorsSetParamsSchema, { cpId: "CP1" })).toBe(false);
  });
  it("refuses an empty id and code in place of an id", () => {
    expect(
      ok(cpBehaviorsSetParamsSchema, { cpId: "CP1", behaviors: [""] }),
    ).toBe(false);
    expect(
      ok(cpBehaviorsSetParamsSchema, {
        cpId: "CP1",
        behaviors: "export default {}",
      }),
    ).toBe(false);
  });
  it("is strict, so a path or source field is not silently dropped", () => {
    expect(
      ok(cpBehaviorsSetParamsSchema, {
        cpId: "CP1",
        behaviors: [],
        file: "/x.ts",
      }),
    ).toBe(false);
  });
  it("params are optional", () => {
    expect(
      ok(cpBehaviorsSetParamsSchema, {
        cpId: "CP1",
        behaviors: ["a"],
        behaviorParams: { a: { n: 1 } },
      }),
    ).toBe(true);
  });
});

describe("cpBulkParamsSchema", () => {
  it("needs a non-empty selector and a known action", () => {
    expect(
      ok(cpBulkParamsSchema, { labels: { site: "a" }, action: "reset" }),
    ).toBe(true);
    expect(ok(cpBulkParamsSchema, { labels: {}, action: "reset" })).toBe(false);
    expect(ok(cpBulkParamsSchema, { action: "reset" })).toBe(false);
    expect(
      ok(cpBulkParamsSchema, { labels: { site: "a" }, action: "delete" }),
    ).toBe(false);
  });
  it("names the problem of an empty selector", () => {
    const r = cpBulkParamsSchema.safeParse({ labels: {}, action: "reset" });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues[0].message).toBe(
        "at least one label pair is required",
      );
    }
  });
  it("offers connect, disconnect and reset", () => {
    expect([...CP_BULK_ACTIONS]).toEqual(["connect", "disconnect", "reset"]);
  });
  it("is strict", () => {
    expect(
      ok(cpBulkParamsSchema, { labels: { a: "b" }, action: "reset", extra: 1 }),
    ).toBe(false);
  });
});

describe("cpScenarioRunParamsSchema", () => {
  const run = { labels: { site: "a" }, connector: 1, templateId: "t" };
  it("shares the selector rule of cp.bulk", () => {
    expect(ok(cpScenarioRunParamsSchema, run)).toBe(true);
    expect(ok(cpScenarioRunParamsSchema, { ...run, labels: {} })).toBe(false);
  });
  it("needs a connector and a template", () => {
    expect(ok(cpScenarioRunParamsSchema, { ...run, connector: 0 })).toBe(false);
    expect(ok(cpScenarioRunParamsSchema, { ...run, templateId: "" })).toBe(
      false,
    );
  });
  it("maxDurationSeconds is 0..86400", () => {
    expect(
      ok(cpScenarioRunParamsSchema, { ...run, maxDurationSeconds: 0 }),
    ).toBe(true);
    expect(
      ok(cpScenarioRunParamsSchema, { ...run, maxDurationSeconds: 86_401 }),
    ).toBe(false);
  });
  it("is strict", () => {
    expect(ok(cpScenarioRunParamsSchema, { ...run, extra: 1 })).toBe(false);
  });
});

describe("cpNetworkSimSaveParamsSchema", () => {
  it("takes a config object or null to delete the layers", () => {
    expect(
      ok(cpNetworkSimSaveParamsSchema, {
        labels: { a: "b" },
        config: { x: 1 },
      }),
    ).toBe(true);
    expect(
      ok(cpNetworkSimSaveParamsSchema, { labels: { a: "b" }, config: null }),
    ).toBe(true);
    expect(ok(cpNetworkSimSaveParamsSchema, { labels: { a: "b" } })).toBe(
      false,
    );
    expect(ok(cpNetworkSimSaveParamsSchema, { labels: {}, config: null })).toBe(
      false,
    );
  });
});
