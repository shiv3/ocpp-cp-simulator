import { describe, expect, it } from "vitest";
import {
  FLEET_TEMPLATE_MAX_CPS,
  blueprintSchema,
  createManyFromBlueprintSchema,
  fleetCreateParamsSchema,
  fleetGroupSchema,
  fleetMemberSchema,
  fleetTemplateSchema,
  serverInfoSchema,
} from "../schemas/fleet";

const ok = (
  schema: { safeParse: (v: unknown) => { success: boolean } },
  v: unknown,
) => schema.safeParse(v).success;

const messages = (
  schema: {
    safeParse: (v: unknown) => {
      success: boolean;
      error?: { issues: { message: string }[] };
    };
  },
  v: unknown,
): string[] => schema.safeParse(v).error?.issues.map((i) => i.message) ?? [];

describe("blueprintSchema", () => {
  const bp = { id: "ac-22", name: "AC 22 kW", params: {} };

  it("needs an id, a name and params", () => {
    expect(ok(blueprintSchema, bp)).toBe(true);
    expect(ok(blueprintSchema, { ...bp, id: "" })).toBe(false);
    expect(ok(blueprintSchema, { ...bp, name: "" })).toBe(false);
    expect(ok(blueprintSchema, { id: "x", name: "y" })).toBe(false);
  });

  it("params may leave out the URL: a blueprint describes hardware only", () => {
    expect(
      ok(blueprintSchema, { ...bp, params: { connectors: 2, vendor: "V" } }),
    ).toBe(true);
  });

  it("params still validate the create fields", () => {
    expect(ok(blueprintSchema, { ...bp, params: { connectors: 0 } })).toBe(
      false,
    );
    expect(ok(blueprintSchema, { ...bp, params: { securityProfile: 9 } })).toBe(
      false,
    );
  });

  it("params take no cp id, count or id pattern", () => {
    const parsed = blueprintSchema.parse({
      ...bp,
      params: {
        cpId: "X",
        count: 5,
        idPattern: "CP{n}",
        startIndex: 2,
        vendor: "V",
      },
    });
    expect(parsed.params).toEqual({ vendor: "V" });
  });

  it("takes default EV settings and a scenario template id", () => {
    expect(
      ok(blueprintSchema, {
        ...bp,
        evSettings: { a: 1 },
        scenarioTemplateId: "t",
      }),
    ).toBe(true);
    expect(ok(blueprintSchema, { ...bp, evSettings: "x" })).toBe(false);
  });

  it("the description is at most 1 KB", () => {
    expect(ok(blueprintSchema, { ...bp, description: "x".repeat(1024) })).toBe(
      true,
    );
    expect(ok(blueprintSchema, { ...bp, description: "x".repeat(1025) })).toBe(
      false,
    );
  });
});

