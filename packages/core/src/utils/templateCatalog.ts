import {
  SCENARIO_SCHEMA_VERSION,
  type ScenarioNode,
} from "../cp/application/scenario/ScenarioTypes";
import {
  scenarioTemplates,
  TEMPLATE_ALIASES,
  type ScenarioTemplate,
} from "./scenarioTemplates";

/**
 * The versioned, machine-readable catalog of the built-in scenario templates
 * (#1114). One generator, many outputs: `packages/core/schema/template-catalog.json`
 * (checked in CI), `ocpp-cp-sim suite catalog` and anything that wants the same
 * list. The shape is described by `packages/core/schema/template-catalog.schema.json`
 * and the stability rules are in docs/concepts/contract-stability.md.
 *
 * The catalog describes what a template needs and declares. Its `assertions`
 * and `csmsExpectations` summary are self-test hints of the simulator, not
 * evidence that a CSMS conforms to the OCA tests.
 */

/**
 * The catalog contract version, `"major.minor"`, independent of the scenario
 * schema version. A new optional member bumps the minor; a removed, renamed or
 * retyped member bumps the major. Consumers fail early on a major they do not
 * know and ignore members they do not know.
 */
export const TEMPLATE_CATALOG_VERSION = "1.0";

export const TEMPLATE_CATALOG_KIND = "ocpp-cp-simulator.template-catalog";

export interface CatalogAssertion {
  readonly id: string;
  readonly type: string;
  readonly description: string;
}

export interface CatalogExpectedCall {
  readonly action: string;
  readonly node?: string;
  readonly expectedStatus?: string;
}

export interface CatalogTemplate {
  readonly id: string;
  /** Old ids that still resolve to this template. */
  readonly aliases: readonly string[];
  readonly name: string;
  readonly description: string;
  readonly targetType: "chargePoint" | "connector";
  readonly ocppVersions: readonly string[];
  readonly tags: readonly string[];
  /** Specification requirement ids the template cites (provenance only). */
  readonly specRefs: readonly string[];
  /** Names of the hooks a run profile must provide for the template to run unattended. */
  readonly hooks: readonly string[];
  /** The CSMS-initiated calls the template waits for. */
  readonly expectedCalls: readonly CatalogExpectedCall[];
  /** The id-token roles the template uses (`valid`, `blocked`, ...). */
  readonly tokenRoles: readonly string[];
  readonly assertions: readonly CatalogAssertion[];
}

export interface TemplateCatalog {
  readonly kind: typeof TEMPLATE_CATALOG_KIND;
  readonly catalogVersion: string;
  /** The scenario schema version the templates are written against. */
  readonly scenarioSchemaVersion: string;
  /** Always present: what the local assertions are and are not. */
  readonly notice: string;
  readonly templates: readonly CatalogTemplate[];
}

const NOTICE =
  "assertions and expectedCalls are self-test hints of the simulator, not evidence of conformance to the OCA tests.";

function hooksOf(nodes: readonly ScenarioNode[]): string[] {
  const hooks = new Set<string>();
  for (const node of nodes) {
    const hook = (node.data as { hook?: unknown }).hook;
    if (typeof hook === "string" && hook !== "") hooks.add(hook);
  }
  return [...hooks].sort();
}

function byId<T extends { id: string }>(a: T, b: T): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function catalogEntry(
  template: ScenarioTemplate,
  aliases: Readonly<Record<string, string>> = TEMPLATE_ALIASES,
): CatalogTemplate {
  const scenario = template.createScenario(
    "catalog",
    template.targetType === "connector" ? 1 : null,
  );
  const expectations = template.csmsExpectations;
  return {
    id: template.id,
    aliases: Object.entries(aliases)
      .filter(([, target]) => target === template.id)
      .map(([old]) => old)
      .sort(),
    name: template.name,
    description: template.description,
    targetType: template.targetType,
    ocppVersions: [...template.ocppVersions],
    tags: [...(template.tags ?? [])],
    specRefs: [...(template.specRefs ?? [])],
    hooks: hooksOf(scenario.nodes),
    expectedCalls: (expectations?.calls ?? []).map((c) => ({
      action: c.action,
      ...(c.node === undefined ? {} : { node: c.node }),
      ...(c.expectedStatus === undefined
        ? {}
        : { expectedStatus: c.expectedStatus }),
    })),
    tokenRoles: [...new Set(Object.values(expectations?.tokens ?? {}))].sort(),
    assertions: template.assertions.map((a) => ({
      id: a.id,
      type: a.type,
      description: a.description,
    })),
  };
}

/** The catalog, deterministic: templates sorted by id, nothing time- or build-dependent. */
export function buildTemplateCatalog(
  templates: readonly ScenarioTemplate[] = scenarioTemplates,
  aliases: Readonly<Record<string, string>> = TEMPLATE_ALIASES,
): TemplateCatalog {
  return {
    kind: TEMPLATE_CATALOG_KIND,
    catalogVersion: TEMPLATE_CATALOG_VERSION,
    scenarioSchemaVersion: SCENARIO_SCHEMA_VERSION,
    notice: NOTICE,
    templates: templates.map((t) => catalogEntry(t, aliases)).sort(byId),
  };
}

/** The exact bytes of `packages/core/schema/template-catalog.json`. */
export function serializeTemplateCatalog(catalog: TemplateCatalog): string {
  return `${JSON.stringify(catalog, null, 2)}\n`;
}
