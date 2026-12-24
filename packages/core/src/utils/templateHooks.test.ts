/**
 * #1166: every bundled certification template that waits for a call only the
 * CSMS can cause names the hook that causes it, and the name is in the table
 * the docs publish for the template's OCPP version. A new template cannot miss
 * it.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HOOKED_NODE_TYPES, scenarioNeeds } from "../scenario/scenarioNeeds";

const here = dirname(fileURLToPath(import.meta.url));
const scenariosDir = join(here, "scenarios");
const docPath = join(here, "../../../../docs/entities/scenario-templates.md");

interface Node {
  id: string;
  type: string;
  data?: { hook?: unknown; label?: string };
}
interface Template {
  nodes: Node[];
  edges: Array<{ source: string; target: string }>;
  csmsExpectations?: {
    calls?: Array<{ action: string; node?: string }>;
    tokens?: Record<string, string>;
  };
}

const templates = readdirSync(scenariosDir)
  .filter((f) => /^cert(16|201)-.*\.json$/.test(f))
  .map((f) => ({
    file: f,
    version: f.startsWith("cert16-") ? ("1.6" as const) : ("2.x" as const),
    template: JSON.parse(
      readFileSync(join(scenariosDir, f), "utf8"),
    ) as Template,
  }));

/** Hook name -> the versions whose column of the "Hook names" table is filled. */
function documentedHooks(): Map<string, Set<"1.6" | "2.x">> {
  const doc = readFileSync(docPath, "utf8");
  const section = doc.slice(doc.indexOf("## Hook names"));
  const end = section.indexOf("\n## ", 5);
  const table = (end < 0 ? section : section.slice(0, end))
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .slice(2); // header and separator
  const out = new Map<string, Set<"1.6" | "2.x">>();
  for (const line of table) {
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());
    const versions = new Set<"1.6" | "2.x">();
    if (cells[1]) versions.add("1.6");
    if (cells[2]) versions.add("2.x");
    for (const [, name] of cells[0]!.matchAll(/`([a-z_]+)`/g)) {
      // A hook can have rows in more than one table: the columns add up.
      const known = out.get(name!);
      out.set(name!, known ? new Set([...known, ...versions]) : versions);
    }
  }
  return out;
}

describe("bundled templates and hooks (#1166)", () => {
  it("finds the cert templates and the documented table", () => {
    expect(templates.length).toBeGreaterThan(40);
    expect(documentedHooks().size).toBeGreaterThan(15);
  });

  it.each(templates)(
    "$file: every node waiting for a CSMS-initiated call has a documented hook for its version",
    ({ template, version }) => {
      const documented = documentedHooks();
      for (const node of template.nodes) {
        if (!HOOKED_NODE_TYPES.has(node.type)) continue;
        const hook = node.data?.hook;
        expect(typeof hook, `${node.id} (${node.type}) has no hook`).toBe(
          "string",
        );
        const versions = documented.get(hook as string);
        expect(versions, `hook ${hook} is not in the docs table`).toBeDefined();
        expect(
          versions!.has(version),
          `hook ${hook} is not documented for ${version}`,
        ).toBe(true);
      }
    },
  );

  it.each(templates)(
    "$file: a statusTrigger follows a hooked node",
    ({ template }) => {
      const hooked = new Set(
        template.nodes
          .filter((n) => HOOKED_NODE_TYPES.has(n.type))
          .map((n) => n.id),
      );
      const parents = (id: string) =>
        template.edges.filter((e) => e.target === id).map((e) => e.source);
      const hasHookedAncestor = (id: string, seen = new Set<string>()) => {
        for (const p of parents(id)) {
          if (seen.has(p)) continue;
          seen.add(p);
          if (hooked.has(p) || hasHookedAncestor(p, seen)) return true;
        }
        return false;
      };
      for (const node of template.nodes) {
        if (node.type === "statusTrigger") {
          expect(hasHookedAncestor(node.id), node.id).toBe(true);
        }
      }
    },
  );

  /**
   * The template that checks the CSMS does NOT do something: its `calls` are
   * waited for by delay nodes, not by a hooked node, on purpose.
   */
  const NO_HOOK_NODE = new Set(["cert16-octt-strictness-probe.json"]);

  it.each(templates)(
    "$file: every call of csmsExpectations names a node with a hook",
    ({ file, template }) => {
      if (NO_HOOK_NODE.has(file)) return;
      const hooked = new Set(
        template.nodes
          .filter((n) => HOOKED_NODE_TYPES.has(n.type))
          .map((n) => n.id),
      );
      for (const call of template.csmsExpectations?.calls ?? []) {
        expect(call.node, `${call.action} has no node`).toBeDefined();
        expect(
          hooked.has(call.node!),
          `${call.action}: node ${call.node} has no hook`,
        ).toBe(true);
      }
    },
  );

  it.each(templates)(
    "$file: every id token has a role in csmsExpectations.tokens",
    ({ template }) => {
      const roles = new Set([
        "valid",
        "invalid",
        "expired",
        "blocked",
        "list_a",
        "list_b",
        "list_c",
      ]);
      const found = new Set<string>();
      const walk = (value: unknown): void => {
        if (Array.isArray(value)) value.forEach(walk);
        else if (value !== null && typeof value === "object") {
          for (const [key, item] of Object.entries(value)) {
            if (
              typeof item === "string" &&
              (key === "tagId" || key === "idTag" || key === "idToken")
            ) {
              found.add(item);
            } else walk(item);
          }
        }
      };
      walk(template);
      const declared = template.csmsExpectations?.tokens ?? {};
      for (const token of found) {
        expect(declared[token], `token ${token} has no role`).toBeDefined();
        expect(
          roles.has(declared[token]!),
          `${token}: ${declared[token]}`,
        ).toBe(true);
      }
      // And no role for a token the template does not use.
      for (const token of Object.keys(declared)) {
        expect(found.has(token), `token ${token} is not used`).toBe(true);
      }
    },
  );

  it("scenarioNeeds lists the hooks of every node type", () => {
    const tc011 = templates.find((t) => t.file.startsWith("cert16-tc011"))!;
    expect(scenarioNeeds(tc011.template).hooks).toEqual([
      "remote_start",
      "remote_stop",
    ]);
  });
});
