/**
 * Which specification requirements the built-in templates check.
 *
 * Reads the requirement lists in docs/spec-requirements/ (ids and our own
 * flags only) and the `specRefs` of every built-in template, and prints how
 * many CSMS-side, wire-testable requirements each functional block has and how
 * many a template cites.
 *
 *   bun scripts/spec-coverage.ts            print the table and the uncovered ids
 *   bun scripts/spec-coverage.ts --write    regenerate the table in docs/entities/scenario-templates.md
 *   bun scripts/spec-coverage.ts --check    exit 1 on a bad citation or a stale table (CI)
 *
 * A citation is bad when the id is unknown, listed twice in one template or
 * across a list, binds only the station, or cannot be judged on the wire.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { scenarioTemplates } from "../packages/core/src/utils/scenarioTemplates";

export interface Requirement {
  readonly id: string;
  readonly block: string;
  readonly binds: "csms" | "station" | "both";
  /** Absent on station rows, where it means nothing. */
  readonly wireTestable?: boolean;
}

export interface RequirementList {
  readonly version: string;
  readonly requirements: readonly Requirement[];
}

export interface Citation {
  readonly templateId: string;
  readonly specRefs: readonly string[];
}

export interface BlockRow {
  readonly block: string;
  readonly total: number;
  readonly covered: number;
  readonly stationOnly: number;
  readonly notWire: number;
  readonly uncovered: readonly string[];
}

export interface Coverage {
  readonly version: string;
  readonly requirements: number;
  readonly rows: readonly BlockRow[];
  readonly errors: readonly string[];
}

export const START = "<!-- spec-coverage:start -->";
export const END = "<!-- spec-coverage:end -->";
const DOC = "docs/entities/scenario-templates.md";
const LISTS = [
  "docs/spec-requirements/ocpp-16.json",
  "docs/spec-requirements/ocpp-201.json",
  "docs/spec-requirements/ocpp-j-16.json",
  "docs/spec-requirements/ocpp-j-201.json",
];

const inDenominator = (r: Requirement): boolean =>
  r.binds !== "station" && r.wireTestable === true;

/** Pure: coverage of one requirement list by the citations. */
export function coverageOf(
  list: RequirementList,
  citations: readonly Citation[],
): Coverage {
  const errors: string[] = [];
  const byId = new Map<string, Requirement>();
  for (const r of list.requirements) {
    if (byId.has(r.id)) errors.push(`${list.version}: ${r.id} is listed twice`);
    byId.set(r.id, r);
  }
  const cited = new Set<string>();
  for (const c of citations) {
    const seen = new Set<string>();
    for (const id of c.specRefs) {
      if (seen.has(id)) {
        errors.push(`${c.templateId}: ${id} is cited twice`);
        continue;
      }
      seen.add(id);
      const r = byId.get(id);
      if (r === undefined) continue; // another list's id, judged there
      if (r.binds === "station") {
        errors.push(`${c.templateId}: ${id} binds only the station`);
      } else if (r.wireTestable !== true) {
        errors.push(`${c.templateId}: ${id} cannot be judged on the wire`);
      } else cited.add(id);
    }
  }
  const blocks = [...new Set(list.requirements.map((r) => r.block))].sort(
    (a, b) => a.localeCompare(b, "en", { numeric: true }),
  );
  const rows = blocks.map((block): BlockRow => {
    const reqs = list.requirements.filter((r) => r.block === block);
    const counted = reqs.filter(inDenominator);
    return {
      block,
      total: counted.length,
      covered: counted.filter((r) => cited.has(r.id)).length,
      stationOnly: reqs.filter((r) => r.binds === "station").length,
      notWire: reqs.filter(
        (r) => r.binds !== "station" && r.wireTestable !== true,
      ).length,
      uncovered: counted.filter((r) => !cited.has(r.id)).map((r) => r.id),
    };
  });
  return {
    version: list.version,
    requirements: list.requirements.length,
    rows,
    errors,
  };
}

/** Pure: ids cited by a template that no list knows. */
export function unknownCitations(
  lists: readonly RequirementList[],
  citations: readonly Citation[],
): string[] {
  const known = new Set(lists.flatMap((l) => l.requirements.map((r) => r.id)));
  return citations.flatMap((c) =>
    c.specRefs
      .filter((id) => !known.has(id))
      .map((id) => `${c.templateId}: ${id} is not in any requirement list`),
  );
}

