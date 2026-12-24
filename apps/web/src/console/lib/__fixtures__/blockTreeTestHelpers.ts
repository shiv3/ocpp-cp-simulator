import { expect } from "vitest";
import { type ScenarioDefinition } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import {
  type Block,
  type BlockTree,
  type LoopBlock,
  type Seq,
  rebuildFromTree,
  recognizeBlockTree,
} from "../blockTree";
import { shippedScenarios } from "./blockTreeKit";

export const shipped = shippedScenarios();

export function shape(seq: Seq): unknown {
  const exit = seq.exit;
  return {
    blocks: seq.blocks.map((b: Block): unknown =>
      b.kind === "step"
        ? b.node.id
        : b.kind === "loop"
          ? { loop: b.headerId, body: shape(b.body) }
          : {
              fork: b.node.id,
              kind: b.forkKind,
              merge: b.merge?.nodeId ?? null,
              lanes: b.lanes.map((l) => ({
                when: l.condition.kind,
                ...(shape(l.body) as object),
              })),
            },
    ),
    exit:
      exit.kind === "fallthrough"
        ? `→${exit.to}`
        : exit.kind === "link"
          ? `link ${exit.target}`
          : exit.kind === "end"
            ? "end"
            : `stop ${exit.reason}`,
  };
}

export const roundTrip = (def: ScenarioDefinition) =>
  rebuildFromTree(def, recognizeBlockTree(def));

export const sameExceptUpdatedAt = (
  a: ScenarioDefinition,
  b: ScenarioDefinition,
) => expect({ ...a, updatedAt: b.updatedAt }).toEqual(b);

export function allLoops(tree: BlockTree): LoopBlock[] {
  const out: LoopBlock[] = [];
  const visit = (seq: Seq) => {
    for (const b of seq.blocks) {
      if (b.kind === "loop") {
        out.push(b);
        visit(b.body);
      }
      if (b.kind === "fork") b.lanes.forEach((l) => visit(l.body));
    }
  };
  visit(tree.root);
  tree.detached.forEach(visit);
  return out;
}
