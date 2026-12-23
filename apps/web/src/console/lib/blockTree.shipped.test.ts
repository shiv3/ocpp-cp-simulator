import { describe, expect, it } from "vitest";
import { ScenarioNodeType } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import {
  assertTreeCovers,
  editCapabilities,
  insertStep,
  moveStep,
  rebuildFromTree,
  recognizeBlockTree,
  removeStep,
  setLink,
} from "./blockTree";
import { deriveStepLayout } from "./stepLayout";
import { legacyDeriveStepLayout } from "./__fixtures__/legacyStepLayout";
import { semantics } from "./__fixtures__/blockTreeKit";
import {
  shipped,
  sameExceptUpdatedAt,
} from "./__fixtures__/blockTreeTestHelpers";

describe("shipped scenarios", () => {
  it.each(shipped)(
    "%s: covers, round-trips byte-equal, same semantics",
    (_, def) => {
      const tree = recognizeBlockTree(def);
      assertTreeCovers(def, tree);
      const rebuilt = rebuildFromTree(def, tree);
      sameExceptUpdatedAt(rebuilt, def);
      expect(JSON.stringify(rebuilt.edges)).toBe(JSON.stringify(def.edges));
      expect(JSON.stringify(rebuilt.nodes)).toBe(JSON.stringify(def.nodes));
      expect(semantics(rebuilt)).toEqual(semantics(def));
    },
  );

  it.each(shipped)("%s: no-op operations round-trip", (_, def) => {
    const tree = recognizeBlockTree(def);
    // Move by zero.
    for (const [id, at] of tree.nodePath) {
      if (editCapabilities(tree, { kind: "node", nodeId: id }).removeStep.ok) {
        sameExceptUpdatedAt(
          moveStep(def, tree, at.path, at.index, at.index),
          def,
        );
      }
    }
    // setLink to where the last step already goes.
    const last = tree.root.blocks[tree.root.blocks.length - 1];
    if (last?.kind === "step" && tree.root.exit.kind === "end") {
      sameExceptUpdatedAt(setLink(def, tree, last.node.id, null), def);
    }
    // Insert, then remove the inserted step: the file comes back.
    for (let i = 0; i <= tree.root.blocks.length; i++) {
      if (
        !editCapabilities(tree, { kind: "slot", path: "root", index: i })
          .insertStep.ok
      )
        continue;
      const inserted = insertStep(def, tree, "root", i, ScenarioNodeType.DELAY);
      const added = inserted.nodes.find(
        (n) => !def.nodes.some((o) => o.id === n.id),
      )!;
      const back = removeStep(inserted, recognizeBlockTree(inserted), added.id);
      sameExceptUpdatedAt(back, def);
    }
  });

  it.each(shipped)(
    "%s: deriveStepLayout is the layout it always was",
    (_, def) => {
      const layout = deriveStepLayout(def);
      const legacy = legacyDeriveStepLayout(def);
      expect(layout.supported).toBe(legacy.supported);
      expect({
        ...layout,
        fork: layout.fork && {
          branches: layout.fork.branches.map((b, i) => ({
            ...b,
            name: String(i),
          })),
        },
      }).toEqual(legacy);
    },
  );
});