const sum = (rows: readonly BlockRow[], f: (r: BlockRow) => number): number =>
  rows.reduce((t, r) => t + f(r), 0);

/** A table padded the way prettier writes it, so `format:check` agrees with `--check`. */
function table(header: string[], rows: string[][]): string[] {
  const width = header.map((h, i) =>
    Math.max(3, h.length, ...rows.map((r) => r[i]!.length)),
  );
  const line = (cells: string[]): string =>
    `| ${cells
      .map((c, i) => (i === 0 ? c.padEnd(width[i]!) : c.padStart(width[i]!)))
      .join(" | ")} |`;
  const first = header[0]!.padEnd(width[0]!);
  return [
    `| ${[first, ...header.slice(1).map((h, i) => h.padStart(width[i + 1]!))].join(" | ")} |`,
    `| ${width.map((w, i) => (i === 0 ? "-".repeat(w) : `${"-".repeat(w - 1)}:`)).join(" | ")} |`,
    ...rows.map(line),
  ];
}

/** Pure: the Markdown between the markers; the same input gives the same text. */
export function renderTable(coverages: readonly Coverage[]): string {
  const out: string[] = [START, ""];
  for (const c of coverages) {
    const body = c.rows.map((r) => [
      r.block,
      `${r.total}`,
      `${r.covered}`,
      `${r.stationOnly}`,
      `${r.notWire}`,
    ]);
    body.push([
      "**Total**",
      `**${sum(c.rows, (r) => r.total)}**`,
      `**${sum(c.rows, (r) => r.covered)}**`,
      `**${sum(c.rows, (r) => r.stationOnly)}**`,
      `**${sum(c.rows, (r) => r.notWire)}**`,
    ]);
    out.push(
      `**OCPP ${c.version}** (${c.requirements} ${c.version.endsWith("J") ? "sections" : "requirement ids"})`,
      ``,
      ...table(
        [
          "Block",
          "CSMS-side, wire-testable",
          "Covered",
          "Left out: station only",
          "Left out: not wire-testable",
        ],
        body,
      ),
      ``,
    );
  }
  out.push(END);
  return out.join("\n");
}

/** Pure: `text` with the part between the markers replaced. */
export function replaceTable(text: string, table: string): string {
  const a = text.indexOf(START);
  const b = text.indexOf(END);
  if (a < 0 || b < a) {
    throw new Error(`${DOC} has no ${START} ... ${END} markers`);
  }
  return text.slice(0, a) + table + text.slice(b + END.length);
}

function load(): { lists: RequirementList[]; citations: Citation[] } {
  const lists = LISTS.map(
    (p) => JSON.parse(readFileSync(p, "utf8")) as RequirementList,
  );
  const citations = scenarioTemplates
    .filter((t) => (t.specRefs?.length ?? 0) > 0)
    .map((t) => ({ templateId: t.id, specRefs: t.specRefs ?? [] }))
    .sort((a, b) => a.templateId.localeCompare(b.templateId));
  return { lists, citations };
}

function main(argv: readonly string[]): number {
  const { lists, citations } = load();
  const coverages = lists.map((l) => coverageOf(l, citations));
  const errors = [
    ...coverages.flatMap((c) => c.errors),
    ...unknownCitations(lists, citations),
  ];
  const table = renderTable(coverages);
  const doc = readFileSync(DOC, "utf8");
  const next = replaceTable(doc, table);
  if (argv.includes("--write")) {
    if (errors.length === 0) writeFileSync(DOC, next);
  } else if (argv.includes("--check")) {
    if (next !== doc) {
      errors.push(
        `${DOC}: the table is stale; run bun run coverage:spec --write`,
      );
    }
  } else {
    console.log(table);
    for (const c of coverages) {
      for (const r of c.rows) {
        if (r.uncovered.length > 0) {
          console.log(
            `\n${c.version} ${r.block}: ${r.uncovered.length} uncovered\n${r.uncovered.join(" ")}`,
          );
        }
      }
    }
  }
  for (const e of errors) console.error(e);
  return errors.length === 0 ? 0 : 1;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
