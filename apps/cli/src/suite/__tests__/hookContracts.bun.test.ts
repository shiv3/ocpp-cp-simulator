import { describe, expect, it } from "bun:test";
import { scenarioTemplates } from "@ocpp-cp-simulator/core/utils/scenarioTemplates";
import { hookAction } from "@ocpp-cp-simulator/suite/hookContracts";

describe("the hook contracts against the bundled templates", () => {
  it("a csmsCallTrigger with a hook waits for the call its contract names, on every version of the template", () => {
    const mismatches: string[] = [];
    let checked = 0;
    for (const t of scenarioTemplates) {
      const definition = t.createScenario("suite", 1);
      for (const node of definition.nodes) {
        if (node.type !== "csmsCallTrigger") continue;
        const data = node.data as { hook?: unknown; action?: unknown };
        if (typeof data.hook !== "string" || data.hook === "") continue;
        for (const version of t.ocppVersions ?? []) {
          const expected = hookAction(data.hook, version);
          checked += 1;
          if (expected !== data.action) {
            mismatches.push(
              `${t.id} ${node.id}: hook ${data.hook} on ${version} is ${String(expected)}, the node waits for ${String(data.action)}`,
            );
          }
        }
      }
    }
    expect(mismatches).toEqual([]);
    expect(checked).toBeGreaterThan(10);
  });
});