describe("fleetMemberSchema", () => {
  const single = { cpId: "CP1", blueprintId: "bp" };
  const range = { idPattern: "CP{n:03}", count: 5, blueprintId: "bp" };

  it("a single charge point or a range is accepted", () => {
    expect(ok(fleetMemberSchema, single)).toBe(true);
    expect(ok(fleetMemberSchema, range)).toBe(true);
  });

  it("needs a blueprint", () => {
    expect(ok(fleetMemberSchema, { cpId: "CP1" })).toBe(false);
    expect(ok(fleetMemberSchema, { ...single, blueprintId: "" })).toBe(false);
  });

  it("needs exactly one of cpId or idPattern", () => {
    expect(messages(fleetMemberSchema, { blueprintId: "bp" })).toContain(
      "a member needs exactly one of cpId or idPattern",
    );
    expect(ok(fleetMemberSchema, { ...range, cpId: "CP1" })).toBe(false);
  });

  it("idPattern and count go together", () => {
    expect(
      messages(fleetMemberSchema, { idPattern: "CP{n}", blueprintId: "bp" }),
    ).toContain("idPattern and count go together");
    expect(
      ok(fleetMemberSchema, { cpId: "CP1", count: 2, blueprintId: "bp" }),
    ).toBe(false);
  });

  it("startIndex belongs to a range", () => {
    expect(messages(fleetMemberSchema, { ...single, startIndex: 1 })).toContain(
      "startIndex belongs to a range, not to a single cpId",
    );
    expect(ok(fleetMemberSchema, { ...range, startIndex: 0 })).toBe(true);
  });

  it("the pattern needs a placeholder and the count is 1..200", () => {
    expect(ok(fleetMemberSchema, { ...range, idPattern: "CP" })).toBe(false);
    expect(ok(fleetMemberSchema, { ...range, count: 0 })).toBe(false);
    expect(ok(fleetMemberSchema, { ...range, count: 200 })).toBe(true);
    expect(ok(fleetMemberSchema, { ...range, count: 201 })).toBe(false);
  });

  it("overrides take create fields but not labels", () => {
    expect(
      ok(fleetMemberSchema, {
        ...single,
        overrides: { vendor: "V", autoConnect: true },
      }),
    ).toBe(true);
    const parsed = fleetMemberSchema.parse({
      ...single,
      overrides: { vendor: "V", labels: { a: "b" } },
    });
    expect(parsed.overrides).toEqual({ vendor: "V" });
  });

  it("takes a scenario template, EV settings, a network layer and labels", () => {
    expect(
      ok(fleetMemberSchema, {
        ...single,
        scenarioTemplateId: "t",
        evSettings: {},
        networkSimulation: {},
        labels: { site: "a" },
      }),
    ).toBe(true);
    expect(ok(fleetMemberSchema, { ...single, scenarioTemplateId: "" })).toBe(
      false,
    );
  });
});

describe("fleetGroupSchema and fleetTemplateSchema", () => {
  const member = { cpId: "CP1", blueprintId: "bp" };
  const group = (name: string, members: unknown[] = [member]) => ({
    name,
    members,
  });
  const template = (groups: unknown[]) => ({ id: "t", name: "T", groups });

  it("a group needs a name and at least one member", () => {
    expect(ok(fleetGroupSchema, group("g"))).toBe(true);
    expect(ok(fleetGroupSchema, group(""))).toBe(false);
    expect(ok(fleetGroupSchema, group("g", []))).toBe(false);
  });

  it("a template needs an id, a name and at least one group", () => {
    expect(ok(fleetTemplateSchema, template([group("a")]))).toBe(true);
    expect(ok(fleetTemplateSchema, template([]))).toBe(false);
    expect(ok(fleetTemplateSchema, { ...template([group("a")]), id: "" })).toBe(
      false,
    );
  });

  it("group names are unique", () => {
    expect(
      messages(fleetTemplateSchema, template([group("a"), group("a")])),
    ).toContain("group names must be unique within a template");
    expect(ok(fleetTemplateSchema, template([group("a"), group("b")]))).toBe(
      true,
    );
  });

  it("a template stands for at most 1000 charge points, ranges expanded", () => {
    const range = (count: number) => ({
      idPattern: "CP{n}",
      count,
      blueprintId: "bp",
    });
    const fiveRanges = Array.from({ length: 5 }, (_, i) =>
      group(`g${i}`, [range(200)]),
    );
    expect(ok(fleetTemplateSchema, template(fiveRanges))).toBe(true);
    const over = [...fiveRanges, group("extra", [member])];
    expect(messages(fleetTemplateSchema, template(over))).toContain(
      `a template may stand for at most ${FLEET_TEMPLATE_MAX_CPS} charge points`,
    );
  });

  it("labels are string maps at both levels", () => {
    expect(
      ok(fleetTemplateSchema, {
        ...template([{ ...group("a"), labels: { site: "x" } }]),
        labels: { env: "dev" },
      }),
    ).toBe(true);
    expect(
      ok(fleetTemplateSchema, {
        ...template([group("a")]),
        labels: { env: 1 },
      }),
    ).toBe(false);
  });
});

