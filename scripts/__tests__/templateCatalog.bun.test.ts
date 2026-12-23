import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import Ajv from "ajv";
import {
  scenarioTemplates,
  getTemplateById,
} from "../../packages/core/src/utils/scenarioTemplates";
import {
  buildTemplateCatalog,
  serializeTemplateCatalog,
  TEMPLATE_CATALOG_VERSION,
} from "../../packages/core/src/utils/templateCatalog";
import { CATALOG_FILE, main } from "../template-catalog";

// The generated template catalog (#1114): the checked-in file is what the
// generator prints, it matches its JSON Schema, and the compatibility rules
// (one entry per id, aliases explicit and resolvable) hold.

const SCHEMA = new URL(
  "../../packages/core/schema/template-catalog.schema.json",
  import.meta.url,
);

function validator() {
  const ajv = new Ajv({ strict: true, validateFormats: false });
  ajv.addKeyword("x-contractVersion");
  return ajv.compile(JSON.parse(readFileSync(SCHEMA, "utf8")));
}

describe("template catalog (#1114)", () => {
  const catalog = buildTemplateCatalog();

  it("the checked-in file is what the generator prints (the CI --check)", () => {
    expect(readFileSync(CATALOG_FILE, "utf8")).toBe(
      serializeTemplateCatalog(catalog),
    );
    expect(main(["--check"])).toBe(0);
  });

  it("is deterministic and carries nothing build- or time-dependent", () => {
    expect(serializeTemplateCatalog(buildTemplateCatalog())).toBe(
      serializeTemplateCatalog(catalog),
    );
    expect(JSON.stringify(catalog)).not.toContain("build");
  });

  it("matches its JSON Schema", () => {
    const validate = validator();
    expect(validate(catalog), JSON.stringify(validate.errors)).toBe(true);
    expect(catalog.catalogVersion).toBe(TEMPLATE_CATALOG_VERSION);
  });

  it("the schema still rejects a catalog that broke the contract", () => {
    const validate = validator();
    const { templates, ...withoutTemplates } = catalog;
    expect(validate(withoutTemplates)).toBe(false);
    const [first, ...rest] = templates;
    const { hooks: _hooks, ...noHooks } = first;
    expect(validate({ ...catalog, templates: [noHooks, ...rest] })).toBe(false);
    expect(validate({ ...catalog, catalogVersion: "one" })).toBe(false);
    // ... and accepts what a later minor version adds.
    expect(
      validate({
        ...catalog,
        added: true,
        templates: [{ ...first, added: 1 }, ...rest],
      }),
    ).toBe(true);
  });

  it("lists every shipped template exactly once, sorted by id", () => {
    const ids = catalog.templates.map((t) => t.id);
    expect(ids).toEqual(
      [...new Set(scenarioTemplates.map((t) => t.id))].sort(),
    );
    expect(ids.length).toBe(scenarioTemplates.length);
  });

  it("an alias never equals an id and resolves to its template", () => {
    const ids = new Set(catalog.templates.map((t) => t.id));
    const seen = new Set<string>();
    for (const t of catalog.templates) {
      for (const alias of t.aliases) {
        expect(ids.has(alias), alias).toBe(false);
        expect(seen.has(alias), alias).toBe(false);
        seen.add(alias);
        expect(getTemplateById(alias)?.id).toBe(t.id);
      }
    }
  });

  it("derives aliases, hooks, versions and assertions from the registry", () => {
    const aliased = buildTemplateCatalog(scenarioTemplates, {
      "cert16-old-name": "cert16-tc010-remote-start",
    });
    const entry = aliased.templates.find(
      (t) => t.id === "cert16-tc010-remote-start",
    );
    expect(entry?.aliases).toEqual(["cert16-old-name"]);
    expect(entry?.hooks).toEqual(["remote_start"]);
    expect(entry?.ocppVersions).toEqual(["1.6"]);
    expect(entry?.assertions.map((a) => a.id)).toContain(
      "remote-start-accepted",
    );
    expect(entry?.expectedCalls[0]).toMatchObject({
      action: "RemoteStartTransaction",
      expectedStatus: "Accepted",
    });
    expect(entry?.tokenRoles).toEqual(["valid"]);
  });
});