describe("fleetCreateParamsSchema", () => {
  it("needs a template id only", () => {
    expect(ok(fleetCreateParamsSchema, { templateId: "t" })).toBe(true);
    expect(ok(fleetCreateParamsSchema, {})).toBe(false);
    expect(ok(fleetCreateParamsSchema, { templateId: "" })).toBe(false);
  });
  it("takes a URL, a list of URLs, a prefix and autoConnect", () => {
    expect(
      ok(fleetCreateParamsSchema, { templateId: "t", wsUrl: "ws://x" }),
    ).toBe(true);
    expect(
      ok(fleetCreateParamsSchema, { templateId: "t", wsUrl: ["ws://x"] }),
    ).toBe(true);
    expect(ok(fleetCreateParamsSchema, { templateId: "t", wsUrl: [] })).toBe(
      false,
    );
    expect(
      ok(fleetCreateParamsSchema, {
        templateId: "t",
        idPrefix: "run1-",
        autoConnect: true,
      }),
    ).toBe(true);
    expect(
      ok(fleetCreateParamsSchema, { templateId: "t", autoConnect: "yes" }),
    ).toBe(false);
  });
});

describe("createManyFromBlueprintSchema", () => {
  it("needs a URL or a blueprint", () => {
    expect(
      messages(createManyFromBlueprintSchema, { count: 2, idPattern: "CP{n}" }),
    ).toContain("either wsUrl or blueprintId is required");
    expect(
      ok(createManyFromBlueprintSchema, {
        count: 2,
        idPattern: "CP{n}",
        wsUrl: "ws://x",
      }),
    ).toBe(true);
    expect(
      ok(createManyFromBlueprintSchema, { count: 2, blueprintId: "bp" }),
    ).toBe(true);
  });

  it("keeps the blueprint id when a URL is given too (no union stripping)", () => {
    const parsed = createManyFromBlueprintSchema.parse({
      count: 2,
      idPattern: "CP{n}",
      wsUrl: "ws://x",
      blueprintId: "bp",
    });
    expect(parsed.blueprintId).toBe("bp");
    expect(parsed.wsUrl).toBe("ws://x");
  });

  it("a blueprint call may leave the id pattern out", () => {
    expect(
      ok(createManyFromBlueprintSchema, { count: 2, blueprintId: "bp" }),
    ).toBe(true);
  });

  it("an empty blueprint id does not count", () => {
    expect(
      ok(createManyFromBlueprintSchema, { count: 2, blueprintId: "" }),
    ).toBe(false);
  });

  it("still checks the count and a given pattern", () => {
    expect(
      ok(createManyFromBlueprintSchema, { count: 0, blueprintId: "bp" }),
    ).toBe(false);
    expect(
      ok(createManyFromBlueprintSchema, {
        count: 2,
        blueprintId: "bp",
        idPattern: "CP",
      }),
    ).toBe(false);
  });
});

describe("serverInfoSchema", () => {
  const info = {
    version: "1.2.3",
    soap: { publicBaseUrl: null, path: "/ocpp/soap", tunnel: null },
  };
  it("accepts a daemon without a SOAP base and without a catalog", () => {
    expect(ok(serverInfoSchema, info)).toBe(true);
  });
  it("takes an ngrok tunnel in spawn or attach mode", () => {
    for (const mode of ["spawn", "attach"]) {
      expect(
        ok(serverInfoSchema, {
          ...info,
          soap: { ...info.soap, tunnel: { provider: "ngrok", mode } },
        }),
      ).toBe(true);
    }
    expect(
      ok(serverInfoSchema, {
        ...info,
        soap: { ...info.soap, tunnel: { provider: "other", mode: "spawn" } },
      }),
    ).toBe(false);
  });
  it("needs the version and the soap block", () => {
    expect(ok(serverInfoSchema, { version: "1" })).toBe(false);
    expect(ok(serverInfoSchema, { soap: info.soap })).toBe(false);
  });
});
